import type { SupabaseClient } from "@supabase/supabase-js";
import { jstToday, prevMonth } from "@/lib/ig/collect";
import { addDays, followerPoints, pointAt, zeroRuns } from "@/lib/ig/rules";
import { audienceFromRow } from "@/lib/ig/sync";
import { dedupePosts, periodRange, postStats, type RawCreator } from "./calc";
import { accuracy, estimateFollowers } from "./estimate";
import { loadRaw, pages } from "./load";

// 월 마감 기록 (요청서 ⑨-3): 지난달 CC별 요약을 한 줄로 저장. 저장 뒤에는 바꾸지 않음(DB에서도 막음).
export const CLOSING_SINCE = "2026-06";
/** 연동이 끊겨 과거분을 다 받지 못한 CC는 다시 연결할 시간을 주고, 이날부터는 있는 값만으로 소급 기록을 만듦 */
const RETRO_DEADLINE = "2027-01-31";
export type TopPost = { title: string; permalink: string | null; day: string; pr: boolean; reach: number; views: number | null };
export type Closing = {
  creator_id: string; month: string; followers_start: number | null; followers_start_date: string | null; followers_end: number | null; followers_end_date: string | null; followers_change: number | null;
  followers_start_est: number | null; followers_end_est: number | null; posts: number; reach: number | null; views: number | null; accounts_engaged: number | null; save_rate: number | null; share_rate: number | null;
  top_posts: TopPost[]; female_pct: number | null; female_date: string | null; needs_check: boolean; retro: boolean;
};
export const monthEnd = (month: string) => addDays(addDays(month + "-01", 32).slice(0, 7) + "-01", -1);

/** 한 줄 계산. 저장할 내용이 하나도 없으면 null. 팔로워 추정은 _est 칸에만 넣음 */
export function buildClosing(raw: RawCreator, month: string, audience: { date: string; female: number | null }[], retro: boolean): Closing | null {
  const first = month + "-01", before = addDays(first, -1), ended = raw.contractState === "ended" ? raw.contractEndedOn : null;
  const end = ended && ended < monthEnd(month) ? ended : monthEnd(month);
  if (end < first) return null; // 이 달 전에 계약이 끝남
  const pts = followerPoints(raw.followers), s = pointAt(pts, before), e = pointAt(pts, end), ok = s && e && e.date > s.date;
  const est = accuracy(raw.followers, raw.daily).hide ? new Map<string, number>() : new Map(estimateFollowers(raw.followers, raw.daily, before).map((p) => [p.date, p.followers]));
  const posts = dedupePosts(raw.posts).filter((p) => p.day && p.day >= first && p.day <= end), st = postStats(posts), m = raw.months.find((x) => x.month === month);
  const aud = audience.filter((a) => a.female != null && a.date >= first && a.date <= addDays(end, 3)).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  const row: Closing = {
    creator_id: raw.id, month, followers_start: s?.followers ?? null, followers_start_date: s?.date ?? null, followers_end: e?.followers ?? null, followers_end_date: e?.date ?? null, followers_change: ok ? e.followers - s.followers : null,
    followers_start_est: s ? null : est.get(before) ?? null, followers_end_est: e ? null : est.get(end) ?? null,
    posts: posts.length, reach: m?.reach ?? null, views: m?.views ?? null, accounts_engaged: m?.accounts_engaged ?? null, save_rate: st.saveRate, share_rate: st.shareRate,
    top_posts: posts.filter((p) => p.m.reach != null).sort((a, b) => b.m.reach! - a.m.reach!).slice(0, 3).map((p) => ({ title: p.title, permalink: p.permalink, day: p.day!, pr: p.kind !== "own", reach: p.m.reach!, views: p.m.views ?? null })),
    female_pct: aud?.female ?? null, female_date: aud?.date ?? null, needs_check: zeroRuns(raw.daily).some(([a, b]) => a <= end && b >= first), retro,
  };
  return s || e || row.followers_start_est != null || row.followers_end_est != null || posts.length || m ? row : null;
}

