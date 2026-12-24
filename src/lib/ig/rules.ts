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

/** 합쳐져서 숨겨야 하는 일반 투고 (own 행이 canceled가 되는 경우는 PR 카드와 합쳤을 때뿐) */
export const isMergedOwn = (c: { kind?: string | null; status?: string | null }) => c.kind === "own" && c.status === "canceled";

/** 오류 문구·기록에 토큰이 섞이지 않게 지움 */
export function scrubTokens(s: string): string {
  return s.replace(/((?:access|fb_exchange)_token|client_secret)=[^&\s"']+/gi, "$1=***").replace(/\b(?:IG|EAA)[A-Za-z0-9_-]{20,}/g, "***");
}
