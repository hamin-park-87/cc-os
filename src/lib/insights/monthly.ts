// 「월별 이력」 (요청서 ⑩-B-1). 순수 계산만 — 서버(/api/insights?view=monthly)와 연습 모드가 함께 씀.
// 마감된 달은 저장된 마감 기록 그대로, 마감 전인 달은 마감과 같은 함수(buildClosing)로 볼 때마다 계산. 계산한 값은 저장하지 않음.
import { addDays } from "@/lib/ig/rules";
import { head, lastDayOf, monthFigures, type Head, type MonthFigures, type RawCreator } from "./calc";
import { buildClosing, CLOSING_SINCE, type Closing, type TopPost } from "./closingRow";
import { accuracy } from "./estimate";

/** closed 마감 · open 마감 전 · running 진행 중(이번 달, 어제까지) · ended 계약이 끝난 뒤 */
export type MonthState = "closed" | "open" | "running" | "ended";
/** 값이 없으면 0이 아니라 null. followersEst·changeEst: 추정. followersAt: 실제 기록의 날짜 (추정이면 null) */
export type MonthCell = { month: string; state: MonthState; followersAt: string | null; followersEst?: true; changeEst?: true; top: TopPost[] }
  & Record<"followers" | "change" | "changePct" | "follows" | "unfollows" | "views" | "viewsDays" | "reach" | "reachDays" | "posts" | "saveRate" | "shareRate", number | null>;
/** noLink: 인스타를 연동한 적이 없음 → 등록된 게시물만 셈 */
export type MonthlyRow = Head & { noLink?: true; months: MonthCell[] };
/** day: 진행 중인 달의 값이 어느 날까지인지 (어제) */
export type Monthly = { day: string; months: string[]; rows: MonthlyRow[] };

const EMPTY = { followers: null, followersAt: null, change: null, changePct: null, follows: null, unfollows: null, views: null, viewsDays: null, reach: null, reachDays: null, posts: null, saveRate: null, shareRate: null, top: [] };
const LAG = 2; // 인스타 숫자는 최대 48시간 늦음

/** 진행 중인 달의 합계: 어제 값이 아직 안 왔으면 이틀 전까지 거슬러 감. 더 오래됐으면(연동 끊김 등) 비움 */
function runningFigures(raw: RawCreator, month: string, end: string): MonthFigures {
  const upTo = (ok: (d: RawCreator["daily"][number]) => boolean) => {
    const last = raw.daily.filter((d) => d.date <= end && ok(d)).map((d) => d.date).sort().at(-1);
    return last && last >= addDays(end, -LAG) ? last : end;
  };
  const v = monthFigures(raw, month, upTo((d) => d.views != null)), f = monthFigures(raw, month, upTo((d) => d.follows != null && d.unfollows != null));
  return { ...v, follows: f.follows, unfollows: f.unfollows };
}

/** 팔로워 증감. ① 월초·월말이 모두 실제 기록 → 그 차이 ② 한쪽이라도 추정 → 화면에 보이는 월말 값끼리의 차이 ③ 월말 값이 없음 → 팔로우 − 언팔로우 (추정을 숨긴 CC는 쓰지 않음) ④ 없음 */
function changeOf(c: Closing, now: Pick<MonthCell, "followers" | "followersEst">, prev: MonthCell | null, distrust: boolean): Pick<MonthCell, "change" | "changePct" | "changeEst"> {
  const pct = (n: number, from: number | null) => (from ? Math.round((n / from) * 10000) / 100 : null);
  if (c.followers_change != null) return { change: c.followers_change, changePct: pct(c.followers_change, c.followers_start) };
  const from = prev ? prev.followers : c.followers_start ?? c.followers_start_est, fromEst = prev ? prev.followersEst : c.followers_start == null; // 첫 달은 앞 달이 표에 없음
  if (now.followers != null && from != null && (now.followersEst || fromEst)) return { change: now.followers - from, changePct: pct(now.followers - from, from), changeEst: true };
  if (!distrust && c.follows != null && c.unfollows != null) return { change: c.follows - c.unfollows, changePct: pct(c.follows - c.unfollows, from), changeEst: true };
  return { change: null, changePct: null };
}

