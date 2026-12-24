// 인사이트 화면 계산 (요청서 ⑦-3). 화면·DB와 분리된 순수 계산만 — 서버(/api/insights)와 테스트가 씀.
// 원칙: 도달은 중앙값 · 비율은 합계÷합계(도달 없는 게시물 제외) · 값이 없으면 0이 아니라 null · 금액은 다루지 않음
import { addDays, diffDays, elapsedDays, followerPoints, pointAt, type LatestMetric } from "@/lib/ig/rules";

export type PeriodKey = "7d" | "30d" | "this_month" | "last_month";
export const PERIODS: PeriodKey[] = ["7d", "30d", "this_month", "last_month"];
export type Period = { key: PeriodKey; start: string; end: string; days: number; base: string; prevStart: string; prevEnd: string };
/** today: 일본 날짜. 끝은 어제(오늘은 아직 안 끝난 날). base: 팔로워 증감의 기준일(시작 전날) */
export function periodRange(key: PeriodKey, today: string): Period {
  const first = today.slice(0, 8) + "01";
  let end = addDays(today, -1), start = addDays(end, key === "30d" ? -29 : -6);
  if (key === "this_month") { start = first; if (end < start) end = start; }
  if (key === "last_month") { end = addDays(first, -1); start = end.slice(0, 8) + "01"; }
  const days = diffDays(start, end) + 1;
  return { key, start, end, days, base: addDays(start, -1), prevStart: addDays(start, -days), prevEnd: addDays(start, -1) };
}

