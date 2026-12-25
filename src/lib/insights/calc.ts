// 인사이트 화면 계산 (요청서 ⑦-3). 화면·DB와 분리된 순수 계산만 — 서버(/api/insights)와 테스트가 씀.
// 원칙: 도달은 중앙값 · 비율은 합계÷합계(도달 없는 게시물 제외) · 값이 없으면 0이 아니라 null · 금액은 다루지 않음
import { addDays, ARCHIVE_SINCE, coveredDays, diffDays, elapsedDays, followerPoints, inRuns, monthEnd, pointAt, zeroRuns, type LatestMetric } from "@/lib/ig/rules";
import { accuracy, estimateFollowers, followersOn, type Accuracy, type DailyRow, type HideReason } from "./estimate";

export type PeriodKey = "7d" | "30d" | "this_month" | "last_month" | "all";
export const PERIODS: PeriodKey[] = ["7d", "30d", "this_month", "last_month", "all"];
export type Period = { key: PeriodKey; start: string; end: string; days: number; base: string; prevStart: string; prevEnd: string };
/** today: 일본 날짜. 끝은 어제(오늘은 아직 안 끝난 날). base: 팔로워 증감의 기준일(시작 전날) */
export function periodRange(key: PeriodKey, today: string): Period {
  const first = today.slice(0, 8) + "01";
  let end = addDays(today, -1), start = addDays(end, key === "30d" ? -29 : -6);
  if (key === "this_month") { start = first; if (end < start) end = start; }
  if (key === "last_month") { end = addDays(first, -1); start = end.slice(0, 8) + "01"; }
  if (key === "all") start = ARCHIVE_SINCE;
  const days = diffDays(start, end) + 1;
  if (key === "all") return { key, start, end, days, base: addDays(start, -1), prevStart: start, prevEnd: addDays(start, -1) }; // 비교할 이전 기간 없음 (빈 기간)
  return { key, start, end, days, base: addDays(start, -1), prevStart: addDays(start, -days), prevEnd: addDays(start, -1) };
}

// ── 입력 (서버가 DB에서 모은 CC 1명분) ──
/** tagged: PR 카드가 없는 일반 투고인데 캡션에 #PR·#ad·#광고가 있음. 캡션 원문은 서버 밖으로 보내지 않으므로 여기에 담지 않음.
 *  linked: 인스타 게시물과 연결돼 지표를 받는 줄. cards: 링크가 같은 PR 카드 여러 장을 1건으로 합쳤을 때 그 카드들 (dedupePosts가 채움) */
export type RawPost = { id: string; kind: string; tagged?: boolean; linked?: true; cards?: { id: string; brand: string | null }[]; brand: string | null; title: string; permalink: string | null; thumb: string | null; day: string | null; m: LatestMetric };
/** metrics_captured_at: 월간 값을 받은 시각. until: 달 중간(계약 종료일)까지만 받았을 때 그 마지막 날 */
export type RawMonth = { month: string; metrics_captured_at?: string | null; until?: string | null } & Partial<Record<"reach" | "reach_followers" | "reach_non_followers" | "views" | "accounts_engaged" | "profile_links_taps", number | null>>;
export type Split = { female: number | null; unknown: number | null; ages: [string, number][] };
export type RawAudience = Split & { countries: [string, number][]; cities: [string, number][]; date: string };
export type RawEngaged = Split & { date: string; timeframe: string | null };
/** 스토리 1개 (숫자만). insufficient: 시청자 5명 미만이라 인스타가 값을 주지 않음 */
export type StoryView = { id: string; postedAt: string | null; insufficient: boolean } & Record<"views" | "reach" | "shares" | "profile_visits" | "follows" | "tap_forward" | "tap_back" | "tap_exit" | "swipe_forward", number | null>;
export type RawCreator = {
  id: string; code: string | null; name: string; handle: string | null; dormant: boolean; contractState: "active" | "ended"; contractEndedOn: string | null;
  connected: boolean; noLink?: true; // noLink: 인스타를 연동한 적이 없음
  followers: { date: string; followers: number | null }[];
  daily: DailyRow[];
  contractStart?: string | null; // 운영진에게만 (열람자에게는 보내지 않음)
  closed?: ({ month: string } & Omit<MonthFigures, "follows" | "unfollows">)[]; // 저장된 월 마감 기록 (최근 두 달)
  months: RawMonth[]; posts: RawPost[]; audience: RawAudience | null; engaged: RawEngaged | null;
  stories?: StoryView[]; // 최신순
};

