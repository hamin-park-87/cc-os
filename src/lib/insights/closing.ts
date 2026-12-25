import type { SupabaseClient } from "@supabase/supabase-js";
import { CONNECTED, jstToday } from "@/lib/ig/collect";
import { addDays, diffDays, followerPoints, isSettled, monthEnd, pointAt, zeroRuns } from "@/lib/ig/rules";
import { audienceFromRow } from "@/lib/ig/sync";
import { dedupePosts, isPr, lastDayOf, monthFigures, monthRow, periodRange, postStats, prevMonthOf, type MonthFigures, type RawCreator } from "./calc";
import { accuracy, estimateFollowers } from "./estimate";
import { loadRaw, pages } from "./load";
export { monthEnd };

// 월 마감 기록 (요청서 ⑨-3, ⑩-A): 지난달 CC별 요약을 한 줄로 저장. 저장 뒤에는 바꾸지 않음(DB에서도 막음).
// → 값이 확정되기 전에는 저장하지 않음 (closingReady). 숫자는 화면 카드와 같은 함수(monthFigures)로 계산.
export const CLOSING_SINCE = "2026-06";
/** 연동이 끊겨 과거분을 다 받지 못한 CC는 다시 연결할 시간을 주고, 이날부터는 있는 값만으로 소급 기록을 만듦 */
const RETRO_DEADLINE = "2027-01-31";
export type TopPost = { title: string; permalink: string | null; day: string; pr: boolean; reach: number; views: number | null };
export type Closing = MonthFigures & {
  creator_id: string; month: string; followers_start: number | null; followers_start_date: string | null; followers_end: number | null; followers_end_date: string | null; followers_change: number | null;
  followers_start_est: number | null; followers_end_est: number | null; posts: number; save_rate: number | null; share_rate: number | null;
  top_posts: TopPost[]; female_pct: number | null; female_date: string | null; needs_check: boolean; retro: boolean;
};

/** 한 줄 계산. 저장할 내용이 하나도 없으면 null. 팔로워 추정은 _est 칸에만 넣음 */
export function buildClosing(raw: RawCreator, month: string, audience: { date: string; female: number | null }[], retro: boolean): Closing | null {
  const first = month + "-01", before = addDays(first, -1), end = lastDayOf(raw, month);
  if (!end) return null; // 이 달 전에 계약이 끝남
  const pts = followerPoints(raw.followers), s = pointAt(pts, before), e = pointAt(pts, end), ok = s && e && e.date > s.date;
  const est = accuracy(raw.followers, raw.daily).hide ? new Map<string, number>() : new Map(estimateFollowers(raw.followers, raw.daily, before).map((p) => [p.date, p.followers]));
  const posts = dedupePosts(raw.posts).filter((p) => p.day && p.day >= first && p.day <= end), st = postStats(posts), f = monthFigures(raw, month);
  const aud = audience.filter((a) => a.female != null && a.date >= first && a.date <= addDays(end, 3)).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  const row: Closing = {
    creator_id: raw.id, month, followers_start: s?.followers ?? null, followers_start_date: s?.date ?? null, followers_end: e?.followers ?? null, followers_end_date: e?.date ?? null, followers_change: ok ? e.followers - s.followers : null,
    followers_start_est: s ? null : est.get(before) ?? null, followers_end_est: e ? null : est.get(end) ?? null,
    posts: posts.length, ...f, save_rate: st.saveRate, share_rate: st.shareRate,
    top_posts: posts.filter((p) => p.m.reach != null).sort((a, b) => b.m.reach! - a.m.reach!).slice(0, 3).map((p) => ({ title: p.title, permalink: p.permalink, day: p.day!, pr: isPr(p), reach: p.m.reach!, views: p.m.views ?? null })),
    female_pct: aud?.female ?? null, female_date: aud?.date ?? null, needs_check: zeroRuns(raw.daily).some(([a, b]) => a <= end && b >= first), retro,
  };
  return s || e || row.followers_start_est != null || row.followers_end_est != null || posts.length || Object.values(f).some((x) => x != null) ? row : null;
}

const daysOf = (raw: RawCreator, month: string) => { const first = month + "-01", end = lastDayOf(raw, month); return end ? Array.from({ length: diffDays(first, end) + 1 }, (_, i) => addDays(first, i)) : []; };
/** 그 달 값이 모두 확정됐는지: 모든 날의 일별 값, 월간 값, 월말 팔로워(실제 또는 추정). 확정 = 그날 + 3일 0시 이후에 받은 값 */
function isComplete(raw: RawCreator, month: string): boolean {
  const row = buildClosing(raw, month, [], false), end = lastDayOf(raw, month), m = monthRow(raw, month)?.m, daily = new Map(raw.daily.map((d) => [d.date, d]));
  return !!row && (row.followers_end ?? row.followers_end_est) != null && m?.reach != null && isSettled(end!, m.metrics_captured_at)
    && daysOf(raw, month).every((date) => { const d = daily.get(date); return !!d && isSettled(date, d.captured_at) && d.views != null && d.follows != null && d.unfollows != null; });
}
/** 그 달에 더 물어볼 날이 없는지: 확정된 값을 받았거나, 물어봤지만 인스타가 값을 주지 않은 날뿐. 예전에 붙은 완료 표시만 믿지 않음 */
function allAsked(raw: RawCreator, month: string, empty: string[]): boolean {
  const got = new Set([...empty.map((d) => String(d).slice(0, 10)), ...raw.daily.filter((d) => isSettled(d.date, d.captured_at)).map((d) => d.date)]);
  return daysOf(raw, month).every((d) => got.has(d));
}