/** 지금 마감해도 되는지. linked: 연동한 적 있음, hasMonth: 그 달의 계정 성과를 받음 */
export function closingReady(month: string, today: string, c: { linked: boolean; hasMonth: boolean; archived: boolean }): boolean {
  if (!c.linked) return true; // 더 받을 것이 없음
  if (addDays(monthEnd(month), 1).slice(0, 7) !== today.slice(0, 7)) return c.archived || today >= RETRO_DEADLINE; // 소급
  const day = +today.slice(8, 10); // 지난달: 1일 수집이 끝나면 바로. 연동이 끊겨 못 받았으면 다시 연결할 시간을 줌
  return c.hasMonth || (day >= 8 && c.archived) || day >= 20;
}

type Row = Record<string, unknown>;
async function all(make: Parameters<typeof pages>[0]): Promise<Row[]> { const r = await pages(make); if (r.error) throw new Error("DB: " + r.error); return r.rows; }
export async function runClosings(admin: SupabaseClient, today = jstToday()) {
  const old = await pages((a, b) => admin.from("creator_month_closings").select("creator_id, month").order("creator_id").order("month").range(a, b));
  if (old.error) return { ready: false }; // insights_archive.sql 실행 전
  const [creators, accts, months] = await Promise.all([
    all((a, b) => admin.from("creators").select("id, status, category, contract_state, contract_ended_on, contract_end").eq("status", "active").order("id").range(a, b)),
    all((a, b) => admin.from("ig_accounts").select("creator_id, archive_done").order("creator_id").range(a, b)),
    all((a, b) => admin.from("creator_account_snapshots").select("creator_id, metrics_month").not("metrics_month", "is", null).order("creator_id").order("date").range(a, b)),
  ]);
  const have = new Set(old.rows.map((r) => `${r.creator_id}|${r.month}`)), acct = new Map(accts.map((a) => [a.creator_id, a])), got = new Set(months.map((r) => `${r.creator_id}|${r.metrics_month}`));
  const last = prevMonth(), list: string[] = [];
  for (let m = CLOSING_SINCE; m <= last; m = addDays(m + "-01", 32).slice(0, 7)) list.push(m);
  const todo: { id: string; month: string; retro: boolean }[] = [];
  let waiting = 0;
  for (const c of creators.filter((x) => x.category !== "media")) for (const month of list) {
    const id = String(c.id), endOn = c.contract_state === "ended" ? String(c.contract_ended_on ?? c.contract_end ?? "") : "";
    if (have.has(`${id}|${month}`) || (endOn && endOn < month + "-01")) continue;
    const a = acct.get(id);
    if (closingReady(month, today, { linked: !!a, hasMonth: got.has(`${id}|${month}`), archived: !!a?.archive_done })) todo.push({ id, month, retro: month !== last || +today.slice(8, 10) > 8 }); else waiting++;
  }
  if (!todo.length) return { ready: true, saved: 0, waiting };
  const raws = new Map((await loadRaw(admin, periodRange("all", today))).map((r) => [r.id, r])), rows: Closing[] = [];
  const auds = new Map<string, { date: string; female: number | null }[]>();
  for (const id of new Set(todo.map((t) => t.id))) auds.set(id, (await all((a, b) => admin.from("audience_snapshots").select("*").eq("creator_id", id).gte("date", CLOSING_SINCE + "-01").order("date").range(a, b))).map((r) => ({ date: String(r.date).slice(0, 10), female: audienceFromRow(r).female })));
  for (const t of todo) { const raw = raws.get(t.id), r = raw && buildClosing(raw, t.month, auds.get(t.id)!, t.retro); if (r) rows.push(r); }
  if (rows.length) { const { error } = await admin.from("creator_month_closings").upsert(rows, { onConflict: "creator_id,month", ignoreDuplicates: true }); if (error) throw new Error("DB: " + error.message); }
  return { ready: true, saved: rows.length, waiting, empty: todo.length - rows.length };
}