// ── 입력 (서버가 DB에서 모은 CC 1명분) ──
export type RawPost = { id: string; kind: string; brand: string | null; title: string; permalink: string | null; thumb: string | null; day: string | null; m: LatestMetric };
export type RawMonth = { month: string } & Partial<Record<"reach" | "reach_followers" | "reach_non_followers" | "views" | "accounts_engaged" | "profile_links_taps", number | null>>;
export type Split = { female: number | null; unknown: number | null; ages: [string, number][] };
export type RawAudience = Split & { countries: [string, number][]; cities: [string, number][]; date: string };
export type RawEngaged = Split & { date: string; timeframe: string | null };
/** 스토리 1개 (숫자만). insufficient: 시청자 5명 미만이라 인스타가 값을 주지 않음 */
export type StoryView = { id: string; postedAt: string | null; insufficient: boolean } & Record<"views" | "reach" | "shares" | "profile_visits" | "follows" | "tap_forward" | "tap_back" | "tap_exit" | "swipe_forward", number | null>;
export type RawCreator = {
  id: string; code: string | null; name: string; handle: string | null; dormant: boolean; contractState: "active" | "ended"; contractEndedOn: string | null;
  connected: boolean;
  followers: { date: string; followers: number | null }[];
  daily: { date: string; follows: number | null; unfollows: number | null }[];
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

const code = (u: string | null) => u?.match(/\/(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;
const isPr = (p: { kind: string }) => p.kind !== "own";
/** 같은 게시물이 PR 카드와 일반 투고로 두 번 있으면 PR 카드만 남기고 지표를 합침 (DB에서 합치기 전에도 두 번 세지 않게) */
export function dedupePosts(posts: RawPost[]): RawPost[] {
  const prBy = new Map<string, RawPost>();
  const out = posts.filter(isPr).map((p) => ({ ...p, m: { ...p.m } }));
  for (const p of out) { const c = code(p.permalink); if (c) prBy.set(c, p); }
  for (const o of posts.filter((p) => !isPr(p))) {
    const c = code(o.permalink), pr = c ? prBy.get(c) : undefined;
    if (!pr) { out.push(o); continue; }
    for (const [k, v] of Object.entries(o.m)) if (v != null && pr.m[k as keyof LatestMetric] == null) (pr.m as Record<string, unknown>)[k] = v;
    pr.day ??= o.day; pr.thumb ??= o.thumb;
  }
  return out;
}
// 연결이 끊긴 CC는 공개 데이터(좋아요·댓글)만 남김
const publicOnly = (m: LatestMetric): LatestMetric => ({ likes: m.likes, comments: m.comments, captured_at: m.captured_at });

export type PeriodStats = PostStats & { followers: number | null; followersAt: string | null; followersFrom: string | null; change: number | null; changePct: number | null };
function followerChange(raw: RawCreator, start: string, end: string) {
  const pts = followerPoints(raw.followers), last = pointAt(pts, end), base = pointAt(pts, addDays(start, -1));
  const ok = last && base && last.date > base.date;
  return { followers: last?.followers ?? null, followersAt: last?.date ?? null, followersFrom: ok ? base.date : null,
    change: ok ? last.followers - base.followers : null, changePct: ok ? r2(((last.followers - base.followers) / base.followers) * 100) : null };
}
function prepared(raw: RawCreator): RawPost[] {
  const ps = dedupePosts(raw.posts);
  return raw.connected ? ps : ps.map((p) => ({ ...p, m: publicOnly(p.m) }));
}
const within = (posts: RawPost[], a: string, b: string) => posts.filter((p) => p.day && p.day >= a && p.day <= b);
const prevMonthOf = (ym: string) => addDays(ym + "-01", -1).slice(0, 7);

export type MonthView = { month: string; reach: number | null; nonFollowerPct: number | null; views: number | null; engaged: number | null; linkTaps: number | null };
function monthView(raw: RawCreator, month: string): MonthView | null {
  const m = raw.connected ? raw.months.find((x) => x.month === month) : undefined;
  if (!m) return null;
  const all = m.reach_followers != null && m.reach_non_followers != null ? m.reach_followers + m.reach_non_followers : 0;
  return { month, reach: m.reach ?? null, nonFollowerPct: all ? r1((m.reach_non_followers! / all) * 100) : null, views: m.views ?? null, engaged: m.accounts_engaged ?? null, linkTaps: m.profile_links_taps ?? null };
}
/** 데이터 기준일: 팔로워·게시물 지표 중 가장 최근에 받은 날 */
function basisDay(raw: RawCreator, last: string | null): string | null {
  const days = raw.posts.flatMap((p) => (p.m.captured_at ? [p.m.captured_at.slice(0, 10)] : []));
  return [...days, ...(last ? [last] : [])].sort().at(-1) ?? null;
}

export type PostView = { id: string; pr: boolean; brand: string | null; title: string; permalink: string | null; thumb: string | null; day: string; elapsed: number | null;
  views: number | null; reach: number | null; likes: number | null; comments: number | null; saveRate: number | null; shareRate: number | null; engRate: number | null; watch: number | null; skipRate: number | null };
const postView = (p: RawPost): PostView => {
  const s = postStats([p]);
  return { id: p.id, pr: isPr(p), brand: p.brand, title: p.title, permalink: p.permalink, thumb: p.thumb, day: p.day!, elapsed: p.m.captured_at ? Math.max(0, elapsedDays(p.day!, p.m.captured_at)) : null,
    views: p.m.views ?? null, reach: p.m.reach ?? null, likes: p.m.likes ?? null, comments: p.m.comments ?? null, saveRate: s.saveRate, shareRate: s.shareRate, engRate: s.engRate, watch: p.m.avg_watch_time ?? null, skipRate: p.m.skip_rate ?? null };
};
export type DayView = { date: string; followers: number | null; change: number | null; follows: number | null; unfollows: number | null; posts: { title: string; pr: boolean }[] };

// 자동 요약: 문장은 화면에서 언어에 맞게 만듦
export type SummaryItem = { k: "nodata" }
  | { k: "followers"; change: number; pct: number; prev: number | null }
  | { k: "reach"; median: number; prev: number | null; posts: number }
  | { k: "best"; title: string; saveRate: number; avg: number }
  | { k: "prown"; pr: number; own: number };
function summarize(now: PeriodStats, prev: PeriodStats, pr: PostStats, own: PostStats, posts: PostView[]): SummaryItem[] {
  const out: SummaryItem[] = [];
  if (now.change != null && now.changePct != null) out.push({ k: "followers", change: now.change, pct: now.changePct, prev: prev.change });
  if (now.reachMedian != null) out.push({ k: "reach", median: now.reachMedian, prev: prev.reachMedian, posts: now.posts });
  const best = posts.filter((p) => p.saveRate != null).sort((a, b) => b.saveRate! - a.saveRate!);
  if (best.length > 1) out.push({ k: "best", title: best[0].title, saveRate: best[0].saveRate!, avg: now.saveRate! });
  if (pr.reachMedian != null && own.reachMedian != null) out.push({ k: "prown", pr: pr.reachMedian, own: own.reachMedian });
  return out.length ? out : [{ k: "nodata" }];
}

type Head = Pick<RawCreator, "id" | "code" | "name" | "handle" | "dormant" | "contractState" | "contractEndedOn" | "connected">;
const head = (r: RawCreator): Head => ({ id: r.id, code: r.code, name: r.name, handle: r.handle, dormant: r.dormant, contractState: r.contractState, contractEndedOn: r.contractEndedOn, connected: r.connected });
export type CreatorInsight = Head & {
  period: Period; basis: string | null; now: PeriodStats; prev: PeriodStats; days: DayView[];
  month: MonthView | null; monthPrev: MonthView | null; monthKey: string;
  posts: PostView[]; pr: PostStats; own: PostStats; brands: ({ brand: string } & PostStats)[];
  audience: RawAudience | null; engaged: RawEngaged | null; summary: SummaryItem[]; stories: StoryView[];
};
export function buildCreator(raw: RawCreator, key: PeriodKey, today: string): CreatorInsight {
  const period = periodRange(key, today), posts = prepared(raw);
  const cur = within(posts, period.start, period.end), old = within(posts, period.prevStart, period.prevEnd);
  const now = { ...postStats(cur), ...followerChange(raw, period.start, period.end) };
  const prev = { ...postStats(old), ...followerChange(raw, period.prevStart, period.prevEnd) };
  const fol = new Map(followerPoints(raw.followers).map((p) => [p.date, p.followers]));
  const daily = new Map(raw.daily.map((d) => [d.date, d]));
  const days = Array.from({ length: period.days }, (_, i): DayView => {
    const date = addDays(period.start, i), a = fol.get(date), b = fol.get(addDays(date, -1)), d = raw.connected ? daily.get(date) : undefined;
    return { date, followers: a ?? null, change: a != null && b != null ? a - b : null, follows: d?.follows ?? null, unfollows: d?.unfollows ?? null,
      posts: cur.filter((p) => p.day === date).map((p) => ({ title: p.title, pr: isPr(p) })) };
  });
  const prs = cur.filter(isPr), pr = postStats(prs), own = postStats(cur.filter((p) => !isPr(p)));
  const names = [...new Set(prs.map((p) => p.brand ?? "—"))];
  const views = cur.map(postView);
  const monthKey = prevMonthOf(today.slice(0, 7));
  return {
    ...head(raw), period, basis: basisDay(raw, now.followersAt), now, prev, days,
    month: monthView(raw, monthKey), monthPrev: monthView(raw, prevMonthOf(monthKey)), monthKey,
    posts: views, pr, own,
    brands: names.map((brand) => ({ brand, ...postStats(prs.filter((p) => (p.brand ?? "—") === brand)) })).sort((a, b) => b.posts - a.posts || a.brand.localeCompare(b.brand)),
    audience: raw.connected ? raw.audience : null, engaged: raw.connected ? raw.engaged : null, summary: summarize(now, prev, pr, own, views),
    stories: raw.connected ? raw.stories ?? [] : [],
  };
}

export type CompareRow = Head & PeriodStats & { nonFollowerPct: number | null; female: number | null; basis: string | null };
export function compareRow(raw: RawCreator, key: PeriodKey, today: string): CompareRow {
  const p = periodRange(key, today), f = followerChange(raw, p.start, p.end);
  return { ...head(raw), ...postStats(within(prepared(raw), p.start, p.end)), ...f,
    nonFollowerPct: monthView(raw, prevMonthOf(today.slice(0, 7)))?.nonFollowerPct ?? null, female: raw.connected ? raw.audience?.female ?? null : null, basis: basisDay(raw, f.followersAt) };
}