// ── 계산 ──
const r1 = (x: number) => Math.round(x * 10) / 10, r2 = (x: number) => Math.round(x * 100) / 100;
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
}
/** 분자 합계 ÷ 분모 합계. 둘 다 있는 게시물만 */
function ratio(rows: [number | null | undefined, number | null | undefined][]): number | null {
  let a = 0, b = 0;
  for (const [x, y] of rows) if (x != null && y != null && y > 0) { a += x; b += y; }
  return b ? a / b : null;
}
const pct = (x: number | null) => (x == null ? null : r2(x * 100));
const engSum = (m: LatestMetric) => (m.likes == null || m.comments == null || m.saved == null || m.shares == null ? null : m.likes + m.comments + m.saved + m.shares);

export type PostStats = { posts: number; reachMedian: number | null; saveRate: number | null; shareRate: number | null; engRate: number | null; watch: number | null; skipRate: number | null };
export function postStats(posts: RawPost[]): PostStats {
  const ms = posts.map((p) => p.m);
  const med = median(ms.flatMap((m) => (m.reach ? [m.reach] : [])));
  const weighted = (k: "avg_watch_time" | "skip_rate") => { const x = ratio(ms.map((m) => [m[k] != null && m.views != null ? m[k]! * m.views : null, m.views])); return x == null ? null : r1(x); };
  return {
    posts: posts.length, reachMedian: med == null ? null : Math.round(med),
    saveRate: pct(ratio(ms.map((m) => [m.saved, m.reach]))), shareRate: pct(ratio(ms.map((m) => [m.shares, m.reach]))), engRate: pct(ratio(ms.map((m) => [engSum(m), m.reach]))),
    watch: weighted("avg_watch_time"), skipRate: weighted("skip_rate"),
  };
}

/** 게시물 주소에서 게시물마다 다른 글자. 게시물 주소가 아니면 null */
export const postCode = (u: string | null) => u?.match(/\/(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;
const hasCard = (p: { kind: string }) => p.kind !== "own";
/** 인사이트에서 PR로 계산하는 게시물: PR 카드가 있거나, 캡션에 #PR이 있는 일반 투고. 평가·이행률·정산은 이 판정을 쓰지 않음(contents.kind 그대로) */
export const isPr = (p: { kind: string; tagged?: boolean }) => hasCard(p) || !!p.tagged;
/** 링크가 같은 줄들을 게시물 1건으로. 앞의 줄에 없는 값만 뒤의 줄에서 채움.
 *  PR 카드가 1장이면 카드 → 일반 투고 순. 여러 장이면(영상 하나로 여러 브랜드를 소개) 인스타와 연결된 줄 → 투고일이 이른 줄 순 */
function mergeSame(rows: RawPost[]): RawPost {
  const many = rows.filter(hasCard).length > 1, rank = (p: RawPost) => (p.linked ? "0" : "1") + (p.day ?? "9");
  const list = many ? [...rows].sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0)) : rows, cards = list.filter(hasCard), m: LatestMetric = { ...list[0].m };
  for (const r of list) for (const [k, v] of Object.entries(r.m)) if (v != null && m[k as keyof LatestMetric] == null) (m as Record<string, unknown>)[k] = v;
  return { ...cards[0], m, day: list.find((r) => r.day)?.day ?? null, thumb: list.find((r) => r.thumb)?.thumb ?? null, ...(many ? { cards: cards.map(({ id, brand }) => ({ id, brand })) } : {}) };
}
/** 같은 게시물이 PR 카드 여러 장이나 PR 카드와 일반 투고로 있으면 PR 1건으로 합침. 인사이트에서만 씀 — contents, PR 투고 건수, 이행률, 평가, 정산은 카드마다 그대로 셈 */
export function dedupePosts(posts: RawPost[]): RawPost[] {
  const same = new Map<string, RawPost[]>(), rest: RawPost[] = [];
  for (const p of posts.filter(hasCard)) { const k = postCode(p.permalink) ?? `#${p.id}`; same.set(k, [...(same.get(k) ?? []), p]); }
  for (const o of posts.filter((p) => !hasCard(p))) { const g = same.get(postCode(o.permalink) ?? ""); if (g) g.push(o); else rest.push(o); }
  return [...[...same.values()].map(mergeSame), ...rest];
}
/** 그 게시물의 브랜드 (같은 이름은 한 번). 모르면 null이 들어 있음 */
const brandsOf = (p: RawPost) => [...new Set((p.cards ?? [p]).map((c) => c.brand))];
// 연결이 끊긴 CC는 공개 데이터(좋아요·댓글)만 남김
const publicOnly = (m: LatestMetric): LatestMetric => ({ likes: m.likes, comments: m.comments, captured_at: m.captured_at });

