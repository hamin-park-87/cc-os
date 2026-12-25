// 인사이트 공용 규칙 — 날짜 계산, D+7/D+30 판정, 팔로워 추이, 지표 합치기.
// 서버 수집·API·화면·테스트가 같이 쓰므로 다른 파일을 import 하지 않음.

const DAY = 86400000;

/** 인스타 시각(UTC) → 일본 날짜 'YYYY-MM-DD'. 앞 10글자를 자르면 일본 00:00~08:59 투고가 전날이 됨 */
export function jstDay(ts?: string | null): string | null {
  const t = Date.parse(ts ?? "");
  return Number.isNaN(t) ? null : new Date(t + 9 * 3600000).toISOString().slice(0, 10);
}
/** 인스타 시각 → DB에 넣을 표준 시각(ISO). 못 읽으면 null */
export function isoTime(ts?: string | null): string | null {
  const t = Date.parse(ts ?? "");
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
export const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
export const diffDays = (from: string, to: string) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / DAY);
/** 그 달의 마지막 날 */
export const monthEnd = (month: string) => addDays(addDays(month + "-01", 32).slice(0, 7) + "-01", -1);
/** 월간 값이 1일부터 며칠까지 덮는지. 인스타는 한 번에 30일까지만 주므로 31일인 달은 30. until: 달 중간까지만 받았을 때 그 마지막 날 */
export const coveredDays = (month: string, until?: string | null) => Math.min(30, +(until ?? monthEnd(month)).slice(8, 10));

// ── 과거분 채우기 (요청서 ⑨) ──
/** 과거 데이터를 모으기 시작하는 날. 계약일이 더 빠르면 계약일부터 */
export const ARCHIVE_SINCE = "2026-06-01";
/** 이 표시가 있는 지표·월간 성과는 평가 계산에서 뺌 */
export const ARCHIVE_SOURCE = "archive";
const KEEP_DAYS = 729; // 인스타는 최근 2년까지만 줌
export type ArchiveScope = { since: string; until: string | null; lastDay: string };
type ContractDates = { contract_date?: unknown; contract_state?: unknown; contract_ended_on?: unknown; contract_end?: unknown };
/** 그 CC의 과거분 범위. until: 계약 종료일(계약 중이면 null). lastDay: 지금 받을 수 있는 마지막 날 — 인스타 숫자가 최대 48시간 늦으므로 3일 전까지.
 *  계약이 끝났는데 종료일을 모르면 어디까지 받아도 되는지 알 수 없으므로 null */
export function archiveScope(c: ContractDates, today: string): ArchiveScope | null {
  const day = (v: unknown) => (v ? String(v).slice(0, 10) : null);
  const contract = day(c.contract_date), oldest = addDays(today, -KEEP_DAYS);
  let since = contract && contract < ARCHIVE_SINCE ? contract : ARCHIVE_SINCE;
  if (since < oldest) since = oldest;
  const settled = addDays(today, -3);
  if (c.contract_state !== "ended") return { since, until: null, lastDay: settled };
  const until = day(c.contract_ended_on) ?? day(c.contract_end);
  return until ? { since, until, lastDay: until < settled ? until : settled } : null;
}
/** 숫자가 확정된 뒤(그날이 끝나고 48시간 후)에 받은 값인지 */
export const isSettled = (date: string, capturedAt: unknown) => Date.parse(String(capturedAt)) >= Date.parse(`${addDays(date, 3)}T00:00:00+09:00`);

const DAY_KEYS = ["follows", "unfollows", "reach", "views", "accounts_engaged", "total_interactions"] as const;
const ZERO_RUN = 7;
/** 모든 값이 0인 날이 7일 이상 이어진 구간 [첫날, 끝날]. 실제 0인지 인스타가 값을 안 준 것인지 알 수 없음 → 「확인 필요」, 합계·추정에서 뺌 */
export function zeroRuns(rows: Record<string, unknown>[]): [string, string][] {
  const zero = (r: Record<string, unknown>) => { const v = DAY_KEYS.map((k) => r[k]).filter((x) => x != null); return v.length > 0 && v.every((x) => Number(x) === 0); };
  const days = rows.filter(zero).map((r) => String(r.date).slice(0, 10)).sort();
  return splitSegments(days.map((date) => ({ date })), 1).filter((s) => s.length >= ZERO_RUN).map((s) => [s[0].date, s[s.length - 1].date]);
}
export const inRuns = (runs: [string, string][], date: string) => runs.some(([a, b]) => date >= a && date <= b);

/** 게시물의 투고일(일본 날짜): 실제 시각(posted_at)이 있으면 그것으로, 없으면 저장된 투고일(published_at) */
export function postedDay(c: { posted_at?: string | null; published_at?: string | null }): string | null {
  return jstDay(c.posted_at) ?? (c.published_at ? String(c.published_at).slice(0, 10) : null);
}

