// Instagram API with Instagram Login — 인사이트 조회 (Meta 공식 지표 기준)
// - 지원 안 되는 지표는 오류로 멈추지 않고 null (빈 응답 = 0 아님)
// - 폐지 지표(impressions·plays 등)는 쓰지 않음. 스토리는 수집하지 않음.
import { igGet, IgApiError } from "@/lib/ingest/meta";
import type { ReelRaw } from "@/lib/ingest/provider";
import { jstDay } from "./rules";

export type MediaItem = ReelRaw & { mediaType: string; productType: string; timestamp: string };

// 게시물 목록 (최신순). since(YYYY-MM-DD) 이전 게시물이 나오면 멈춤. 스토리 제외.
export async function listMedia(token: string, opts: { since: string; max?: number }): Promise<MediaItem[]> {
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
    if (!res.ok || j.error) break;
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
const isMetricError = (e: unknown) => e instanceof IgApiError && (e.code === 100 || /metric/i.test(e.message));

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
export function monthRange(month: string) {
  const [y, mo] = month.split("-").map(Number);
  const start = Date.UTC(y, mo - 1, 1) - 9 * 3600000;          // JST 1일 0시
  const next = Date.UTC(y, mo, 1) - 9 * 3600000;
  const until = Math.min(next, start + 30 * 86400000);
  return { since: String(Math.floor(start / 1000)), until: String(Math.floor(until / 1000)) };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function breakdownMap(row: any): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of (row?.total_value?.breakdowns?.[0]?.results ?? [])) if (typeof r.value === "number") out[String((r.dimension_values ?? [])[0] ?? "").toUpperCase()] = r.value;
  return out;
}
export async function fetchAccountMonth(token: string, igUserId: string, month: string): Promise<AccountMonth> {
  const { since, until } = monthRange(month);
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
