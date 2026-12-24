// Instagram API with Instagram Login — 인사이트 조회 (Meta 공식 지표 기준)
// - 지원 안 되는 지표는 오류로 멈추지 않고 null (빈 응답 = 0 아님)
// - 폐지 지표(impressions·plays 등)는 쓰지 않음. 스토리는 stories.ts.
import { igGet, IgApiError } from "@/lib/ingest/meta";
import type { ReelRaw } from "@/lib/ingest/provider";
import { classifyError } from "./health";
import { jstDay, scrubTokens } from "./rules";

export type MediaItem = ReelRaw & { mediaType: string; productType: string; timestamp: string };

// strict: 중간에 실패하면 받은 데까지만 돌려주지 않고 오류로 알림 (과거분을 「다 받음」으로 잘못 기록하지 않게)
// 게시물 목록 (최신순). since(YYYY-MM-DD) 이전 게시물이 나오면 멈춤. 스토리 제외.
export async function listMedia(token: string, opts: { since: string; max?: number; strict?: boolean }): Promise<MediaItem[]> {
  const max = opts.max ?? 1000;
  const out: MediaItem[] = [];
  const fields = "id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let j: any = await igGet("me/media", { fields, limit: "50", access_token: token });
  for (let page = 0; page < 60; page++) {
    let reachedOld = false;
    for (const m of (j.data ?? [])) {
      const ts = String(m.timestamp ?? "");
      if (ts && (jstDay(ts) ?? "") < opts.since) { reachedOld = true; break; }
      if (m.media_product_type === "STORY") continue;
      out.push({
        igMediaId: String(m.id), permalink: m.permalink ?? "", caption: m.caption ?? "",
        thumbnailUrl: m.thumbnail_url || (m.media_type === "VIDEO" ? "" : m.media_url || ""),
        publishedAt: jstDay(ts) ?? "", timestamp: ts,
        mediaType: m.media_type ?? "", productType: m.media_product_type ?? "",
      });
      if (out.length >= max) return out;
    }
    const next = j.paging?.next as string | undefined;
    if (reachedOld || !next) break;
    const res = await fetch(next);
    j = await res.json().catch(() => ({}));
    if (!res.ok || j.error) {
      if (opts.strict) throw new IgApiError(j.error?.message || "게시물 목록을 끝까지 받지 못함", { code: j.error?.code, type: j.error?.type });
      break;
    }
  }
  return out;
}

// ── 게시물 지표 ────────────────────────────────
export type MediaMetrics = {
  views: number | null; reach: number | null; likes: number | null; comments: number | null;
  saved: number | null; shares: number | null; reposts: number | null; follows: number | null;
  profile_visits: number | null; avg_watch_time: number | null; skip_rate: number | null;
};
const CORE = ["views", "reach", "likes", "comments", "saved", "shares"];
const REELS_EXTRA = ["reposts", "ig_reels_avg_watch_time", "reels_skip_rate"];
const FEED_EXTRA = ["reposts", "follows", "profile_visits"];
// 이번 실행 중 "이 종류 게시물에서는 지원 안 됨"으로 확인된 지표 (불필요한 재요청 방지)
const unsupported = new Map<string, Set<string>>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readValues(j: any): Record<string, number> {
  const v: Record<string, number> = {};
  for (const row of (j?.data ?? [])) {
    const val = row.values?.[0]?.value ?? row.total_value?.value;
    if (typeof val === "number") v[row.name] = val;
  }
  return v;
}
export const isMetricError = (e: unknown) => e instanceof IgApiError && (e.code === 100 || /metric/i.test(e.message));

export async function fetchMediaMetrics(token: string, m: { igMediaId: string; productType?: string; mediaType?: string }): Promise<MediaMetrics> {
  const isReel = m.productType === "REELS";
  const kind = isReel ? "REELS" : `FEED:${m.mediaType ?? ""}`; // 사진·캐러셀은 지원 지표가 다를 수 있어 따로 기억
  const skip = unsupported.get(kind) ?? new Set<string>();
  unsupported.set(kind, skip);
  const extra = (isReel ? REELS_EXTRA : FEED_EXTRA).filter((x) => !skip.has(x));
  const call = (metrics: string[]) => igGet(`${m.igMediaId}/insights`, { metric: metrics.join(","), access_token: token }).then(readValues);
  let v: Record<string, number>;
  try {
    v = await call([...CORE, ...extra]);
  } catch (e) {
    if (!isMetricError(e)) throw e;            // 토큰 무효 등은 위로 전달
    v = await call(CORE);                       // 기본 지표만 다시
    for (const x of extra) {                    // 추가 지표는 하나씩 확인 → 안 되면 기억해 두고 null
      try { Object.assign(v, await call([x])); }
      catch (e2) { if (isMetricError(e2)) skip.add(x); else throw e2; }
    }
  }
  const n = (k: string) => (typeof v[k] === "number" ? v[k] : null);
  const watchMs = n("ig_reels_avg_watch_time");
  return {
    views: n("views"), reach: n("reach"), likes: n("likes"), comments: n("comments"), saved: n("saved"), shares: n("shares"),
    reposts: n("reposts"), follows: isReel ? null : n("follows"), profile_visits: isReel ? null : n("profile_visits"),
    avg_watch_time: watchMs == null ? null : Math.round(watchMs / 10) / 100, // 밀리초 → 초(소수 2자리)
    skip_rate: isReel ? n("reels_skip_rate") : null,
  };
}