function cellOf(c: Closing | null, month: string, state: MonthState, prev: MonthCell | null, distrust: boolean): MonthCell {
  if (!c) return { month, state, ...EMPTY };
  const old = state === "running" && c.followers_end_date != null && c.followers_end_date < month + "-01"; // 달이 막 시작돼 이번 달 기록이 아직 없으면 지난달 기록이 잡힘 → 쓰지 않음
  const est = !old && c.followers_end == null && c.followers_end_est != null;
  const now = { followers: old ? null : c.followers_end ?? c.followers_end_est, followersAt: old ? null : c.followers_end_date, ...(est ? { followersEst: true as const } : {}) };
  return { month, state, ...now, ...changeOf(c, now, prev, distrust), follows: c.follows ?? null, unfollows: c.unfollows ?? null, views: c.views, viewsDays: c.views_days ?? null, reach: c.reach, reachDays: c.reach_days ?? null, posts: c.posts, saveRate: c.save_rate, shareRate: c.share_rate,
    top: (c.top_posts ?? []).map(({ title, permalink, day, pr, reach, views }) => ({ title, permalink, day, pr, reach, views })) };
}

export function monthly(raws: RawCreator[], closings: Closing[], today: string): Monthly {
  const day = addDays(today, -1), now = today.slice(0, 7), months: string[] = [], saved = new Map(closings.map((c) => [`${c.creator_id}|${c.month}`, c]));
  for (let m = CLOSING_SINCE; m <= now; m = addDays(m + "-01", 32).slice(0, 7)) months.push(m);
  return { day, months, rows: raws.map((raw) => {
    const hide = accuracy(raw.followers, raw.daily).hide, distrust = hide === "error" || hide === "swapped", cells: MonthCell[] = [];
    for (const month of months) {
      const prev = cells.at(-1) ?? null;
      if (!lastDayOf(raw, month)) { cells.push({ month, state: "ended", ...EMPTY }); continue; }
      const kept = saved.get(`${raw.id}|${month}`), running = month === now, end = running ? lastDayOf(raw, month, day) : null;
      const live = kept ? null : buildClosing(raw, month, [], false, running ? day : undefined);
      cells.push(cellOf(kept ?? (live && end ? { ...live, ...runningFigures(raw, month, end) } : live), month, kept ? "closed" : running ? "running" : "open", prev, distrust));
    }
    return { ...head(raw), ...(raw.noLink ? { noLink: true as const } : {}), months: cells };
  }) };
}

// ── 표 ──
export type Metric = "change" | "followers" | "views" | "reach" | "posts" | "saveRate";
const ADDABLE: Metric[] = ["change", "views", "posts"];
/** 합계 (더할 수 있는 항목만, 아니면 null). n: 값이 있는 달 수, of: 계약 기간의 달 수 → 모자라면 화면에 「n개월분」 */
export function rowTotal(r: MonthlyRow, metric: Metric): { value: number | null; est: boolean; n: number; of: number } | null {
  if (!ADDABLE.includes(metric)) return null;
  const live = r.months.filter((c) => c.state !== "ended"), has = live.filter((c) => c[metric] != null);
  return { value: has.length ? has.reduce((s, c) => s + c[metric]!, 0) : null, est: metric === "change" && has.some((c) => c.changeEst), n: has.length, of: live.length };
}
/** key: "cc"(CC 번호순) · "sum"(합계) · 달. 값이 없는 CC는 어느 방향이든 항상 아래 */
export function sortRows(rows: MonthlyRow[], order: Map<string, number>, metric: Metric, key: string, asc: boolean): MonthlyRow[] {
  const no = (r: MonthlyRow) => order.get(r.id) ?? Infinity;
  const val = (r: MonthlyRow) => (key === "cc" ? no(r) : key === "sum" ? rowTotal(r, metric)?.value ?? null : r.months.find((c) => c.month === key)?.[metric] ?? null);
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return (x == null ? 1 : 0) - (y == null ? 1 : 0) || no(a) - no(b);
    return (asc ? 1 : -1) * (x - y) || no(a) - no(b);
  });
}