/** 추정으로 계산한 기간 증감 (요청서 ⑩-B-2). followers: 끝날의 실제 기록이 없을 때만 */
export type ChangeEst = Record<"followers" | "change" | "changePct", number | null>;
/** followers·change: 실제 기록만. est: 실제 기록만으로 기간 증감을 계산할 수 없을 때만 (화면에 「추정」을 붙임) */
export type PeriodStats = PostStats & { followers: number | null; followersAt: string | null; followersFrom: string | null; change: number | null; changePct: number | null; est: ChangeEst | null };
/** 추정 팔로워 (날짜 → 값). 숨기는 조건(비교할 날 부족·오차가 큼·뒤바뀜 의심)에 걸리면 비어 있음 */
function estimated(raw: RawCreator, since: string): { hide: HideReason | null; by: Map<string, number> } {
  const hide = accuracy(raw.followers, raw.daily).hide;
  return { hide, by: new Map((hide ? [] : estimateFollowers(raw.followers, raw.daily, since)).map((p) => [p.date, p.followers])) };
}
/** whole(전체 기간): 6/1에는 실제 기록이 없으므로 「가장 이른 실제 기록」과 비교. 추정값은 쓰지 않음 */
function followerChange(raw: RawCreator, start: string, end: string, by: Map<string, number>, whole = false) {
  const before = addDays(start, -1), pts = followerPoints(raw.followers), last = pointAt(pts, end), base = whole ? pts.find((p) => p.date >= start) : pointAt(pts, before);
  const ok = last && base && last.date > base.date, diff = (a: number, b: number) => ({ change: a - b, changePct: r2(((a - b) / b) * 100) });
  let est: ChangeEst | null = null;
  if (!whole && !(last && base)) { // 실제 기록이 한쪽이라도 없을 때만. 두 날의 값은 마감과 같은 순서로 고름
    const on = (d: string) => { const p = followersOn(pts, by, d); return p.real?.followers ?? p.est; };
    const a = on(end), b = on(before), e = last ? null : a;
    if (e != null || (a != null && b != null)) est = { followers: e, ...(a != null && b != null ? diff(a, b) : { change: null, changePct: null }) };
  }
  return { followers: last?.followers ?? null, followersAt: last?.date ?? null, followersFrom: ok ? base.date : null, ...(ok ? diff(last.followers, base.followers) : { change: null, changePct: null }), est };
}
/** 연결이 끊겨도 「전체 기간」에서는 그동안 받아 둔 기록을 그대로 보여 줌 */
const visible = (raw: RawCreator, key: PeriodKey) => raw.connected || key === "all";
function prepared(raw: RawCreator, key: PeriodKey): RawPost[] {
  const ps = dedupePosts(raw.posts);
  return visible(raw, key) ? ps : ps.map((p) => ({ ...p, m: publicOnly(p.m) }));
}
const within = (posts: RawPost[], a: string, b: string) => posts.filter((p) => p.day && p.day >= a && p.day <= b);
export const prevMonthOf = (ym: string) => addDays(ym + "-01", -1).slice(0, 7);

