import type { DataProvider } from "./provider";
import type { Brand, Creator, Content, Deal, Contract, Assignment, Account } from "@/lib/types";
import { getSupabase } from "@/lib/supabase/client";
import { isMergedOwn } from "@/lib/ig/rules";

/* DB(snake_case) → 도메인 타입(camelCase) 매핑.
   RLS가 적용되므로 로그인한 사용자 권한에 맞는 행만 반환됩니다. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

// Supabase는 요청당 기본 1000행만 반환 → 전체를 페이지네이션으로 수집(누락 방지).
// id 정렬로 페이지 간 안정적 순서 보장. failed: 오류로 끝까지 읽지 못함 → 「한 줄도 없음」과 구분
async function read(table: string, cols: string): Promise<{ rows: Row[]; failed: boolean }> {
  const sb = getSupabase();
  const PAGE = 1000;
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from(table).select(cols).order("id", { ascending: true }).range(from, from + PAGE - 1);
    if (error) { console.warn(`[supabase] ${table}:`, error.message); return { rows, failed: true }; }
    const batch = (data ?? []) as Row[];
    rows.push(...batch);
    if (batch.length < PAGE) return { rows, failed: false };
  }
}
const q = async (table: string, cols = "*"): Promise<Row[]> => (await read(table, cols)).rows; // 오류가 나면 그때까지 읽은 것만 (없는 표는 빈 목록)

// caption 등 UI 미사용 컬럼 제외로 페이로드 축소, 스냅샷은 최신값 계산에 필요한 컬럼만
const CONTENT_COLS = "id,brand_id,creator_id,deal_id,client,ig_media_id,permalink,thumbnail_url,product,kind,planned_date,published_at,status,match_source,sched,archived_video_url,video_status,year_month,sample_received,sample_status,sample_courier,sample_tracking";
const SNAP_COLS = "content_id,captured_at,views,reach,likes,comments,saved,shares,avg_watch_time";

/* 순수 매핑 헬퍼 (row → 도메인 타입). 개별 메서드와 bundle()에서 공용. */
const mapBrand = (r: Row): Brand => ({
  id: r.id, code: r.code, name: r.name, aliases: r.aliases ?? [], color: r.color, logoUrl: r.logo_url ?? null, domainAllowlist: r.domain_allowlist ?? [],
  contractStart: r.contract_start, contractEnd: r.contract_end,
  monthlyQuota: r.monthly_quota, monthlyAmount: r.monthly_amount != null ? Number(r.monthly_amount) : null,
  billCompany: r.bill_company, billAddress: r.bill_address, billTel: r.bill_tel, billRep: r.bill_rep, billRegNo: r.bill_reg_no,
  brandType: r.brand_type ?? "paid", workflow: r.workflow ?? "normal", billingParty: r.billing_party ?? null,
  billBank: r.bill_bank, billTaxApplicable: r.bill_tax_applicable, billDocLang: r.bill_doc_lang, billPayerKana: r.bill_payer_kana ?? undefined,
  contractDocUrl: r.contract_doc_url, contractVerifiedAt: r.contract_verified_at, contractVerifiedBy: r.contract_verified_by,
});
const mapCreator = (r: Row, ig?: Row): Creator => ({
  id: r.id, code: r.code, pic: r.pic, name: r.name, nameKanji: r.name_kanji, nameEn: r.name_en, addressEn: r.address_en, aliases: r.aliases ?? [], handle: r.handle, photoUrl: r.photo_url,
  followers: r.followers ?? 0, status: r.status, dormant: !!r.dormant, dormantAt: r.dormant_at ?? null, contractState: r.contract_state === "ended" ? "ended" : "active", contractEndedOn: r.contract_ended_on ?? null, category: r.category, tone: r.tone, intro: r.intro, aboutMe: r.about_me, myGoal: r.my_goal, bestWorks: r.best_works ?? [],
  monthlyQuota: r.monthly_quota, contractDate: r.contract_date, startDate: r.start_date,
  email: r.email, phone: r.phone, address: r.address, bankAccount: r.bank_account, invoiceRegNo: r.invoice_reg_no,
  entityType: r.entity_type, withholding: r.withholding, contractEnd: r.contract_end,
  slackChannel: r.slack_channel,
  sns: r.sns ?? {}, rates: r.rates ?? { reels: 0, secondary: 0, offline: 0, etc: 0 },
  prCap: r.pr_cap, shiftPerWeek: r.shift_per_week != null ? Number(r.shift_per_week) : r.shift_per_week,
  shiftRemote: r.shift_remote,
  // 보수·지급일·세금·계약서 링크는 creators 에서 읽지 않음 (계약 관리 → 열람자에게만 따로 합쳐짐)
  ig: ig ? { status: ig.status, linkedAt: ig.linked_at, expiresAt: ig.expires_at, lastSyncedAt: ig.last_synced_at, failCount: ig.fail_count } : undefined,
});
const mapContent = (r: Row, bName: Map<string, string>, cName: Map<string, string>, m: Row): Content => ({
  id: r.id, brandId: bName.get(r.brand_id) ?? null, brandName: r.client ?? bName.get(r.brand_id) ?? "", creatorId: r.creator_id,
  creatorName: cName.get(r.creator_id) ?? "", dealId: r.deal_id, client: r.client, igMediaId: r.ig_media_id,
  permalink: r.permalink, thumbnailUrl: r.thumbnail_url, caption: r.caption ?? "", product: r.product, kind: r.kind,
  yearMonth: r.year_month ?? null, sampleReceived: r.sample_received ?? false, sampleStatus: r.sample_status ?? (r.sample_received ? "received" : null), sampleCourier: r.sample_courier ?? null, sampleTracking: r.sample_tracking ?? null,
  plannedDate: r.planned_date, publishedAt: r.published_at ? String(r.published_at).slice(0, 10) : null,
  status: r.status, matchSource: r.match_source, sched: r.sched ?? {}, videoStatus: r.video_status, archivedVideoUrl: r.archived_video_url,
  views: m.views ?? 0, reach: m.reach ?? 0, likes: m.likes ?? 0, comments: m.comments ?? 0, saves: m.saved ?? 0, shares: m.shares ?? 0, watch: m.avg_watch_time, manualMetrics: m.source === "manual",
});
const mapDeal = (r: Row, cName: Map<string, string>): Deal => ({
  id: r.id, code: r.code, title: r.title, client: r.client, creatorName: cName.get(r.creator_id) ?? "",
  manager: r.manager, source: r.source, type: r.type, brief: r.brief, fee: Number(r.fee ?? 0),
  tax: r.tax != null ? Number(r.tax) : null,
  secondaryFee: r.secondary_fee != null ? Number(r.secondary_fee) : null,
  // creator_deals(크리에이터용 보기)에는 share_company가 없음 → 본인 쉐어로부터 계산(화면에는 운영진만 표시)
  shareCompany: r.share_company ?? (r.share_creator != null ? 100 - Number(r.share_creator) : 50), shareCreator: r.share_creator ?? 50, dueDate: r.due_date, uploadDate: r.upload_date,
  step: r.step, contentId: r.content_id, sched: r.sched ?? {},
  receivedDate: r.received_date, paymentDue: r.payment_due, paidDate: r.paid_date, invoiceFile: r.invoice_file,
  registeredBy: r.registered_by, createdAt: r.created_at, prSeq: r.pr_seq, shareToken: r.share_token,
  droppedAt: r.dropped_at ?? null, droppedReason: r.dropped_reason ?? null,
  nextAction: r.next_action ?? null, nextActionDue: r.next_action_due ?? null, ballHolder: r.ball_holder ?? null,
  lastActivityAt: r.last_activity_at ?? null, gmailThreadUrl: r.gmail_thread_url ?? null, slackThreadUrl: r.slack_thread_url ?? null,
  needsCheck: !!r.needs_check, needsCheckReason: r.needs_check_reason ?? null,
});
const mapContract = (r: Row, bName: Map<string, string>): Contract => ({
  id: r.id, brandId: bName.get(r.brand_id) ?? r.brand_id, yearMonth: r.year_month, quota: r.quota,
  unitPrice: Number(r.unit_price ?? 0), monthlyAmount: r.monthly_amount != null ? Number(r.monthly_amount) : null, note: r.note ?? null,
});
const mapAssignment = (r: Row, cName: Map<string, string>, bName: Map<string, string>): Assignment => ({
  id: r.id, brandId: bName.get(r.brand_id) ?? r.brand_id, creatorId: cName.get(r.creator_id) ?? r.creator_id, yearMonth: r.year_month, quota: r.quota,
});
// 콘텐츠별 최신 스냅샷 맵
// 게시물별 최신 지표 — 항목마다 "값이 있는 가장 최근 행"을 사용.
// (회사 계정 공개 데이터 행은 좋아요·댓글·조회만 있어서, 그 행이 최신이어도 도달·저장이 비어 보이지 않게)
const METRIC_KEYS = ["views", "reach", "likes", "comments", "saved", "shares", "avg_watch_time"];
function latestByContent(metrics: Row[]): Map<string, Row> {
  const sorted = [...metrics].sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0));
  const latest = new Map<string, Row>();
  for (const m of sorted) {
    const cur = latest.get(m.content_id) ?? { content_id: m.content_id };
    for (const k of METRIC_KEYS) if (m[k] != null) cur[k] = m[k];
    cur.captured_at = m.captured_at;
    if (m.reach != null) cur.source = m.source ?? null; // 도달 값의 출처로 '직접 입력' 표시
    latest.set(m.content_id, cur);
  }
  return latest;
}
// 콘텐츠 목록. PR 카드와 합쳐진 일반 투고는 목록·아카이브·합계 어디에도 나오지 않게 여기서 뺌
async function qContents(): Promise<Row[]> { return (await q("contents", CONTENT_COLS)).filter((r) => !isMergedOwn(r)); }
// 게시물 지표: 게시물마다 최신값 한 줄만 있는 보기(content_latest_metrics)를 읽음 → 지표 표가 매일 늘어나도 읽는 양은 게시물 수만큼만
// 보기를 읽지 못하면(SQL 실행 전 등) 지표 표 전체를 읽음. 화면에 나오는 값은 같음. 출처(source) 칸은 있으면 함께 — 없으면 기본 칸만
async function qSnaps(): Promise<Row[]> {
  const latest = await read("content_latest_metrics", `${SNAP_COLS},source`);
  if (!latest.failed) return latest.rows;
  const probe = await getSupabase().from("content_metric_snapshots").select("source").limit(1);
  return q("content_metric_snapshots", probe.error ? SNAP_COLS : `${SNAP_COLS},source`);
}

