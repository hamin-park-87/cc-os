// 마감 리마인드(매주 월요일) — 어떤 건을 어디로 보낼지 정하는 규칙만 모은 파일.
// DB·Slack·메일은 route.ts 가 하고, 여기는 "받은 데이터 → 보낼 내용"만 계산한다.
// 이 파일은 다른 파일을 import 하지 않음 (테스트에서 바로 불러 쓰기 위해)

export type RCreator = { id: string; name: string; email?: string | null; contract_state?: string | null; dormant?: boolean | null };
export type RBrand = { id: string; name: string; aliases?: string[] | null };
export type RContent = { id: string; product?: string | null; creator_id: string; brand_id?: string | null; year_month?: string | null; sched?: unknown; sample_status?: string | null };
export type RDeal = { id?: string; title: string; client?: string | null; creator_id?: string | null; due_date?: string | null; step?: number | null; manager?: string | null; type?: string | null };
export type RAssignment = { creator_id: string; brand_id: string; year_month: string; quota?: number | null };
export type ROwnPost = { creator_id: string; caption?: string | null; permalink?: string | null; published_at?: string | null };

// 대상 기간: 오늘~6일 뒤(월~일) 마감 + 14일 이내 지연
export const WINDOW_AHEAD = 6;
export const WINDOW_LATE = 14;
export const POSTED_RANGE = 7; // 「이미 올렸을 가능성」: 예정일 ±7일