// ── 월 값 (요청서 ⑩-A-1): 월 마감 기록과 「계정 성과 (월간)」 카드가 함께 쓰는 계산. 두 곳의 숫자가 달라지지 않게 여기서만 계산함 ──
/** 그 달에서 셀 마지막 날(월말, 계약이 달 중간에 끝났으면 종료일, cut이 있으면 그날까지). 그 달 전에 끝났으면 null */
export function lastDayOf(raw: Pick<RawCreator, "contractState" | "contractEndedOn">, month: string, cut?: string): string | null {
  const end = [monthEnd(month), raw.contractState === "ended" ? raw.contractEndedOn : null, cut].filter((d): d is string => !!d).sort()[0];
  return end < month + "-01" ? null : end;
}
/** 쓸 수 있는 월간 값과 그 값이 덮은 날 수. 계약 종료일 뒤까지 들어간 값은 쓰지 않음 */
export function monthRow(raw: RawCreator, month: string): { m: RawMonth; days: number } | null {
  const m = raw.months.find((x) => x.month === month), last = lastDayOf(raw, month), days = coveredDays(month, m?.until);
  return m && last && days <= +last.slice(8, 10) ? { m, days } : null;
}
/** views_days: 조회수에 들어간 날 수. reach_days: 도달·반응한 계정 수가 덮은 날 수 */
export type MonthFigures = Record<"views" | "views_days" | "reach" | "reach_days" | "accounts_engaged" | "follows" | "unfollows", number | null>;
/** 조회수: 그 달 모든 날의 일별 값이 있으면 합계(31일인 달도 31일치), 하루라도 없으면 월간 값.
 *  팔로우·언팔로우: 일별 합계, 하루라도 없으면 비움. 도달·반응한 계정 수: 같은 사람을 한 번만 센 값이라 더할 수 없음 → 월간 값 그대로. cut: 진행 중인 달은 이날까지만 */
export function monthFigures(raw: RawCreator, month: string, cut?: string): MonthFigures {
  const first = month + "-01", last = lastDayOf(raw, month, cut), row = monthRow(raw, month), m = row?.m;
  const daily = last ? raw.daily.filter((d) => d.date >= first && d.date <= last) : [], days = last ? +last.slice(8, 10) : 0;
  const whole = daily.length === days && !zeroRuns(raw.daily).some(([a, b]) => a <= last! && b >= first); // 「확인 필요」 구간이 걸친 달은 더하지 않음
  const sum = (k: "views" | "follows" | "unfollows") => (last && whole && daily.every((d) => d[k] != null) ? daily.reduce((s, d) => s + d[k]!, 0) : null);
  const views = sum("views"), reach = m?.reach ?? null, engaged = m?.accounts_engaged ?? null;
  return { views: views ?? m?.views ?? null, views_days: views != null ? days : m?.views != null ? row!.days : null,
    reach, accounts_engaged: engaged, reach_days: reach != null || engaged != null ? row!.days : null, follows: sum("follows"), unfollows: sum("unfollows") };
}

/** viewsDays·reachDays: 며칠치인지 (달의 날 수보다 적으면 화면에 「1~30일 기준」을 붙임. reachDays는 도달·비팔로워 비중·반응한 계정 수·링크 클릭) */
export type MonthView = { month: string } & Record<"reach" | "nonFollowerPct" | "views" | "engaged" | "linkTaps" | "viewsDays" | "reachDays", number | null>;
function monthView(raw: RawCreator, month: string, show: boolean): MonthView | null {
  if (!show) return null;
  const f = raw.closed?.find((x) => x.month === month) ?? monthFigures(raw, month), row = monthRow(raw, month), m = row?.m; // 마감된 달은 마감 기록의 숫자 그대로
  const all = m?.reach_followers != null && m.reach_non_followers != null ? m.reach_followers + m.reach_non_followers : 0;
  const v = { reach: f.reach, nonFollowerPct: all ? r1((m!.reach_non_followers! / all) * 100) : null, views: f.views, engaged: f.accounts_engaged, linkTaps: m?.profile_links_taps ?? null };
  return Object.values(v).some((x) => x != null) ? { month, ...v, viewsDays: f.views_days, reachDays: f.reach_days ?? row?.days ?? null } : null;
}
/** 데이터 기준일: 팔로워·게시물 지표 중 가장 최근에 받은 날 */
function basisDay(raw: RawCreator, last: string | null): string | null {
  const days = raw.posts.flatMap((p) => (p.m.captured_at ? [p.m.captured_at.slice(0, 10)] : []));
  return [...days, ...(last ? [last] : [])].sort().at(-1) ?? null;
}

/** noCard: PR 카드 없이 캡션의 #PR로 판정한 게시물 (운영진에게만 보냄). brand: 여러 브랜드를 소개한 게시물이면 모두 */
export type PostView = { id: string; pr: boolean; noCard?: true; brand: string | null; title: string; permalink: string | null; thumb: string | null; day: string; elapsed: number | null;
  views: number | null; reach: number | null; likes: number | null; comments: number | null; saveRate: number | null; shareRate: number | null; engRate: number | null; watch: number | null; skipRate: number | null };