// ── 계정 지표 (한 달) ───────────────────────────
// month: 'YYYY-MM' (일본 시간 기준 그 달). 조회 기간은 최대 30일까지라 31일인 달은 1~30일.
export type AccountMonth = {
  reach: number | null; reach_followers: number | null; reach_non_followers: number | null; views: number | null;
  accounts_engaged: number | null; total_interactions: number | null; follows: number | null; unfollows: number | null;
  profile_links_taps: number | null; raw: Record<string, unknown>; errors: string[];
};
/** lastDay: 그 달 중간까지만 받을 때(계약 종료일). 그날 끝(24시)까지 */
export function monthRange(month: string, lastDay?: string) {
  const [y, mo] = month.split("-").map(Number);
  const start = Date.UTC(y, mo - 1, 1) - 9 * 3600000;          // JST 1일 0시
  let next = Date.UTC(y, mo, 1) - 9 * 3600000;
  if (lastDay) next = Math.min(next, Date.parse(`${lastDay}T00:00:00+09:00`) + 86400000);
  const until = Math.min(next, start + 30 * 86400000);
  return { since: String(Math.floor(start / 1000)), until: String(Math.floor(until / 1000)) };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function breakdownMap(row: any): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of (row?.total_value?.breakdowns?.[0]?.results ?? [])) if (typeof r.value === "number") out[String((r.dimension_values ?? [])[0] ?? "").toUpperCase()] = r.value;
  return out;
}
export async function fetchAccountMonth(token: string, igUserId: string, month: string, lastDay?: string): Promise<AccountMonth> {
  const { since, until } = monthRange(month, lastDay);
  const who = igUserId || "me";
  const raw: Record<string, unknown> = {}; const errors: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const one = async (metric: string, extra: Record<string, string> = {}): Promise<any> => {
    try {
      const j = await igGet(`${who}/insights`, { metric, period: "day", metric_type: "total_value", since, until, access_token: token, ...extra });
      const row = (j.data ?? [])[0] ?? null; raw[metric] = row; return row;
    } catch (e) {
      if (!isMetricError(e)) throw e;
      errors.push(`${metric}: ${(e as Error).message}`); return null;
    }
  };
  const tv = (row: { total_value?: { value?: number } } | null) => (typeof row?.total_value?.value === "number" ? row.total_value.value : null);
  const reachRow = await one("reach", { breakdown: "follow_type" });
  const reachBd = breakdownMap(reachRow);
  const fuRow = await one("follows_and_unfollows", { breakdown: "follow_type" });
  const fuBd = breakdownMap(fuRow);
  const views = tv(await one("views"));
  const engaged = tv(await one("accounts_engaged"));
  const interactions = tv(await one("total_interactions"));
  const taps = tv(await one("profile_links_taps"));
  return {
    reach: tv(reachRow), reach_followers: reachBd.FOLLOWER ?? null, reach_non_followers: reachBd.NON_FOLLOWER ?? null,
    views, accounts_engaged: engaged, total_interactions: interactions,
    // follows_and_unfollows의 follow_type 분해: FOLLOWER=팔로우, NON_FOLLOWER=언팔로우 (원본은 account_raw에 보관)
    follows: fuBd.FOLLOWER ?? null, unfollows: fuBd.NON_FOLLOWER ?? null,
    profile_links_taps: taps, raw, errors,
  };
}