// 크리에이터 목록: creators 표(관리자=전체, 크리에이터=본인만) + creators_directory(브랜드용 공개 칸만)를 합침.
// 브랜드 계정은 계좌·주소·전화 같은 개인정보 없이 공개 칸만 받음. (directory가 아직 없으면 빈 목록으로 넘어감)
// creators 는 필요한 칸만 지정해서 받음 → 금액·계약서 칸(삭제 전까지 남아 있는 옛 칸)이 브라우저로 오지 않게.
// (아직 SQL을 안 돌려 없는 칸이 있으면 전체(*)로 다시 받고 금액 칸은 버림)
const CREATOR_COLS = "id,code,pic,name,name_kanji,name_en,address_en,aliases,handle,photo_url,followers,status,dormant,dormant_at,category,tone,intro,about_me,my_goal,best_works,monthly_quota,contract_date,start_date,email,phone,address,bank_account,invoice_reg_no,entity_type,withholding,contract_end,slack_channel,sns,rates,pr_cap,shift_per_week,shift_remote,user_id,contract_state,contract_ended_on";
const MONEY_COLS = ["fixed_cost", "base_fee", "fixed_cost_tax", "pay_cycle", "contract_signed_on", "contract_doc_url", "contract_verified_at", "contract_verified_by"];
async function qCreatorRows(): Promise<Row[]> {
  const probe = await getSupabase().from("creators").select(CREATOR_COLS).limit(1);
  if (!probe.error) return q("creators", CREATOR_COLS);
  const rows = await q("creators");
  for (const r of rows) for (const k of MONEY_COLS) delete r[k];
  return rows;
}
async function qCreators(): Promise<Row[]> {
  const [full, dir] = await Promise.all([qCreatorRows(), q("creators_directory")]);
  const byId = new Map<string, Row>();
  for (const r of dir) byId.set(r.id, r);
  for (const r of full) byId.set(r.id, r); // 전체 칸이 있는 행이 우선
  return [...byId.values()];
}
// PR 안건: deals 표(관리자=전체) + creator_deals 보기(크리에이터=본인 안건, 화면에 필요한 칸만)를 합침.
// creator_deals_view.sql 실행 후 크리에이터는 deals를 직접 못 읽고, 내부 칸(다음 할 일·차례·회사 몫·스레드 링크·브리프 등)이
// 빠진 보기만 받음. (보기가 아직 없으면 빈 목록으로 넘어가 지금처럼 deals만 사용)
async function qDeals(): Promise<Row[]> {
  const [full, mine] = await Promise.all([q("deals"), q("creator_deals")]);
  const byId = new Map<string, Row>();
  for (const r of mine) byId.set(r.id, r);
  for (const r of full) byId.set(r.id, r); // 전체 칸이 있는 행이 우선(운영진)
  return [...byId.values()];
}
// IG 연동 상태: 접속 토큰(token)은 화면에 필요 없으므로 가져오지 않음
// ⚠️ 브라우저는 supabase/ig_token_guard.sql 에서 허용한 칸만 읽을 수 있음 → 칸을 더하려면 그 파일의 허용 목록에도 넣고 먼저 실행해야 함 (안 그러면 연동 상태가 모두 「미연결」로 보임)
const IG_COLS = "creator_id,status,linked_at,expires_at,last_synced_at,fail_count";