const noCard = (p: RawPost, staff: boolean) => (staff && !hasCard(p) && p.tagged ? { noCard: true as const } : {});
const postView = (p: RawPost, staff: boolean): PostView => {
  const s = postStats([p]);
  return { id: p.id, pr: isPr(p), ...noCard(p, staff), brand: brandsOf(p).filter(Boolean).join(", ") || null, title: p.title, permalink: p.permalink, thumb: p.thumb, day: p.day!, elapsed: p.m.captured_at ? Math.max(0, elapsedDays(p.day!, p.m.captured_at)) : null,
    views: p.m.views ?? null, reach: p.m.reach ?? null, likes: p.m.likes ?? null, comments: p.m.comments ?? null, saveRate: s.saveRate, shareRate: s.shareRate, engRate: s.engRate, watch: p.m.avg_watch_time ?? null, skipRate: p.m.skip_rate ?? null };
};
/** followers: 실제 기록만. est: 추정 (실제 기록이 없는 날에만). check: 모든 값이 0인 날이 7일 이상 이어져 확인이 필요한 날 */
export type DayView = { date: string; followers: number | null; est: number | null; check?: true; change: number | null; follows: number | null; unfollows: number | null; posts: { title: string; pr: boolean; noCard?: true }[] };

// 자동 요약: 문장은 화면에서 언어에 맞게 만듦
export type SummaryItem = { k: "nodata" }
  | { k: "followers"; change: number; pct: number; prev: number | null; est?: true; prevEst?: true } // est·prevEst: 추정으로 계산한 값
  | { k: "reach"; median: number; prev: number | null; posts: number }
  | { k: "best"; title: string; saveRate: number; avg: number }
  | { k: "prown"; pr: number; own: number };
function summarize(now: PeriodStats, prev: PeriodStats, pr: PostStats, own: PostStats, posts: PostView[]): SummaryItem[] {
  const out: SummaryItem[] = [];
  const f = now.change != null ? now : now.est, p = prev.change ?? prev.est?.change ?? null;
  if (f?.change != null && f.changePct != null) out.push({ k: "followers", change: f.change, pct: f.changePct, prev: p, ...(now.change == null ? { est: true as const } : {}), ...(prev.change == null && p != null ? { prevEst: true as const } : {}) });
  if (now.reachMedian != null) out.push({ k: "reach", median: now.reachMedian, prev: prev.reachMedian, posts: now.posts });
  const best = posts.filter((p) => p.saveRate != null).sort((a, b) => b.saveRate! - a.saveRate!);
  if (best.length > 1) out.push({ k: "best", title: best[0].title, saveRate: best[0].saveRate!, avg: now.saveRate! });
  if (pr.reachMedian != null && own.reachMedian != null) out.push({ k: "prown", pr: pr.reachMedian, own: own.reachMedian });
  return out.length ? out : [{ k: "nodata" }];
}