// ── 계정 일별 지표 (일본 날짜 하루) ──
export type AccountDay = { follows: number | null; unfollows: number | null; reach: number | null; views: number | null; accounts_engaged: number | null; total_interactions: number | null };
const DAY_METRICS = ["reach", "views", "accounts_engaged", "total_interactions"] as const;
export async function fetchAccountDay(token: string, igUserId: string, day: string): Promise<{ v: AccountDay; errors: string[] }> {
  const since = Date.parse(`${day}T00:00:00+09:00`) / 1000, until = since + 86399; // 두 시각 모두 포함되므로 23:59:59까지
  const errors: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (metric: string, extra: Record<string, string> = {}): Promise<any[] | null> => {
    try { return (await igGet(`${igUserId || "me"}/insights`, { metric, period: "day", metric_type: "total_value", since: String(since), until: String(until), access_token: token, ...extra })).data ?? []; }
    catch (e) { if (!isMetricError(e)) throw e; errors.push(`${metric}: ${scrubTokens((e as Error).message)}`); return null; }
  };
  let rows = await call(DAY_METRICS.join(","));
  if (!rows) { // 한꺼번에 안 되면 하나씩 (안 되는 지표 때문에 나머지까지 못 받지 않게)
    rows = [];
    for (const m of DAY_METRICS) rows.push(...((await call(m)) ?? []));
  }
  const tv = (name: string) => { const x = rows.find((r) => r.name === name)?.total_value?.value; return typeof x === "number" ? x : null; };
  const fu = breakdownMap((await call("follows_and_unfollows", { breakdown: "follow_type" }))?.[0]);
  return { v: { follows: fu.FOLLOWER ?? null, unfollows: fu.NON_FOLLOWER ?? null, reach: tv("reach"), views: tv("views"), accounts_engaged: tv("accounts_engaged"), total_interactions: tv("total_interactions") }, errors };
}

// ── 반응한 사람 구성 (age,gender) ──
// 공식 문서의 기간 설명이 서로 다름(v20부터 last_*·prev_month 는 지원 종료) → 실제로 되는 기간을 차례로 확인해 쓰고 그 이름을 함께 저장.
// 실패해도 다른 수집을 멈추지 않음(사유만 돌려줌). 토큰 무효·호출 한도만 위로 전달.
const ENGAGED_TIMEFRAMES = ["this_month", "this_week"]; // 문서상 최근 30일 / 최근 7일
export async function fetchEngaged(token: string, igUserId: string): Promise<{ data: unknown[] | null; timeframe: string | null; errors: string[] }> {
  const errors: string[] = [];
  for (const timeframe of ENGAGED_TIMEFRAMES) {
    try {
      const j = await igGet(`${igUserId || "me"}/insights`, { metric: "engaged_audience_demographics", period: "lifetime", metric_type: "total_value", breakdown: "age,gender", timeframe, access_token: token });
      if (j.data?.[0]?.total_value?.breakdowns?.[0]?.results?.length) return { data: j.data, timeframe, errors: [] };
      errors.push(`${timeframe}: 데이터 없음 (반응 100건 미만일 수 있음)`);
    } catch (e) {
      const k = classifyError(e);
      if (k === "token_invalid" || k === "rate_limit") throw e;
      errors.push(`${timeframe}: ${scrubTokens((e as Error).message)}`);
    }
  }
  return { data: null, timeframe: null, errors };
}

/** 이번 실행에서 「지원 안 됨」으로 확인된 게시물 지표 (실행 기록용) */
export const unsupportedMetrics = () => Object.fromEntries([...unsupported].filter(([, s]) => s.size).map(([k, s]) => [k, [...s]]));

// ── 팔로워 구성 (age / gender / country / city) ──
// 한 번에 한 가지씩 요청. 실패 원인은 errors로 돌려줌(조용히 삼키지 않음).
export async function fetchDemographics(token: string, igUserId: string) {
  const who = igUserId || "me";
  const errors: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (breakdown: string): Promise<any[] | null> => {
    const base = { metric: "follower_demographics", period: "lifetime", metric_type: "total_value", breakdown, access_token: token };
    try { return (await igGet(`${who}/insights`, base)).data ?? []; }
    catch (e) {
      // 일부 버전은 timeframe 필요 → 한 번 더
      if (e instanceof IgApiError && /timeframe/i.test(e.message)) {
        try { return (await igGet(`${who}/insights`, { ...base, timeframe: "this_month" })).data ?? []; }
        catch (e2) { errors.push(`${breakdown}: ${(e2 as Error).message}`); return null; }
      }
      if (!isMetricError(e) && e instanceof IgApiError && e.code === 190) throw e;
      errors.push(`${breakdown}: ${(e as Error).message}`); return null;
    }
  };
  // 연령·성별은 함께(기존에 정상 수집되던 방식), 나라·도시는 따로
  const [genderAge, country, city] = [await call("age,gender"), await call("country"), await call("city")];
  const empty = (d: unknown[] | null) => !d || !(d as { total_value?: { breakdowns?: { results?: unknown[] }[] } }[])[0]?.total_value?.breakdowns?.[0]?.results?.length;
  if (!errors.length && [genderAge, country, city].every(empty)) errors.push("데이터 없음 (팔로워 100명 미만이거나 Instagram이 아직 집계하지 않음)");
  return { genderAge, country, city, errors };
}