// ── DB 읽기: 1,000건씩 id 순서로 끝까지. 오류가 나면 예외(→ 빈 알림을 보내지 않고 오류로 끝냄) ──
// build 는 매번 새 Supabase 조회(필터까지 건 것)를 돌려준다.
type PageQuery = { order: (col: string, o: { ascending: boolean }) => { range: (a: number, b: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> } };
export async function readAll<T>(label: string, build: () => unknown, page = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += page) {
    const { data, error } = await (build() as PageQuery).order("id", { ascending: true }).range(from, from + page - 1);
    if (error) throw new Error(`${label} 조회 실패: ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < page) return out;
  }
}

// ── 날짜: 시각이 아니라 일본 날짜(YYYY-MM-DD)끼리 뺀다 ──
export const jstDate = (d: Date) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10);
export const jstWeekday = (d: Date) => new Date(d.getTime() + 9 * 3600000).getUTCDay();
const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s);
// due - today (일). 날짜가 아니면 null
export function dayDiff(due: string | null | undefined, today: string): number | null {
  if (!isYmd(due)) return null;
  return Math.round((Date.parse(due.slice(0, 10) + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000);
}
export const uploadOf = (c: RContent): string | null => {
  const up = (c.sched as { upload?: unknown } | null | undefined)?.upload;
  return isYmd(up) ? up.slice(0, 10) : null;
};

export type CardItem = { contentId: string; creatorId: string; creator: string; brand: string; title: string; date: string; du: number; sampleWaiting: boolean };
export type DealItem = { title: string; client: string; creatorId: string | null; creator: string; manager: string; date: string; du: number; ahchannel: boolean };
export type CleanupItem = { what: "card" | "deal"; creator: string; title: string; date: string; du: number; reason: string; links?: string[] };
export type Plan = { today: string; cards: CardItem[]; deals: DealItem[]; cleanup: CleanupItem[] };

const inWindow = (du: number) => du >= -WINDOW_LATE && du <= WINDOW_AHEAD;
export const isInactive = (c?: RCreator) => !!c && (c.contract_state === "ended" || !!c.dormant);
const inactiveReason = (c: RCreator) => c.contract_state === "ended" ? "계약 종료 CC" : "휴면 CC";

// 캡션에 브랜드명(정식 표기 또는 별칭)과 #pr 이 모두 있는가 (대소문자 무관)
// #pr 뒤에 영문자가 이어지면(#present, #promo 등) 다른 태그로 본다.
export function captionMatches(caption: string | null | undefined, brand?: RBrand): boolean {
  if (!caption || !brand) return false;
  const cap = caption.toLowerCase();
  if (!/#pr(?![a-z])/i.test(caption)) return false;
  return [brand.name, ...(brand.aliases ?? [])].some((n) => !!n && n.trim().length >= 2 && cap.includes(n.trim().toLowerCase()));
}

export type PlanInput = {
  today: string;
  creators: RCreator[]; brands: RBrand[]; contents: RContent[]; deals: RDeal[];
  assignments: RAssignment[]; ownPosts: ROwnPost[];
};

export function buildPlan(inp: PlanInput): Plan {
  const { today } = inp;
  const cById = new Map(inp.creators.map((c) => [c.id, c]));
  const bById = new Map(inp.brands.map((b) => [b.id, b]));
  const asg = new Set(inp.assignments.filter((a) => (a.quota ?? 1) > 0).map((a) => `${a.creator_id}|${a.brand_id}|${a.year_month}`));
  const postsBy = new Map<string, ROwnPost[]>();
  for (const p of inp.ownPosts) { const a = postsBy.get(p.creator_id) ?? []; a.push(p); postsBy.set(p.creator_id, a); }

  const cards: CardItem[] = [], deals: DealItem[] = [], cleanup: CleanupItem[] = [];

  // ── 콘텐츠 카드 (브랜드 PR) ──
  for (const c of inp.contents) {
    const date = uploadOf(c); const du = dayDiff(date, today);
    if (date == null || du == null || du > WINDOW_AHEAD) continue; // 다음 주 이후는 이번에 다루지 않음
    const cr = cById.get(c.creator_id);
    const brand = c.brand_id ? bById.get(c.brand_id) : undefined;
    const item: CardItem = {
      contentId: c.id, creatorId: c.creator_id, creator: cr?.name ?? "—", brand: brand?.name ?? "—",
      title: c.product || brand?.name || "—", date, du, sampleWaiting: c.sample_status === "waiting",
    };
    const ym = c.year_month || date.slice(0, 7);
    const toCleanup = (reason: string, links?: string[]) => cleanup.push({ what: "card", creator: item.creator, title: item.title, date, du, reason, ...(links ? { links } : {}) });
    if (cr && isInactive(cr)) { toCleanup(inactiveReason(cr)); continue; }
    if (!c.brand_id || !asg.has(`${c.creator_id}|${c.brand_id}|${ym}`)) { toCleanup(`${ym} 배정 없음`); continue; }
    if (du < 0) {
      // 이미 올렸을 가능성: 같은 CC의 개인 투고 중 예정일 ±7일 + 캡션에 브랜드명·#pr
      const hits = (postsBy.get(c.creator_id) ?? []).filter((p) => {
        const pd = isYmd(p.published_at) ? jstDate(new Date(p.published_at)) : null;
        const gap = dayDiff(pd, date);
        return gap != null && Math.abs(gap) <= POSTED_RANGE && captionMatches(p.caption, brand);
      });
      if (hits.length) { toCleanup("투고 연결 필요 (이미 올렸을 가능성)", hits.map((p) => p.permalink || "(링크 없음)")); continue; }
    }
    if (!inWindow(du)) { toCleanup(`${-du}일 지연 (15일 이상)`); continue; }
    if (!cr) continue; // 크리에이터를 찾을 수 없는 카드는 보내지 않음
    cards.push(item);
  }

  // ── PR 안건 (deals) ──
  for (const d of inp.deals) {
    if ((d.step ?? 0) >= 5) continue;
    const du = dayDiff(d.due_date, today);
    if (du == null || du > WINDOW_AHEAD) continue;
    const cr = d.creator_id ? cById.get(d.creator_id) : undefined;
    const item: DealItem = {
      title: d.title, client: d.client || "", creatorId: d.creator_id ?? null, creator: cr?.name ?? "—",
      manager: d.manager || "미지정", date: (d.due_date as string).slice(0, 10), du, ahchannel: d.type === "ahchannel",
    };
    const label = item.client ? `${item.title} (${item.client})` : item.title;
    if (cr && isInactive(cr)) { cleanup.push({ what: "deal", creator: item.creator, title: label, date: item.date, du, reason: inactiveReason(cr) }); continue; }
    if (!inWindow(du)) { cleanup.push({ what: "deal", creator: item.creator, title: label, date: item.date, du, reason: `${-du}일 지연 (15일 이상) · 납기 확인` }); continue; }
    deals.push(item);
  }

  cards.sort((a, b) => a.du - b.du || a.creator.localeCompare(b.creator));
  deals.sort((a, b) => a.du - b.du);
  cleanup.sort((a, b) => a.du - b.du);
  return { today, cards, deals, cleanup };
}

// ── 보낼 글 만들기 ──
const tagKo = (du: number) => du < 0 ? `⚠️ ${-du}일 지연` : du === 0 ? "🔴 오늘 마감" : `🟡 D-${du}`;
const md = (s: string) => s.slice(5).replace("-", "/"); // 2026-12-24 → 12/24

function groupBy<T>(arr: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of arr) { const k = key(x); const a = m.get(k) ?? []; a.push(x); m.set(k, a); }
  return m;
}

export type Post = { head: string; body: string };

// 📅 #cc_pr_gmail — 콘텐츠 카드만
export function renderCalendar(p: Plan): Post | null {
  if (!p.cards.length) return null;
  const blocks = [...groupBy(p.cards, (c) => c.creator)].map(([name, items]) =>
    `*${name}*\n` + items.map((i) => `  • ${i.title} 업로드 (${md(i.date)}) — ${tagKo(i.du)}${i.sampleWaiting ? " · 📦 샘플 미도착" : ""}`).join("\n"));
  return { head: `📅 [제작·업로드 마감 리마인드 / 制作・アップロード期日リマインド] ${p.today}`, body: blocks.join("\n\n") };
}

// 📣 #cc_pr_gmail — PR 안건만 (담당자별)
export function renderDeals(p: Plan): Post | null {
  if (!p.deals.length) return null;
  const blocks = [...groupBy(p.deals, (d) => d.manager)].map(([mgr, items]) =>
    `• 담당 / 担当: *${mgr}*\n` + items.map((i) => `   - ${i.title} (${[i.client, i.creator].filter((x) => x && x !== "—").join(" · ") || "—"}) — ${md(i.date)} ${tagKo(i.du)}`).join("\n"));
  return { head: `📣 [외부 PR 업로드 기일 리마인드 / 外部PRアップロード期日リマインド] ${p.today}`, body: blocks.join("\n\n") };
}

// 🧹 #cc_pr_gmail 전용 — 정리 필요 (#05_cc 에는 보내지 않음)
export function renderCleanup(p: Plan): Post | null {
  if (!p.cleanup.length) return null;
  const lines = p.cleanup.map((i) => `• ${i.what === "deal" ? "[PR 안건] " : ""}${i.creator} · ${i.title} (${md(i.date)}) — ${i.reason}`
    + (i.links?.length ? "\n" + i.links.map((l) => `   ↳ ${l}`).join("\n") : ""));
  return {
    head: `🧹 [정리 필요 / 要整理] ${p.today} — ${p.cleanup.length}건 (CC 채널에는 보내지 않음)`,
    body: `카드 상태·납기·투고 연결을 확인해 주세요. 자동으로 바꾸지 않습니다.\n\n${lines.join("\n")}`,
  };
}

// CC에게 보낼 항목: 콘텐츠 카드 + ah!channel 이 아닌 PR 안건 (크리에이터별)
export type CcItem = { title: string; du: number; sampleWaiting: boolean; kind: "card" | "deal" };
export function ccItems(p: Plan): Map<string, CcItem[]> {
  const m = new Map<string, CcItem[]>();
  const add = (cid: string, it: CcItem) => { const a = m.get(cid) ?? []; a.push(it); m.set(cid, a); };
  for (const c of p.cards) add(c.creatorId, { title: c.title, du: c.du, sampleWaiting: c.sampleWaiting, kind: "card" });
  for (const d of p.deals) if (!d.ahchannel && d.creatorId) add(d.creatorId, { title: d.client ? `${d.title} (${d.client})` : d.title, du: d.du, sampleWaiting: false, kind: "deal" });
  for (const a of m.values()) a.sort((x, y) => x.du - y.du);
  return m;
}

const jp = (t: string) => t.replace(/콘텐츠/g, "コンテンツ"); // 상품명 잔여 한국어 치환
const gtag = (i: CcItem) => i.sampleWaiting && i.du <= 0 ? `📦 サンプル未着（ブランド待ち・CC都合ではありません）`
  : i.du < 0 ? `⚠️ 未アップロード・締切${-i.du}日超過`
  : (i.du === 0 ? "📌 本日締切" : `⏰ あと${i.du}日`) + (i.sampleWaiting ? "（📦サンプル未着）" : "");

// #05_cc — CC가 보는 채널 (일본어)
export function renderCreatorChannel(p: Plan, names: Map<string, string>): string | null {
  const m = ccItems(p);
  if (!m.size) return null;
  let overdueCnt = 0, soonCnt = 0, sampleCnt = 0;
  const blocks: string[] = [];
  for (const [cid, items] of m) {
    items.forEach((i) => { if (i.sampleWaiting && i.du <= 0) sampleCnt++; else if (i.du < 0) overdueCnt++; else soonCnt++; });
    blocks.push(`*${names.get(cid) ?? "—"}*\n` + items.map((i) => `  • ${jp(i.title)} — ${gtag(i)}`).join("\n"));
  }
  const summary = [overdueCnt ? `⚠️ 未アップロード ${overdueCnt}件` : "", soonCnt ? `⏰ 締切間近 ${soonCnt}件` : "", sampleCnt ? `📦 サンプル未着 ${sampleCnt}件` : ""].filter(Boolean).join(" · ");
  return `🌱 アップロード リマインド ${p.today}\n`
    + `締切が過ぎて未アップロードの投稿・締切間近の投稿のご案内です。ご確認をお願いいたします🙏\n`
    + (summary ? `(${summary})\n` : "")
    + `\n${blocks.join("\n\n")}\n\n🔗 スケジュール確認: https://cc-os.81degree.com/#a-schedule`;
}

// CC 개인 메일 본문 (#05_cc 와 같은 항목)
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function creatorEmailHtml(items: CcItem[]): string {
  return `<h3>업로드 일정 리마인드</h3><ul>${items.map((i) => `<li>${i.kind === "deal" ? "PR" : "콘텐츠"}: ${esc(i.title)} —${tagKo(i.du)}</li>`).join("")}</ul><p>81'DEGREE creator-os</p>`;
}