export type Head = Pick<RawCreator, "id" | "code" | "name" | "handle" | "dormant" | "contractState" | "contractEndedOn" | "connected">;
export const head = (r: RawCreator): Head => ({ id: r.id, code: r.code, name: r.name, handle: r.handle, dormant: r.dormant, contractState: r.contractState, contractEndedOn: r.contractEndedOn, connected: r.connected });
export type CreatorInsight = Head & {
  period: Period; basis: string | null; now: PeriodStats; prev: PeriodStats; days: DayView[];
  month: MonthView | null; monthPrev: MonthView | null; monthKey: string;
  posts: PostView[]; pr: PostStats; own: PostStats; brands: ({ brand: string; noCard?: true } & PostStats)[];
  audience: RawAudience | null; engaged: RawEngaged | null; summary: SummaryItem[]; stories: StoryView[];
  stored: boolean; // 연결은 끊겼지만 받아 둔 기록을 보여 주는 중
  est: { from: string; followers: number; change: number | null; changePct: number | null } | null; estHide: HideReason | null; contractStart?: string | null;
};
/** staff: 운영진이 보는 화면. 열람자에게는 「카드 없음」 표시를 보내지 않음 */
export function buildCreator(raw: RawCreator, key: PeriodKey, today: string, staff = false): CreatorInsight {
  const period = periodRange(key, today), posts = prepared(raw, key), show = visible(raw, key), whole = key === "all";
  const cur = within(posts, period.start, period.end), old = within(posts, period.prevStart, period.prevEnd);
  const { hide, by: est } = estimated(raw, whole ? period.start : addDays(period.prevStart, -1));
  const now = { ...postStats(cur), ...followerChange(raw, period.start, period.end, est, whole) };
  const prev = { ...postStats(old), ...followerChange(raw, period.prevStart, period.prevEnd, est, whole) };
  const fol = new Map(followerPoints(raw.followers).map((p) => [p.date, p.followers]));
  const daily = new Map(raw.daily.map((d) => [d.date, d])), runs = zeroRuns(raw.daily);
  const firstEst = whole ? [...est].find(([d]) => !now.followersFrom || d < now.followersFrom) : undefined; // 첫 실제 기록보다 앞까지 거슬러 갔을 때만
  const days = Array.from({ length: period.days }, (_, i): DayView => {
    const date = addDays(period.start, i), a = fol.get(date), b = fol.get(addDays(date, -1)), check = show && inRuns(runs, date), d = show && !check ? daily.get(date) : undefined;
    return { date, followers: a ?? null, est: a == null ? est.get(date) ?? null : null, ...(check ? { check } : {}), change: a != null && b != null ? a - b : null, follows: d?.follows ?? null, unfollows: d?.unfollows ?? null,
      posts: cur.filter((p) => p.day === date).map((p) => ({ title: p.title, pr: isPr(p), ...noCard(p, staff) })) };
  });
  const prs = cur.filter(isPr), pr = postStats(prs), own = postStats(cur.filter((p) => !isPr(p)));
  // 브랜드별: 여러 브랜드를 소개한 게시물은 브랜드마다 1건. 이름을 모르는 것은 「—」. 카드 없는 PR은 운영진에게만 따로 묶어 보여 줌
  const groups = new Map<string, { brand: string; noCard?: true; list: RawPost[] }>();
  for (const p of prs) for (const b of brandsOf(p)) { const g = { brand: b ?? "—", ...noCard(p, staff) }, k = JSON.stringify(g); groups.set(k, { ...g, list: [...(groups.get(k)?.list ?? []), p] }); }
  const views = cur.map((p) => postView(p, staff));
  const monthKey = prevMonthOf(today.slice(0, 7));
  return {
    ...head(raw), period, basis: basisDay(raw, now.followersAt), now, prev, days,
    month: monthView(raw, monthKey, show), monthPrev: monthView(raw, prevMonthOf(monthKey), show), monthKey,
    posts: views, pr, own,
    brands: [...groups.values()].map(({ list, ...g }) => ({ ...g, ...postStats(list) })).sort((a, b) => b.posts - a.posts || a.brand.localeCompare(b.brand)),
    audience: show ? raw.audience : null, engaged: show ? raw.engaged : null, summary: summarize(now, prev, pr, own, views),
    stories: show ? raw.stories ?? [] : [], stored: show && !raw.connected, estHide: whole ? hide : null,
    est: firstEst ? { from: firstEst[0], followers: firstEst[1], change: now.followers == null ? null : now.followers - firstEst[1], changePct: now.followers == null ? null : r2(((now.followers - firstEst[1]) / firstEst[1]) * 100) } : null,
    ...(raw.contractStart ? { contractStart: raw.contractStart } : {}),
  };
}

/** 추정 정확도 표 한 줄 (운영진만) */
export type AccuracyRow = Pick<Head, "id" | "code" | "name"> & Accuracy;
export const accuracyRow = (raw: RawCreator): AccuracyRow => ({ id: raw.id, code: raw.code, name: raw.name, ...accuracy(raw.followers, raw.daily) });

export type CompareRow = Head & PeriodStats & { stored: boolean; nonFollowerPct: number | null; female: number | null; basis: string | null };
export function compareRow(raw: RawCreator, key: PeriodKey, today: string): CompareRow {
  const p = periodRange(key, today), f = followerChange(raw, p.start, p.end, estimated(raw, addDays(p.start, -1)).by, key === "all"), show = visible(raw, key);
  return { ...head(raw), stored: show && !raw.connected, ...postStats(within(prepared(raw, key), p.start, p.end)), ...f,
    nonFollowerPct: monthView(raw, prevMonthOf(today.slice(0, 7)), show)?.nonFollowerPct ?? null, female: show ? raw.audience?.female ?? null : null, basis: basisDay(raw, f.followersAt) };
}
