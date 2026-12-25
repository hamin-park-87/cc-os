import type { SupabaseClient } from "@supabase/supabase-js";
import { CONNECTED, prevMonth } from "@/lib/ig/collect";
import { addDays, isMergedOwn, postedDay } from "@/lib/ig/rules";
import { audienceFromRow } from "@/lib/ig/sync";
import { latestMetrics } from "./latest";
import type { Period, RawAudience, RawCreator, RawEngaged, RawMonth, RawPost, StoryView } from "./calc";

type Row = Record<string, unknown>;
type Res = PromiseLike<{ data: unknown; error: { message: string } | null }>;
/** 1,000줄 제한 없이 끝까지 읽기 */
export async function pages(make: (from: number, to: number) => Res): Promise<{ rows: Row[]; error: string | null }> {
  const rows: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make(from, from + 999);
    if (error) return { rows, error: error.message };
    const d = (data ?? []) as Row[]; rows.push(...d);
    if (d.length < 1000) return { rows, error: null };
  }
}
const MONTH = "metrics_month, reach, reach_followers, reach_non_followers, views, accounts_engaged, profile_links_taps";
const POST = "id, creator_id, kind, status, product, brand_id, permalink, thumbnail_url, published_at";

/** 인사이트 계산에 필요한 원본을 서버에서 모음. creatorId를 주면 그 CC만. withContract: 계약 시작일 포함 (운영진 화면만) */
export async function loadRaw(admin: SupabaseClient, period: Period, creatorId?: string, withContract = false): Promise<RawCreator[]> {
  const from = [addDays(period.prevStart, -5), addDays(prevMonth() + "-01", -31)].sort()[0]; // 월간 성과 행(전월 1일)까지
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pick = (q: any, k = "creator_id") => (creatorId ? q.eq(k, creatorId) : q);
  const snaps = (cols: string) => pages((a, b) => pick(admin.from("creator_account_snapshots").select(cols)).gte("date", from).order("creator_id").order("date").range(a, b));
  const posts = (cols: string) => pages((a, b) => pick(admin.from("contents").select(cols)).eq("status", "uploaded").order("id").range(a, b));
  const [cr, ig, brands, fol, daily, cont] = await Promise.all([
    pages((a, b) => pick(admin.from("creators").select(`id, code, name, handle, status, dormant, contract_state, contract_ended_on${withContract ? ", contract_date" : ""}`), "id").order("id").range(a, b)),
    pages((a, b) => pick(admin.from("ig_accounts").select("creator_id, status")).order("creator_id").range(a, b)),
    pages((a, b) => admin.from("brands").select("id, name").order("id").range(a, b)),
    snaps(`creator_id, date, followers, ${MONTH}`).then((r) => (r.error ? snaps("creator_id, date, followers") : r)), // v3 SQL 전
    pages((a, b) => pick(admin.from("creator_daily_metrics").select("creator_id, date, follows, unfollows, reach, views, accounts_engaged, total_interactions")).gte("date", from).order("creator_id").order("date").range(a, b)), // v4 SQL 전이면 오류 → 빈 값
    posts(`${POST}, posted_at`).then((r) => (r.error ? posts(POST) : r)),
  ]);
  for (const r of [cr, ig, brands, fol, cont]) if (r.error) throw new Error(r.error);
  // 최근 스토리는 CC 1명 상세에서만 (v4 SQL 전이면 빈 목록)
  const st = creatorId ? await admin.from("ig_story_metrics").select("story_id, posted_at, insufficient, views, reach, shares, profile_visits, follows, tap_forward, tap_back, tap_exit, swipe_forward")
    .eq("creator_id", creatorId).order("posted_at", { ascending: false }).limit(30) : null;
  const creators = cr.rows.filter((c) => creatorId || c.status === "active");
  const inRange = cont.rows.filter((c) => { const d = postedDay(c); return !isMergedOwn(c) && (d ? d >= period.prevStart && d <= period.end : c.kind !== "own"); }); // 투고일 없는 PR 카드는 같은 게시물(일반 투고)의 날짜를 빌려 씀 → 없으면 계산에서 빠짐
  const [metrics, auds] = await Promise.all([
    latestMetrics(admin, inRange.map((c) => String(c.id))),
    Promise.all(creators.map(async (c) => {
      const { data } = await admin.from("audience_snapshots").select("*").eq("creator_id", c.id as string).order("date", { ascending: false }).limit(3);
      return [String(c.id), (data ?? []) as Row[]] as const;
    })),
  ]);
  const group = (rows: Row[]) => { const m = new Map<string, Row[]>(); for (const r of rows) { const k = String(r.creator_id); m.set(k, [...(m.get(k) ?? []), r]); } return m; };
  const F = group(fol.rows), D = group(daily.rows), P = group(inRange), A = new Map(auds);
  const status = new Map(ig.rows.map((r) => [String(r.creator_id), String(r.status)])), brand = new Map(brands.rows.map((b) => [b.id, String(b.name)]));
  return creators.map((c): RawCreator => {
    const id = String(c.id), rows = A.get(id) ?? [];
    let audience: RawAudience | null = null, engaged: RawEngaged | null = null;
    for (const r of rows) {
      const v = audienceFromRow(r);
      if (!audience && (v.female != null || v.ages.some((x) => x[1] > 0) || v.countries.length)) audience = { ...v, date: String(r.date).slice(0, 10) };
      if (!engaged && r.engaged_raw) { const e = audienceFromRow({ raw: r.engaged_raw }); engaged = { female: e.female, unknown: e.unknown, ages: e.ages, date: String(r.date).slice(0, 10), timeframe: (r.engaged_timeframe as string) ?? null }; }
    }
    return {
      id, code: (c.code as string) ?? null, name: String(c.name), handle: (c.handle as string) ?? null, dormant: !!c.dormant, contractState: c.contract_state === "ended" ? "ended" : "active", contractEndedOn: (c.contract_ended_on as string) ?? null,
      connected: CONNECTED.includes(status.get(id) ?? ""),
      followers: (F.get(id) ?? []).map((r) => ({ date: String(r.date).slice(0, 10), followers: r.followers as number | null })),
      ...(withContract ? { contractStart: c.contract_date ? String(c.contract_date).slice(0, 10) : null } : {}),
      daily: (D.get(id) ?? []).map((r) => ({ ...r, date: String(r.date).slice(0, 10) }) as RawCreator["daily"][number]),
      months: (F.get(id) ?? []).filter((r) => r.metrics_month).map((r) => ({ ...r, month: String(r.metrics_month) }) as unknown as RawMonth),
      posts: (P.get(id) ?? []).map((r): RawPost => ({ id: String(r.id), kind: String(r.kind), brand: r.brand_id ? brand.get(r.brand_id) ?? null : null, title: String(r.product || "—"), permalink: (r.permalink as string) || null, thumb: (r.thumbnail_url as string) || null, day: postedDay(r), m: metrics.get(String(r.id)) ?? {} })),
      audience, engaged, stories: (st?.data ?? []).map((s) => ({ id: s.story_id, postedAt: s.posted_at, insufficient: s.insufficient, views: s.views, reach: s.reach, shares: s.shares, profile_visits: s.profile_visits, follows: s.follows, tap_forward: s.tap_forward, tap_back: s.tap_back, tap_exit: s.tap_exit, swipe_forward: s.swipe_forward }) as StoryView),
    };
  });
}
