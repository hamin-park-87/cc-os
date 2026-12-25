// 과거 팔로워 역산 (요청서 ⑨-2). 순수 계산만 — 결과는 어디에도 저장하지 않고 볼 때마다 계산함.
// 확실한 기록에서 하루씩 거꾸로: 전날 팔로워 = 그날 팔로워 − (그날 팔로우 − 그날 언팔로우)
// ⚠ 추정은 항상 실제 기록과 다른 칸(est)으로 다룸. 실제 기록이 있는 날은 추정하지 않음.
import { addDays, diffDays, followerPoints, inRuns, pointAt, zeroRuns, type FollowerPoint } from "@/lib/ig/rules";

export type DailyRow = { date: string; follows: number | null; unfollows: number | null; captured_at?: string | null } & Partial<Record<"reach" | "views" | "accounts_engaged" | "total_interactions", number | null>>;
/** 그날의 순증가. 한쪽이라도 없거나 확인 필요 구간이면 계산하지 않음(없는 값을 0으로 보지 않음) */
function netByDay(daily: DailyRow[]): Map<string, number> {
  const runs = zeroRuns(daily), out = new Map<string, number>();
  for (const d of daily) if (d.follows != null && d.unfollows != null && !inRuns(runs, d.date)) out.set(d.date, d.follows - d.unfollows);
  return out;
}

/** 실제 기록이 없는 날의 추정 팔로워 (날짜순). 일별 지표가 빠진 날을 만나면 멈추고, 더 앞에 실제 기록이 있으면 거기서 다시 시작 */
export function estimateFollowers(rows: { date: unknown; followers?: unknown }[], daily: DailyRow[], since: string): FollowerPoint[] {
  const pts = followerPoints(rows);
  if (!pts.length) return [];
  const real = new Map(pts.map((p) => [p.date, p.followers])), net = netByDay(daily), out: FollowerPoint[] = [];
  let cur: number | null = null;
  for (let d = pts[pts.length - 1].date; d >= since; d = addDays(d, -1)) {
    const r = real.get(d), n = net.get(addDays(d, 1));
    if (r != null) { cur = r; continue; }
    cur = cur != null && n != null ? cur - n : null;
    if (cur != null && cur > 0) out.push({ date: d, followers: cur });
  }
  return out.reverse();
}
/** 월초·월말·기간의 시작과 끝에 쓸 팔로워를 고르는 순서 (요청서 ⑩-A-7): ① 그 날짜의 실제 기록 ② 그 날짜의 추정 ③ 2일 이내의 실제 기록.
 *  ③을 ②보다 먼저 쓰면 하루에 수백 명씩 늘 때 다른 날의 기록이 월말 값이 됨 */
export function followersOn(pts: FollowerPoint[], est: Map<string, number>, date: string): { real?: FollowerPoint; est: number | null } {
  const real = pointAt(pts, date, 0), guess = real ? null : est.get(date) ?? null;
  return { real: real ?? (guess == null ? pointAt(pts, date) : undefined), est: guess };
}

/** % (요청서 ⑩-A-8). 평균 오차나 첫 기록까지 오차가 이보다 크면 추정을 보여 주지 않음. 하루 최대 오차로는 판정하지 않음:
 *  팔로워를 잰 시각과 인스타의 하루 기준이 달라서 하루 크게 어긋났다가 다음 날 반대로 상쇄되기도 함 */
export const MAX_ERROR = 2;
const MIN_DAYS = 5;
export type HideReason = "few" | "error" | "swapped";
/** 실제 기록이 있는 구간에서 같은 방식으로 계산해 본 결과. compared: 비교한 날 수, missing: 일별 지표가 없어 이어지지 않은 날 수, 오차는 %.
 *  firstErr·firstDiff: 가장 최근 기록에서 첫 실제 기록까지 거꾸로 계산했을 때의 차이. 중간에 끊긴 곳이 있으면 이어진 구간마다 보고 그중 가장 큰 것. maxErr·diff: 하루 최대 오차 (참고용) */
export type Accuracy = { from: string | null; to: string | null; compared: number; missing: number; avgErr: number | null; firstErr: number | null; firstDiff: number | null; maxErr: number | null; diff: number | null; swapped: boolean; hide: HideReason | null };
export function accuracy(rows: { date: unknown; followers?: unknown }[], daily: DailyRow[]): Accuracy {
  const pts = followerPoints(rows), net = netByDay(daily);
  const none: Accuracy = { from: pts[0]?.date ?? null, to: pts.at(-1)?.date ?? null, compared: 0, missing: 0, avgErr: null, firstErr: null, firstDiff: null, maxErr: null, diff: null, swapped: false, hide: "few" };
  if (pts.length < 2) return none;
  const real = new Map(pts.map((p) => [p.date, p.followers]));
  type Gap = { err: number; diff: number };
  const worse = (a: Gap, b: Gap) => (b.err >= a.err ? b : a);
  const walk = (dir: 1 | -1) => {
    let cur: number | null = null, missing = 0, compared = 0, sum = 0;
    let max: Gap = { err: 0, diff: 0 }, first = max, last = max; // last: 지금 이어진 구간에서 가장 과거의 기록과 비교한 차이
    for (let i = 0, n = diffDays(none.from!, none.to!); i <= n; i++) {
      const d = addDays(none.to!, -i), r = real.get(d);
      if (i) { const x = net.get(addDays(d, 1)); if (x == null) { missing++; cur = null; first = worse(first, last); last = { err: 0, diff: 0 }; } else if (cur != null) cur -= dir * x; }
      if (r == null) continue;
      if (cur == null) { cur = r; continue; }
      last = { err: (Math.abs(cur - r) / r) * 100, diff: cur - r };
      compared++; sum += last.err; max = worse(max, last);
    }
    return { compared, missing, avg: compared ? sum / compared : 0, max, first: worse(first, last) };
  };
  const a = walk(1), b = walk(-1), r2 = (x: number) => Math.round(x * 100) / 100;
  if (!a.compared) return { ...none, missing: a.missing };
  const swapped = a.compared >= MIN_DAYS && a.avg > 0 && b.avg < a.avg / 2; // 부호를 뒤집었을 때 훨씬 잘 맞으면 팔로우·언팔로우가 바뀐 것
  return { ...none, compared: a.compared, missing: a.missing, avgErr: r2(a.avg), firstErr: r2(a.first.err), firstDiff: a.first.diff, maxErr: r2(a.max.err), diff: a.max.diff, swapped,
    hide: a.compared < MIN_DAYS ? "few" : swapped ? "swapped" : a.avg > MAX_ERROR || a.first.err > MAX_ERROR ? "error" : null };
}
