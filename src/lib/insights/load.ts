import type { SupabaseClient } from "@supabase/supabase-js";
import { CONNECTED, prevMonth } from "@/lib/ig/collect";
import { addDays, ARCHIVE_SINCE, isMergedOwn, isPrCaption, postedDay } from "@/lib/ig/rules";
import { audienceFromRow } from "@/lib/ig/sync";
import type { Closing } from "./closingRow";
import { latestMetrics } from "./latest";
import { postCode, type Period, type RawAudience, type RawCreator, type RawEngaged, type RawMonth, type RawPost, type StoryView } from "./calc";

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
const MONTH = "metrics_month, reach, reach_followers, reach_non_followers, views, accounts_engaged, profile_links_taps, until:account_raw->>until"; // 원본 응답에서는 「언제까지 받은 값인지」만 꺼냄
const POST = "id, creator_id, kind, status, product, caption, brand_id, permalink, thumbnail_url, published_at, ig_media_id"; // caption은 #PR 판정에, ig_media_id는 연결 여부에만 쓰고 결과에 담지 않음
/** 월간 값·월 마감 기록까지 거슬러 갈 날짜. 달 경계에 걸친 「모두 0인 날」 구간을 알아보도록 7일 더 */
const EDGE = 7;

const CLOSING = "creator_id, month, followers_start, followers_start_date, followers_end, followers_end_date, followers_change, followers_start_est, followers_end_est, posts, reach, views, accounts_engaged, save_rate, share_rate, top_posts, female_pct, female_date, needs_check, retro";
/** 저장된 월 마감 기록 전부. insights_closing_v2.sql 실행 전이면 새 칸 없이, 표가 없으면 error */
export async function loadClosings(admin: SupabaseClient, ids?: string[]): Promise<{ rows: Closing[]; error: string | null }> {
  const read = (cols: string) => pages((a, b) => { const q = admin.from("creator_month_closings").select(cols); return (ids ? q.in("creator_id", ids) : q).order("creator_id").order("month").range(a, b); });
  const n = (v: unknown) => (v == null ? null : Number(v)); // 소수 칸은 글자로 옴
  let r = await read(CLOSING + ", views_days, reach_days, follows, unfollows");
  if (r.error) r = await read(CLOSING);
  return { rows: r.error ? [] : (r.rows.map((x) => ({ ...x, save_rate: n(x.save_rate), share_rate: n(x.share_rate) })) as unknown as Closing[]), error: r.error };
}