/** 지금 마감해도 되는지. linked: 연동한 적 있음, connected: 지금도 더 받을 수 있음, archived: 과거분이 끝남, complete: 그 달 값이 모두 확정됨 */
export function closingReady(month: string, today: string, c: { linked: boolean; connected: boolean; archived: boolean; complete: boolean }): boolean {
  if (!c.linked) return true; // 더 받을 것이 없음 (등록된 게시물 수만)
  if (addDays(monthEnd(month), 1).slice(0, 7) !== today.slice(0, 7)) return c.archived || (!c.connected && today >= RETRO_DEADLINE); // 소급
  const day = +today.slice(8, 10); // 지난달: 다 확정되면 바로(빠르면 3일). 아니면 과거분이 끝나고 8일부터. 끊긴 CC는 다시 연결할 시간을 주고 20일부터
  return c.complete || (c.connected ? c.archived && day >= 8 : day >= 20);
}

type Row = Record<string, unknown>;
async function all(make: Parameters<typeof pages>[0]): Promise<Row[]> { const r = await pages(make); if (r.error) throw new Error("DB: " + r.error); return r.rows; }
export async function runClosings(admin: SupabaseClient, today = jstToday()) {
  const [old, at] = await Promise.all([
    pages((a, b) => admin.from("creator_month_closings").select("creator_id, month, views_days, reach_days, follows, unfollows").order("creator_id").order("month").range(a, b)),
    admin.from("creator_account_snapshots").select("metrics_captured_at").limit(1),
  ]);
  if (old.error || at.error) return { ready: false }; // insights_closing_v2.sql 실행 전이면 저장하지 않음 (옛 방식으로 저장하지 않음)
  const [creators, accts] = await Promise.all([
    all((a, b) => admin.from("creators").select("id, status, category, contract_state, contract_ended_on, contract_end").eq("status", "active").order("id").range(a, b)),
    all((a, b) => admin.from("ig_accounts").select("creator_id, status, archive_done, archive_empty").order("creator_id").range(a, b)),
  ]);
  const have = new Set(old.rows.map((r) => `${r.creator_id}|${r.month}`)), acct = new Map(accts.map((a) => [a.creator_id, a]));
  const last = prevMonthOf(today.slice(0, 7)), list: string[] = [];
  for (let m = CLOSING_SINCE; m <= last; m = addDays(m + "-01", 32).slice(0, 7)) list.push(m);
  const left: { id: string; month: string; linked: boolean; connected: boolean; archived: boolean; empty: string[] }[] = []; // 아직 저장하지 않은 CC·달
  for (const c of creators.filter((x) => x.category !== "media")) for (const month of list) {
    const id = String(c.id), endOn = c.contract_state === "ended" ? String(c.contract_ended_on ?? c.contract_end ?? "") : "";
    if (have.has(`${id}|${month}`) || (endOn && endOn < month + "-01")) continue;
    const a = acct.get(id), noEnd = c.contract_state === "ended" && !endOn; // 종료일을 모르면 과거분을 받지 않으므로 끊긴 것과 같음
    left.push({ id, month, linked: !!a, connected: !!a && CONNECTED.includes(String(a.status)) && !noEnd, archived: !!a?.archive_done, empty: (a?.archive_empty as string[] | null) ?? [] });
  }
  const look = left.filter((x) => x.month === last || closingReady(x.month, today, { ...x, complete: false })); // 지난달은 일별·월간 값을 봐야 알 수 있음
  if (!look.length) return { ready: true, saved: 0, waiting: left.length };
  const raws = new Map((await loadRaw(admin, periodRange("all", today))).map((r) => [r.id, r])), rows: Closing[] = [];
  const todo = look.filter((x) => {
    const raw = raws.get(x.id);
    return !!raw && closingReady(x.month, today, x.month === last ? { ...x, archived: x.archived && allAsked(raw, x.month, x.empty), complete: isComplete(raw, x.month) } : { ...x, complete: false });
  });
  const waiting = left.length - todo.length;
  const auds = new Map<string, { date: string; female: number | null }[]>();
  for (const id of new Set(todo.map((t) => t.id))) auds.set(id, (await all((a, b) => admin.from("audience_snapshots").select("*").eq("creator_id", id).gte("date", CLOSING_SINCE + "-01").order("date").range(a, b))).map((r) => ({ date: String(r.date).slice(0, 10), female: audienceFromRow(r).female })));
  for (const t of todo) { const raw = raws.get(t.id), r = raw && buildClosing(raw, t.month, auds.get(t.id)!, t.month !== last || +today.slice(8, 10) > 8); if (r) rows.push(r); }
  if (rows.length) { const { error } = await admin.from("creator_month_closings").upsert(rows, { onConflict: "creator_id,month", ignoreDuplicates: true }); if (error) throw new Error("DB: " + error.message); }
  return { ready: true, saved: rows.length, waiting, empty: todo.length - rows.length };
}