export const supabaseProvider: DataProvider = {
  async brands() { return (await q("brands")).map(mapBrand); },
  async creators() {
    const [rows, igs] = await Promise.all([qCreators(), q("ig_accounts", IG_COLS)]);
    const igByCreator = new Map(igs.map((i) => [i.creator_id, i]));
    return rows.map((r) => mapCreator(r, igByCreator.get(r.id)));
  },
  async contents() {
    const [rows, brands, creators, metrics] = await Promise.all([qContents(), q("brands"), qCreators(), qSnaps()]);
    const bName = new Map(brands.map((b) => [b.id, b.name]));
    const cName = new Map(creators.map((c) => [c.id, c.name]));
    const latest = latestByContent(metrics);
    return rows.map((r) => mapContent(r, bName, cName, latest.get(r.id) ?? {}));
  },
  async deals() {
    const [rows, creators] = await Promise.all([qDeals(), qCreators()]);
    const cName = new Map(creators.map((c) => [c.id, c.name]));
    return rows.map((r) => mapDeal(r, cName));
  },
  async contracts() {
    const [rows, brands] = await Promise.all([q("contracts"), q("brands")]);
    const bName = new Map(brands.map((b) => [b.id, b.name]));
    return rows.map((r) => mapContract(r, bName));
  },
  async assignments() {
    const [rows, creators, brands] = await Promise.all([q("assignments"), qCreators(), q("brands")]);
    const cName = new Map(creators.map((c) => [c.id, c.name]));
    const bName = new Map(brands.map((b) => [b.id, b.name]));
    return rows.map((r) => mapAssignment(r, cName, bName));
  },
  async accounts() {
    return (await q("profiles")).map((r): Account => ({
      email: r.email ?? "", role: r.role, scope: r.role === "admin" ? "81degree" : "—", status: r.status, lastLogin: r.last_login_at,
    }));
  },
  // 초기 로딩용 통합 페치 — 각 테이블 1회만 조회(중복 제거) + 단일 배리어로 최대 병렬화.
  async bundle() {
    const [brandRows, creatorRows, igs, contentRows, metrics, dealRows, contractRows, assignRows] = await Promise.all([
      q("brands"), qCreators(), q("ig_accounts", IG_COLS),
      qContents(), qSnaps(),
      qDeals(), q("contracts"), q("assignments"),
    ]);
    const bName = new Map(brandRows.map((b) => [b.id, b.name]));
    const cName = new Map(creatorRows.map((c) => [c.id, c.name]));
    const igByCreator = new Map(igs.map((i) => [i.creator_id, i]));
    const latest = latestByContent(metrics);
    return {
      brands: brandRows.map(mapBrand),
      creators: creatorRows.map((r) => mapCreator(r, igByCreator.get(r.id))),
      contents: contentRows.map((r) => mapContent(r, bName, cName, latest.get(r.id) ?? {})),
      deals: dealRows.map((r) => mapDeal(r, cName)),
      contracts: contractRows.map((r) => mapContract(r, bName)),
      assignments: assignRows.map((r) => mapAssignment(r, cName, bName)),
    };
  },
};