/** 인사이트 계산에 필요한 원본을 서버에서 모음. creatorId를 주면 그 CC만. withContract: 계약 시작일 포함 (운영진 화면만) */
export async function loadRaw(admin: SupabaseClient, period: Period, creatorId?: string, withContract = false): Promise<RawCreator[]> {
  // 팔로워·일별 값은 항상 6/1부터 읽음: 추정을 보여 줄지(오차·뒤바뀜) 판단이 기간마다 달라지지 않게. 전월 1일의 월간 성과도 여기에 들어 있음
  const last = prevMonth(), from = [period.prevStart, addDays(last + "-01", -31), ARCHIVE_SINCE].map((d) => addDays(d, -EDGE)).sort()[0];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pick = (q: any, k = "creator_id") => (creatorId ? q.eq(k, creatorId) : q);
  const snaps = (cols: string) => pages((a, b) => pick(admin.from("creator_account_snapshots").select(cols)).gte("date", from).order("creator_id").order("date").range(a, b));
  const posts = (cols: string) => pages((a, b) => pick(admin.from("contents").select(cols)).eq("status", "uploaded").order("id").range(a, b));
  const [cr, ig, brands, fol, daily, cont, closed] = await Promise.all([
    pages((a, b) => pick(admin.from("creators").select(`id, code, name, handle, status, dormant, contract_state, contract_ended_on, contract_end${withContract ? ", contract_date" : ""}`), "id").order("id").range(a, b)),
    pages((a, b) => pick(admin.from("ig_accounts").select("creator_id, status")).order("creator_id").range(a, b)),
    pages((a, b) => admin.from("brands").select("id, name").order("id").range(a, b)),
    snaps(`creator_id, date, followers, ${MONTH}, metrics_captured_at`).then((r) => (r.error ? snaps(`creator_id, date, followers, ${MONTH}`) : r)).then((r) => (r.error ? snaps("creator_id, date, followers") : r)), // 앞의 칸이 없으면(SQL 실행 전) 있는 칸만으로
    pages((a, b) => pick(admin.from("creator_daily_metrics").select("creator_id, date, captured_at, follows, unfollows, reach, views, accounts_engaged, total_interactions")).gte("date", from).order("creator_id").order("date").range(a, b)), // v4 SQL 전이면 오류 → 빈 값
    posts(`${POST}, posted_at`).then((r) => (r.error ? posts(POST) : r)),
    pages((a, b) => pick(admin.from("creator_month_closings").select("creator_id, month, reach, views, accounts_engaged, views_days, reach_days")).gte("month", addDays(last + "-01", -1).slice(0, 7)).order("creator_id").order("month").range(a, b)), // insights_closing_v2.sql 전이면 오류 → 마감 기록 없음
  ]);
  for (const r of [cr, ig, brands, fol, cont]) if (r.error) throw new Error(r.error);
  // 최근 스토리는 CC 1명 상세에서만 (v4 SQL 전이면 빈 목록)
  const st = creatorId ? await admin.from("ig_story_metrics").select("story_id, posted_at, insufficient, views, reach, shares, profile_visits, follows, tap_forward, tap_back, tap_exit, swipe_forward")
    .eq("creator_id", creatorId).order("posted_at", { ascending: false }).limit(30) : null;
  const creators = cr.rows.filter((c) => creatorId || c.status === "active");
  const live = cont.rows.filter((c) => !isMergedOwn(c)), hit = (c: Row) => { const d = postedDay(c); return d ? d >= period.prevStart && d <= period.end : c.kind !== "own"; }; // 투고일 없는 PR 카드는 같은 게시물(일반 투고)의 날짜를 빌려 씀 → 없으면 계산에서 빠짐
  // 링크가 같은 PR 카드가 여러 장이면 한 장이라도 기간에 들 때 모두 읽음: 카드마다 투고일이 달라도 합친 뒤의 투고일로 한 번만 세게
  const same = new Map<string, { cards: number; hit: boolean }>(), key = (c: Row) => `${c.creator_id}|${postCode((c.permalink as string) || null) ?? "#" + c.id}`;
  for (const c of live) { const g = same.get(key(c)) ?? { cards: 0, hit: false }; same.set(key(c), { cards: g.cards + (c.kind === "own" ? 0 : 1), hit: g.hit || hit(c) }); }
  const inRange = live.filter((c) => { const g = same.get(key(c))!; return hit(c) || (g.cards > 1 && g.hit); });
  const [metrics, auds] = await Promise.all([
    latestMetrics(admin, inRange.map((c) => String(c.id))),
    Promise.all(creators.map(async (c) => {
      const { data } = await admin.from("audience_snapshots").select("*").eq("creator_id", c.id as string).order("date", { ascending: false }).limit(3);
      return [String(c.id), (data ?? []) as Row[]] as const;
    })),
  ]);
  const group = (rows: Row[]) => { const m = new Map<string, Row[]>(); for (const r of rows) { const k = String(r.creator_id); m.set(k, [...(m.get(k) ?? []), r]); } return m; };
  const F = group(fol.rows), D = group(daily.rows), P = group(inRange), C = group(closed.error ? [] : closed.rows), A = new Map(auds);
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
      id, code: (c.code as string) ?? null, name: String(c.name), handle: (c.handle as string) ?? null, dormant: !!c.dormant, contractState: c.contract_state === "ended" ? "ended" : "active", contractEndedOn: ((c.contract_ended_on ?? (c.contract_state === "ended" ? c.contract_end : null)) as string) ?? null,
      connected: CONNECTED.includes(status.get(id) ?? ""), ...(status.has(id) ? {} : { noLink: true as const }),
      followers: (F.get(id) ?? []).map((r) => ({ date: String(r.date).slice(0, 10), followers: r.followers as number | null })),
      ...(withContract ? { contractStart: c.contract_date ? String(c.contract_date).slice(0, 10) : null } : {}),
      daily: (D.get(id) ?? []).map((r) => ({ ...r, date: String(r.date).slice(0, 10) }) as RawCreator["daily"][number]),
      closed: (C.get(id) ?? []).map((r) => ({ month: String(r.month), views: r.views, views_days: r.views_days, reach: r.reach, reach_days: r.reach_days, accounts_engaged: r.accounts_engaged }) as NonNullable<RawCreator["closed"]>[number]),
      months: (F.get(id) ?? []).filter((r) => r.metrics_month).map((r) => ({ ...r, month: String(r.metrics_month) }) as unknown as RawMonth),
      posts: (P.get(id) ?? []).map((r): RawPost => ({ id: String(r.id), kind: String(r.kind), ...(r.kind === "own" && isPrCaption(r.caption) ? { tagged: true } : {}), ...(r.ig_media_id ? { linked: true as const } : {}), brand: r.brand_id ? brand.get(r.brand_id) ?? null : null, title: String(r.product || "—"), permalink: (r.permalink as string) || null, thumb: (r.thumbnail_url as string) || null, day: postedDay(r), m: metrics.get(String(r.id)) ?? {} })),
      audience, engaged, stories: (st?.data ?? []).map((s) => ({ id: s.story_id, postedAt: s.posted_at, insufficient: s.insufficient, views: s.views, reach: s.reach, shares: s.shares, profile_visits: s.profile_visits, follows: s.follows, tap_forward: s.tap_forward, tap_back: s.tap_back, tap_exit: s.tap_exit, swipe_forward: s.swipe_forward }) as StoryView),
    };
  });
}