// ── D+7 / D+30 ──
// 경과일 = 수집 기준일(captured_at의 UTC 날짜. 04시 수집이면 「어제까지」) − 투고일(일본 날짜)
export function elapsedDays(posted: string, capturedAt: string): number {
  return diffDays(posted, String(capturedAt).slice(0, 10));
}
export type Milestone = "d7" | "d30";
const WINDOW: Record<Milestone, [number, number]> = { d7: [7, 10], d30: [30, 33] };
/** 지금 재면 무엇으로 저장할지: 제때면 d7/d30, 기간을 놓쳤으면 late, 아직 이르면 null */
export function milestoneWindow(elapsed: number): Milestone | "late" | null {
  for (const m of ["d7", "d30"] as const) if (elapsed >= WINDOW[m][0] && elapsed <= WINDOW[m][1]) return m;
  return elapsed < WINDOW.d7[0] ? null : "late";
}
/** 저장된 D+7/D+30 행이 정말 그 기간에 잰 것인지 (투고일을 모르면 아님) */
export function isOnTime(m: string | null | undefined, posted: string | null, capturedAt: string): boolean {
  return !!posted && !!m && milestoneWindow(elapsedDays(posted, capturedAt)) === m;
}

// ── 팔로워 추이 ──
export type FollowerPoint = { date: string; followers: number };
/** 팔로워가 비어 있는 행(월간 성과만 저장된 매월 1일 행 등)은 뺌. 0명으로 바꾸지 않음 */
export function followerPoints(rows: { date: unknown; followers?: unknown }[]): FollowerPoint[] {
  return rows.filter((r) => r.followers != null && Number(r.followers) > 0)
    .map((r) => ({ date: String(r.date).slice(0, 10), followers: Number(r.followers) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
/** 그 날짜의 팔로워. 없으면 back일 이전까지만 거슬러 찾음. 그래도 없으면 undefined(기록 부족) */
export function pointAt(pts: FollowerPoint[], date: string, back = 2): FollowerPoint | undefined {
  const from = addDays(date, -back);
  return [...pts].reverse().find((p) => p.date <= date && p.date >= from);
}
/** 선을 끊는 기준: 기록이 이 일수보다 오래 비면 이어 그리지 않음 (하루 이틀 수집 실패는 이어 그림) */
export const GAP_DAYS = 3;
export function splitSegments<P extends { date: string }>(pts: P[], gap = GAP_DAYS): P[][] {
  const out: P[][] = [];
  for (const p of pts) {
    const cur = out[out.length - 1];
    if (cur && diffDays(cur[cur.length - 1].date, p.date) <= gap) cur.push(p); else out.push([p]);
  }
  return out;
}

// ── 게시물 지표: 항목마다 「값이 있는 가장 최근 값」. 없으면 0이 아니라 빈 값 ──
export const METRIC_KEYS = ["views", "reach", "likes", "comments", "saved", "shares", "avg_watch_time", "skip_rate"] as const;
export type MetricKey = typeof METRIC_KEYS[number];
export type LatestMetric = Partial<Record<MetricKey, number | null>> & { captured_at?: string | null };
export function mergeLatest(rows: Record<string, unknown>[]): Map<string, LatestMetric> {
  const out = new Map<string, LatestMetric>();
  for (const r of [...rows].sort((a, b) => (String(a.captured_at) < String(b.captured_at) ? -1 : 1))) {
    const id = String(r.content_id);
    const cur = out.get(id) ?? {};
    for (const k of METRIC_KEYS) if (r[k] != null) cur[k] = Number(r[k]);
    cur.captured_at = String(r.captured_at);
    out.set(id, cur);
  }
  return out;
}

/** 캡션에 PR 표시(#PR · #ad · #광고)가 있는지. 대소문자·전각(＃ＰＲ)·띄어쓰기(# PR)를 같게 봄. 영문자가 이어지는 태그(#prada, #adidas)는 아님 */
export const isPrCaption = (caption: unknown) => /#[ \t]*(?:(?:pr|ad)(?!\p{Script=Latin})|광고)/iu.test(String(caption ?? "").normalize("NFKC"));

/** 합쳐져서 숨겨야 하는 일반 투고 (own 행이 canceled가 되는 경우는 PR 카드와 합쳤을 때뿐) */
export const isMergedOwn = (c: { kind?: string | null; status?: string | null }) => c.kind === "own" && c.status === "canceled";

/** 오류 문구·기록에 토큰이 섞이지 않게 지움 */
export function scrubTokens(s: string): string {
  return s.replace(/((?:access|fb_exchange)_token|client_secret)=[^&\s"']+/gi, "$1=***").replace(/\b(?:IG|EAA)[A-Za-z0-9_-]{20,}/g, "***");
}
