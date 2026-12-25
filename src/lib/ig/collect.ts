import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchProfile, igGet } from "@/lib/ingest/meta";
import { listMedia, fetchMediaMetrics, fetchAccountMonth, fetchAccountDay, fetchDemographics, fetchEngaged, unsupportedMetrics, type MediaMetrics } from "./insights";
import { upsertReelsToContents, parseAudience, parseTopBreakdown } from "./sync";
import { recordSuccess, recordFailure, classifyError } from "./health";
import { ARCHIVE_SINCE, addDays, elapsedDays, isSettled, milestoneWindow, monthEnd, postedDay, scrubTokens } from "./rules";

// 인사이트 수집 (매일 04:00 자동 작업). 순서:
//  ① PR 카드와 일반 투고로 두 번 저장된 게시물 합치기 (DB 함수)
//  ② 전략 PR·외부 PR(kind pr/deal): 게시 7~10일(D+7) · 30~33일(D+30)에 1회씩 → 별도 행(정오 시각)
//     기간을 놓친 게시물(연결이 늦은 경우 등)은 D+7/D+30으로 부르지 않고 is_late 로 표시
//  ③ 최근 14일 게시물 지표 (매일)
//  ④ 계정 일별 지표: 최근 3일을 다시 받아 덮어씀 (인스타 데이터가 최대 48시간 늦음)
//  ⑤ 지난달 계정 지표 + 팔로워 구성 + 반응한 사람 구성 (매월 1일). 계정 지표는 숫자가 확정되는 3일 이후에 한 번 더 받아 덮어씀
//  ⑥ 정기: 매월 1일·16일(일본 시간) — 최근 60일 게시물 지표
//  ⑦ 과거분: 계약일 이후 아직 지표가 없는 게시물, 일별 지표 (남은 시간 동안)
//  + 스크린샷 요청: 연결 안 된 CC의 전략 PR 게시물 D+7에 1회 (21일째 자동 종료)
// 계약종료 CC는 ②만 (이미 올린 PR의 D+30까지). 휴면 CC는 계속 받음.
// ③④는 오래 밀린 CC부터 처리 → 시간이 모자라도 매번 같은 CC가 밀리지 않음.
// 못 끝낸 일은 진행 기록(last_periodic_at 등)을 보고 다음 날 이어서 함.
//
// ⚠️ discovery(회사 계정 공개 데이터)와 같은 행(content_id, captured_at 00:00)을 함께 씀.
//    → 값이 없는(null) 지표는 아예 보내지 않음 = 서로의 값을 null로 덮지 않음.
//    → D+7/D+30은 같은 날 12:00 시각의 별도 행이라 discovery가 건드리지 않음.

const DAY = 86400000;
export const CONNECTED = ["active", "error", "expiring"];

export const utcToday = () => new Date().toISOString().slice(0, 10);
export const jstToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
/** 가장 최근 정기 수집일(1일 또는 16일, JST 0시)의 시각 */
export function latestPeriodStart(): number {
  const t = jstToday(); const d = +t.slice(8, 10);
  return Date.parse(`${t.slice(0, 8)}${d >= 16 ? "16" : "01"}T00:00:00+09:00`);
}
/** 지난달 'YYYY-MM' (JST) */
export function prevMonth(): string {
  const t = jstToday(); let y = +t.slice(0, 4), m = +t.slice(5, 7) - 1;
  if (m === 0) { m = 12; y--; }
  return `${y}-${String(m).padStart(2, "0")}`;
}

export type Acct = {
  creator_id: string; token: string; ig_user_id: string | null; status: string; expires_at?: string | null;
  fail_count?: number | null; last_error_at?: string | null;
  backfill_done_at?: string | null; last_periodic_at?: string | null; last_account_month?: string | null;
  archive_since?: string | null; archive_until?: string | null; archive_date?: string | null; archive_done?: boolean | null; archive_empty?: string[] | null; archive_posts_at?: string | null; archive_last_at?: string | null;
  last_recent_at?: string | null; last_daily_at?: string | null; daily_backfill_date?: string | null; daily_backfill_done?: boolean | null; last_story_at?: string | null;
};
const NEW_COLS = "creator_id, token, ig_user_id, status, expires_at, fail_count, last_error_at, backfill_done_at, last_periodic_at, last_account_month";
const V4_COLS = NEW_COLS + ", last_recent_at, last_daily_at, daily_backfill_date, daily_backfill_done, last_story_at";
export const ARCHIVE_COLS = V4_COLS + ", archive_since, archive_until, archive_date, archive_done, archive_empty, archive_posts_at, archive_last_at";
const OLD_COLS = "creator_id, token, ig_user_id, status, expires_at";

/** 연결 계정 목록. dbReady=false면 v3 SQL 실행 전, v4Ready=false면 v4 SQL 실행 전(진행 기록 칸 없음) */
export async function loadAccounts(admin: SupabaseClient, creatorId?: string): Promise<{ accts: Acct[]; dbReady: boolean; v4Ready: boolean }> {
  const run = (cols: string) => { let q = admin.from("ig_accounts").select(cols); if (creatorId) q = q.eq("creator_id", creatorId); return q; };
  const v4 = await run(V4_COLS);
  if (!v4.error) return { accts: (v4.data ?? []) as unknown as Acct[], dbReady: true, v4Ready: true };
  const full = await run(NEW_COLS);
  if (!full.error) return { accts: (full.data ?? []) as unknown as Acct[], dbReady: true, v4Ready: false };
  const old = await run(OLD_COLS);
  return { accts: (old.data ?? []) as unknown as Acct[], dbReady: false, v4Ready: false };
}
/** 계약종료 CC (계약 상태 칸이 없으면 빈 목록) */
export async function endedCreators(admin: SupabaseClient): Promise<Set<string>> {
  const { data } = await admin.from("creators").select("id, contract_state").eq("contract_state", "ended");
  return new Set((data ?? []).map((c) => c.id as string));
}
/** 오래 밀린 CC부터 (한 번도 안 한 CC가 맨 앞) */
export const oldestFirst = (accts: Acct[], key: "last_recent_at" | "last_daily_at" | "last_story_at") => [...accts].sort((a, b) => (Date.parse(a[key] ?? "") || 0) - (Date.parse(b[key] ?? "") || 0));

export async function patchAcct(admin: SupabaseClient, creatorId: string, patch: Record<string, unknown>) {
  const { error } = await admin.from("ig_accounts").update(patch).eq("creator_id", creatorId); // 칸이 없으면(SQL 전) 실패 → 다음에 다시
  if (error) console.error("[ig 수집] 진행 기록", creatorId, error.message);
}

// ── 지표 1건 저장: null은 보내지 않음. 새 칸이 없으면(SQL 전) 기존 칸만으로 다시 저장 ──
const OLD_METRIC_COLS = ["views", "reach", "likes", "comments", "saved", "shares", "follows", "avg_watch_time"];
export async function writeMetrics(admin: SupabaseClient, contentId: string, capturedAt: string, m: Partial<MediaMetrics>, extra: Record<string, unknown> = {}, errors: string[] = []) {
  const row: Record<string, unknown> = { content_id: contentId, captured_at: capturedAt, ...extra };
  const vals = Object.entries(m).filter(([, v]) => v != null);
  if (!vals.length) return false; // 받은 값이 하나도 없으면 빈 행을 만들지 않음 (다음에 다시)
  for (const [k, v] of vals) row[k] = v;
  const { error } = await admin.from("content_metric_snapshots").upsert(row, { onConflict: "content_id,captured_at" });
  if (!error) return true;
  if (extra.is_late || extra.source) { errors.push(`지표 저장: ${error.message}`); return false; } // 늦음·과거분 표시를 못 남기면 저장하지 않음
  const old: Record<string, unknown> = { content_id: contentId, captured_at: capturedAt };
  for (const k of OLD_METRIC_COLS) if (row[k] != null) old[k] = row[k];
  const r2 = await admin.from("content_metric_snapshots").upsert(old, { onConflict: "content_id,captured_at" });
  if (r2.error) errors.push(`지표 저장: ${r2.error.message}`);
  return !r2.error;
}

async function saveFollowers(admin: SupabaseClient, creatorId: string, token: string) {
  const profile = await fetchProfile(token);
  const followers = profile.followers_count ?? null;
  if (followers != null) {
    await admin.from("creators").update({ followers }).eq("id", creatorId);
    await admin.from("creator_account_snapshots").upsert({ creator_id: creatorId, date: utcToday(), followers }, { onConflict: "creator_id,date" });
  }
  return followers;
}

// ── 게시물 지표 (CC 1명): 최근 sinceDays일. skip: 이번 실행에서 이미 받은 게시물 ──
async function collectMedia(admin: SupabaseClient, a: Acct, sinceDays: number, deadline?: number, skip?: Set<string>) {
  const media = await listMedia(a.token, { since: addDays(jstToday(), -sinceDays) });
  const errors: string[] = [];
  const idByMedia = await upsertReelsToContents(admin, a.creator_id, media, errors);
  const capturedAt = `${utcToday()}T00:00:00Z`;
  const got = new Set<string>();
  let metrics = 0, complete = !media.length || idByMedia.size > 0;
  for (const m of media) {
    if (deadline && Date.now() > deadline) { complete = false; break; }
    const cid = idByMedia.get(m.igMediaId);
    if (!cid || skip?.has(m.igMediaId)) continue;
    try {
      const v = await fetchMediaMetrics(a.token, m);
      if (await writeMetrics(admin, cid, capturedAt, v, { milestone: "periodic" }, errors)) { metrics++; got.add(m.igMediaId); }
    } catch (e) {
      const k = classifyError(e);
      if (k === "token_invalid" || k === "rate_limit") throw e;
      // 게시물 단위 오류(인사이트 미지원 등)는 그 게시물만 건너뜀
    }
  }
  return { contents: media.length, metrics, complete, errors, got };
}

// ── ⑥ 정기 수집 (CC 1명): 최근 60일 게시물 ──
export async function collectPeriodic(admin: SupabaseClient, a: Acct, opts: { sinceDays?: number; deadline?: number; skip?: Set<string> } = {}) {
  const followers = await saveFollowers(admin, a.creator_id, a.token);
  await recordSuccess(admin, a.creator_id, { last_synced_at: new Date().toISOString() });
  const { got: _got, ...r } = await collectMedia(admin, a, opts.sinceDays ?? 60, opts.deadline, opts.skip); void _got;
  if (r.complete) await patchAcct(admin, a.creator_id, { last_periodic_at: new Date().toISOString() });
  return { followers, ...r };
}

// ── ③ 최근 14일 게시물 (CC 1명, 매일) ──
export async function collectRecent(admin: SupabaseClient, a: Acct, deadline: number, v4Ready: boolean) {
  const r = await collectMedia(admin, a, 14, deadline);
  if (r.complete && v4Ready) await patchAcct(admin, a.creator_id, { last_recent_at: new Date().toISOString() });
  return r;
}

// ── ④ 계정 일별 지표 ──
/** 하루치 받아 저장. 받은 값이 하나도 없으면 저장하지 않고 empty=true */
export async function collectDay(admin: SupabaseClient, a: Acct, date: string): Promise<{ empty: boolean; errors: string[]; dbError?: string }> {
  const { v, errors } = await fetchAccountDay(a.token, a.ig_user_id ?? "", date);
  const vals = Object.fromEntries(Object.entries(v).filter(([, x]) => x != null));
  if (!Object.keys(vals).length) return { empty: true, errors };
  const { error } = await admin.from("creator_daily_metrics").upsert({ creator_id: a.creator_id, date, ...vals, captured_at: new Date().toISOString() }, { onConflict: "creator_id,date" });
  return { empty: false, errors, dbError: error?.message };
}
export async function collectDaily(admin: SupabaseClient, a: Acct, deadline: number) {
  const errors = new Set<string>();
  let saved = 0, complete = true;
  for (const n of [1, 2, 3]) {
    if (Date.now() > deadline) { complete = false; break; }
    const r = await collectDay(admin, a, addDays(jstToday(), -n));
    r.errors.forEach((e) => errors.add(e));
    if (r.dbError) { errors.add(`일별 지표 저장: ${r.dbError}`); complete = false; } else if (!r.empty) saved++;
  }
  if (complete) await patchAcct(admin, a.creator_id, { last_daily_at: new Date().toISOString() });
  return { saved, complete, errors: [...errors] };
}
// 과거분: 가까운 날부터 거슬러 받음. 인스타가 며칠 전까지 주는지 문서에 없으므로 7일 연속 값이 없으면 거기가 끝으로 보고 멈춤.
const EMPTY_STOP = 7;
export async function backfillDaily(admin: SupabaseClient, a: Acct, deadline: number) {
  let date = a.daily_backfill_date ?? addDays(jstToday(), -3), last = date, empty = 0, saved = 0, done = false;
  const errors = new Set<string>();
  while (true) {
    date = addDays(date, -1);
    if (date < ARCHIVE_SINCE || empty >= EMPTY_STOP) { done = true; break; }
    if (Date.now() > deadline) break;
    const r = await collectDay(admin, a, date);
    r.errors.forEach((e) => errors.add(e));
    if (r.dbError) { errors.add(`일별 지표 저장: ${r.dbError}`); break; }
    if (r.empty) empty++; else { empty = 0; saved++; last = date; }
  }
  // 값이 있었던 마지막 날까지만 기록 → 중간에 멈춰도 빈 날부터 다시 확인
  await patchAcct(admin, a.creator_id, { daily_backfill_date: last, daily_backfill_done: done });
  return { saved, oldest: last, done, errors: [...errors].slice(0, 5) };
}
/** 며칠 전까지 값이 오는지 시험 (저장하지 않음). 운영진이 연동 상태 화면에서 CC 1명으로 실행 */
export async function probeDaily(a: Acct) {
  const out: { daysAgo: number; date: string; got: string[]; errors: string[] }[] = [];
  for (const n of [2, 7, 14, 30, 60, 90, 120, 180, 365, 730]) {
    const date = addDays(jstToday(), -n);
    const { v, errors } = await fetchAccountDay(a.token, a.ig_user_id ?? "", date);
    out.push({ daysAgo: n, date, got: Object.entries(v).filter(([, x]) => x != null).map(([k]) => k), errors });
  }
  return out;
}

// 이 게시물을 지금 무엇으로 저장할지. 이미 있으면(예전에 늦게 재서 D+7로 저장된 행 포함) null
export function milestoneDue(r: { id: string; published_at?: string | null; posted_at?: string | null }, have: { content_id: string; milestone: string | null; is_late?: boolean | null; captured_at: string }[], capturedAt: string, lateReady: boolean) {
  const day = postedDay(r); if (!day) return null;
  const age = elapsedDays(day, capturedAt), due = milestoneWindow(age);
  const mine = have.filter((h) => h.content_id === r.id);
  if (due !== "late") return due && !mine.some((h) => h.milestone === due) ? due : null;
  if (!lateReady || age > 60) return null;
  const want = age < 30 ? "d7" : "d30"; // 놓친 쪽: 11~29일이면 D+7, 34일부터는 D+30
  return mine.some((h) => h.milestone === want || (h.is_late && (elapsedDays(day, h.captured_at) < 30) === (want === "d7"))) ? null : "late";
}

// ── ② D+7 / D+30 (전체 CC 한 번에) ──
export async function collectMilestones(admin: SupabaseClient, accts: Acct[], deadline: number) {
  const byCreator = new Map(accts.filter((a) => CONNECTED.includes(a.status) && a.token).map((a) => [a.creator_id, a]));
  if (!byCreator.size) return { done: 0 };
  const errors: string[] = [];
  const load = (cols: string) => admin.from("contents").select(cols)
    .in("kind", ["pr", "deal"]).neq("status", "canceled").not("ig_media_id", "is", null)
    .gte("published_at", daysAgo(61)).lte("published_at", daysAgo(6))
    .in("creator_id", [...byCreator.keys()]).order("published_at", { ascending: true });
  type Row = { id: string; creator_id: string; ig_media_id: string; published_at: string; posted_at?: string | null };
  let q = await load("id, creator_id, ig_media_id, published_at, posted_at");
  if (q.error) q = await load("id, creator_id, ig_media_id, published_at"); // 실제 투고 시각 칸이 없으면(SQL 전)
  const list = (q.data ?? []) as unknown as Row[];
  if (q.error) return { done: 0, errors: [`게시물 목록: ${q.error.message}`] };
  if (!list.length) return { done: 0 };
  const have: { content_id: string; milestone: string | null; is_late?: boolean | null; captured_at: string }[] = [];
  let lateReady = true;
  for (let i = 0; i < list.length; i += 100) {
    const ids = list.slice(i, i + 100).map((r) => r.id);
    const sel = (cols: string, cond: string) => admin.from("content_metric_snapshots").select(cols).in("content_id", ids).or(cond);
    let r = await sel("content_id, milestone, is_late, captured_at", "milestone.in.(d7,d30),is_late.is.true");
    if (r.error) { lateReady = false; r = await sel("content_id, milestone, captured_at", "milestone.in.(d7,d30)"); }
    if (r.error) return { done: 0, skipped: "DB 준비 필요(milestone 칸)" };
    have.push(...((r.data ?? []) as unknown as typeof have));
  }
  const capturedAt = `${utcToday()}T12:00:00Z`;
  let done = 0, late = 0, rateLimited = false;
  // 제때 재야 하는 것부터 (늦은 것은 하루 이틀 밀려도 됨)
  const todo = list.map((r) => ({ r, due: milestoneDue(r, have, capturedAt, lateReady) })).filter((x) => x.due)
    .sort((x, y) => Number(x.due === "late") - Number(y.due === "late"));
  for (const { r, due } of todo) {
    if (Date.now() > deadline) break;
    if (!byCreator.has(r.creator_id)) continue; // 이번 실행 중 연결 끊김
    const a = byCreator.get(r.creator_id as string)!;
    try {
      const info = await igGet(String(r.ig_media_id), { fields: "media_type,media_product_type", access_token: a.token });
      const v = await fetchMediaMetrics(a.token, { igMediaId: String(r.ig_media_id), productType: info.media_product_type, mediaType: info.media_type });
      if (await writeMetrics(admin, r.id, capturedAt, v, due === "late" ? { is_late: true } : { milestone: due }, errors)) { if (due === "late") late++; else done++; }
    } catch (e) {
      const k = classifyError(e);
      if (k === "token_invalid") { await recordFailure(admin, a, e); a.status = "disconnected"; byCreator.delete(a.creator_id); }
      if (k === "rate_limit") { rateLimited = true; break; }
      // 그 외(게시물 삭제·비공개 등)는 건너뜀 — 다음 날 다시 시도
    }
  }
  return { done, late, rateLimited, errors };
}

// ── ⑤ 계정 지표(지난달) + 팔로워 구성 + 반응한 사람 구성 (CC 1명) ──
const MONTH_KEYS = ["reach", "reach_followers", "reach_non_followers", "views", "accounts_engaged", "total_interactions", "follows", "unfollows", "profile_links_taps"] as const;
/** 월간 값 한 달을 받아 저장하고 받은 시각(metrics_captured_at)을 남김. 월 마감은 이 시각으로 확정된 값인지 판단함.
 *  lastDay: 그 달 중간(계약 종료일)까지만. old: 다시 받을 때 이미 저장돼 있는 값 */
export async function saveMonth(admin: SupabaseClient, a: Acct, month: string, o: { lastDay?: string; old?: Record<string, unknown>; extra?: Record<string, unknown> } = {}) {
  const m = await fetchAccountMonth(a.token, a.ig_user_id ?? "", month, o.lastDay);
  const row: Record<string, unknown> = { creator_id: a.creator_id, date: `${month}-01`, metrics_month: month, ...o.extra, account_raw: { ...m.raw, errors: m.errors.map(scrubTokens), ...(o.lastDay ? { until: o.lastDay } : {}) } };
  const moved = !!o.old && (o.old.until ?? undefined) !== o.lastDay; // 덮는 기간이 달라졌으면 예전 값을 남기지 않음
  for (const k of MONTH_KEYS) if (m[k] != null || moved) row[k] = m[k];
  const lost = !!o.old && (["reach", "views", "accounts_engaged"] as const).some((k) => o.old![k] != null && m[k] == null); // 있던 값이 이번에 안 왔으면(일시 오류) 확정으로 보지 않음 → 다음 날 다시
  const put = (r: Record<string, unknown>) => admin.from("creator_account_snapshots").upsert(r, { onConflict: "creator_id,date" });
  let w = await put({ ...row, metrics_captured_at: lost ? null : new Date().toISOString() });
  if (w.error) w = await put(row); // 새 칸이 없으면(insights_closing_v2.sql 실행 전) 값만
  return { month, accountErrors: m.errors, ...(w.error ? { dbError: `월간 지표 저장: ${w.error.message}` } : {}) };
}
/** 숫자가 확정되기 전에 받은 지난달 월간 값 (CC → 저장된 값). 확정되는 날(3일) 전이거나 받은 시각 칸이 없으면(SQL 실행 전) 없음 */
async function earlyMonths(admin: SupabaseClient, month: string): Promise<Map<string, Record<string, unknown>>> {
  const end = monthEnd(month);
  if (!isSettled(end, new Date().toISOString())) return new Map();
  const { data } = await admin.from("creator_account_snapshots").select("creator_id, metrics_captured_at, reach, views, accounts_engaged, until:account_raw->>until").eq("metrics_month", month);
  return new Map(((data ?? []) as Record<string, unknown>[]).filter((r) => !isSettled(end, r.metrics_captured_at)).map((r) => [String(r.creator_id), r]));
}
export async function collectMonthly(admin: SupabaseClient, a: Acct, month = prevMonth()) {
  const m = await saveMonth(admin, a, month);
  if (m.dbError) return m; // 완료로 기록하지 않음 → 다음 날 다시

  const d = await fetchDemographics(a.token, a.ig_user_id ?? "");
  const parsed = parseAudience(d.genderAge);
  const countries = parseTopBreakdown(d.country), cities = parseTopBreakdown(d.city);
  const en = await fetchEngaged(a.token, a.ig_user_id ?? "");
  const ep = parseAudience(en.data);
  if (parsed || ep || countries.length || cities.length) {
    const base = { creator_id: a.creator_id, date: utcToday(), female_pct: parsed?.female ?? null, ages: parsed?.ages ?? null, countries, cities, raw: d.genderAge };
    let s = await admin.from("audience_snapshots").upsert({ ...base, gender_unknown_pct: parsed?.unknown ?? null,
      ...(ep ? { engaged_female_pct: ep.female, engaged_gender_unknown_pct: ep.unknown, engaged_ages: ep.ages, engaged_raw: en.data, engaged_timeframe: en.timeframe } : {}) }, { onConflict: "creator_id,date" });
    if (s.error) s = await admin.from("audience_snapshots").upsert(base, { onConflict: "creator_id,date" }); // 새 칸이 없으면(SQL 전)
    if (s.error) d.errors.push(`저장: ${s.error.message}`);
  }
  // 실패 원인을 남김(성공하면 비움) — 조용히 삼키지 않음
  await patchAcct(admin, a.creator_id, d.errors.length
    ? { audience_error: d.errors.join(" / ").slice(0, 500), audience_error_at: new Date().toISOString(), last_account_month: month }
    : { audience_error: null, audience_error_at: null, last_account_month: month });
  return { ...m, audienceErrors: d.errors, engaged: en.timeframe ?? en.errors };
}

// ── ⑦ 과거분 채우기 (CC 1명): 계약일 이후 게시물 중 아직 도달(reach) 지표가 없는 것만 ──
export async function backfillCreator(admin: SupabaseClient, a: Acct, deadline: number) {
  const { data: cr } = await admin.from("creators").select("contract_date").eq("id", a.creator_id).maybeSingle();
  const since = (cr?.contract_date as string | null)?.slice(0, 10) || ARCHIVE_SINCE;
  const media = await listMedia(a.token, { since });
  const errors: string[] = [];
  const idByMedia = await upsertReelsToContents(admin, a.creator_id, media, errors);
  const ids = media.map((m) => idByMedia.get(m.igMediaId)).filter(Boolean) as string[];
  const filled = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await admin.from("content_metric_snapshots").select("content_id").in("content_id", ids.slice(i, i + 100)).not("reach", "is", null);
    for (const r of data ?? []) filled.add(r.content_id as string);
  }
  const capturedAt = `${utcToday()}T00:00:00Z`;
  let added = 0, complete = !media.length || idByMedia.size > 0;
  for (const m of media) {
    const cid = idByMedia.get(m.igMediaId);
    if (!cid || filled.has(cid)) continue;
    if (Date.now() > deadline) { complete = false; break; }
    try {
      const v = await fetchMediaMetrics(a.token, m);
      if (await writeMetrics(admin, cid, capturedAt, v, { milestone: "periodic" }, errors)) added++;
    } catch (e) {
      if (classifyError(e) === "token_invalid" || classifyError(e) === "rate_limit") throw e;
      // 오래된 게시물 등 인사이트 미지원은 건너뜀
    }
  }
  if (complete) await patchAcct(admin, a.creator_id, { backfill_done_at: new Date().toISOString() });
  return { since, posts: media.length, alreadyHad: filled.size, added, complete, errors };
}

// ── 스크린샷 요청 만들기 / 기한 지난 요청 닫기 ──
// 시작 스위치: 환경변수 IG_SHOT_START_DATE (YYYY-MM-DD)
//  - 비어 있으면(또는 형식이 틀리면) 요청을 만들지 않음 (기본 꺼짐)
//  - 값이 있으면 그 날짜 이후에 게시된 전략 PR 게시물만 대상 (기존 게시물에 한꺼번에 요청이 생기지 않게)
// 종료된 CC(creators.status가 active가 아니거나 contract_end가 지난 CC)는 제외.
export function shotStartDate(): string | null {
  const v = (process.env.IG_SHOT_START_DATE ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null;
}
export async function syncScreenshotRequests(admin: SupabaseClient, accts: Acct[]) {
  const today = jstToday();
  await admin.from("content_insight_requests").update({ status: "expired" }).eq("status", "requested").lt("due_until", today);
  const start = shotStartDate();
  if (!start) return { created: 0, disabled: "IG_SHOT_START_DATE 미설정" };
  const connected = new Set(accts.filter((a) => CONNECTED.includes(a.status)).map((a) => a.creator_id));
  const from = daysAgo(20) > start ? daysAgo(20) : start;
  const { data: rows } = await admin.from("contents").select("id, creator_id, published_at")
    .eq("kind", "pr").eq("status", "uploaded").gte("published_at", from).lte("published_at", daysAgo(7));
  const cand = (rows ?? []).filter((r) => !connected.has(r.creator_id as string));
  if (!cand.length) return { created: 0, start };
  // 종료된 CC 제외
  const ids = [...new Set(cand.map((r) => r.creator_id as string))];
  const { data: crs } = await admin.from("creators").select("id, status, contract_end").in("id", ids);
  const activeIds = new Set((crs ?? [])
    .filter((c) => c.status === "active" && !(c.contract_end && String(c.contract_end).slice(0, 10) < today))
    .map((c) => c.id as string));
  const todo = cand.filter((r) => activeIds.has(r.creator_id as string));
  if (!todo.length) return { created: 0, start };
  const ins = todo.map((r) => ({
    content_id: r.id, creator_id: r.creator_id,
    due_until: new Date(Date.parse(String(r.published_at)) + 21 * DAY).toISOString().slice(0, 10),
  }));
  // 게시물당 1회만: 이미 있으면(건너뜀·만료 포함) 그대로 둠
  const { error } = await admin.from("content_insight_requests").upsert(ins, { onConflict: "content_id", ignoreDuplicates: true });
  return { created: error ? 0 : ins.length, start, error: error?.message };
}

// ── 매일 자동 작업 본체 ──
export async function runDaily(admin: SupabaseClient, deadline: number) {
  const startedAt = new Date();
  const { accts, dbReady, v4Ready } = await loadAccounts(admin);
  const ended = await endedCreators(admin);
  const connected = accts.filter((a) => CONNECTED.includes(a.status) && a.token);
  const live = connected.filter((a) => !ended.has(a.creator_id)); // 계약종료 CC는 D+7/D+30만
  const errors: { creatorId: string; step: string; kind: string }[] = [];
  const log: Record<string, unknown> = { dbReady, v4Ready, accounts: connected.length, ended: connected.length - live.length, errors };
  const run = v4Ready ? await admin.from("ig_collect_runs").insert({ job: "daily", started_at: startedAt.toISOString() }).select("id").single() : null;
  let stopAll = false;
  // 한 CC 처리: 실패하면 상태 기록. 호출 한도 초과면 오늘은 여기서 멈춤.
  const guard = async <R,>(a: Acct, label: string, fn: () => Promise<R>): Promise<R | null> => {
    try { return await fn(); }
    catch (e) {
      const kind = await recordFailure(admin, a, e);
      errors.push({ creatorId: a.creator_id, step: label, kind });
      if (kind === "rate_limit") stopAll = true;
      if (kind === "token_invalid") a.status = "disconnected";
      return null;
    }
  };
  // 단계 1개를 CC 순서대로. 시간이 모자라면 남은 CC는 다음 날. 걸린 시간도 기록
  const step = async (label: string, list: Acct[], fn: (a: Acct) => Promise<unknown>, reserve = 0) => {
    const t0 = Date.now(), out: unknown[] = [];
    let left = 0;
    for (const a of list) {
      if (stopAll || Date.now() > deadline - reserve) { left++; continue; }
      if (!CONNECTED.includes(a.status)) continue;
      out.push({ creatorId: a.creator_id, r: await guard(a, label, () => fn(a)) });
    }
    log[label] = { seconds: Math.round((Date.now() - t0) / 100) / 10, left, results: out };
  };

  // PR 카드와 일반 투고로 두 번 저장된 게시물 합치기 (ig_insights_v4.sql 실행 전이면 오류만 기록하고 계속)
  const mg = await admin.rpc("ccos_merge_ig_duplicates");
  log.merge = mg.error ? { error: mg.error.message } : mg.data;
  if (dbReady) log.screenshots = await syncScreenshotRequests(admin, accts);
  const ms = await collectMilestones(admin, connected, deadline);
  log.milestones = ms;
  if ("rateLimited" in ms && ms.rateLimited) stopAll = true;

  const got = new Map<string, Set<string>>(); // 오늘 이미 받은 게시물 → 정기 수집에서 다시 받지 않음
  await step("recent", oldestFirst(live, "last_recent_at"), async (a) => {
    const { got: g, ...r } = await collectRecent(admin, a, deadline, v4Ready);
    got.set(a.creator_id, g); return r;
  });
  if (v4Ready) await step("daily", oldestFirst(live, "last_daily_at"), (a) => collectDaily(admin, a, deadline));
  const month = prevMonth();
  if (dbReady) {
    await step("monthly", live.filter((x) => x.last_account_month !== month), (a) => collectMonthly(admin, a, month));
    const early = await earlyMonths(admin, month); // 월간 값만 한 번 더 (팔로워 구성은 다시 받지 않음)
    await step("monthlyAgain", live.filter((x) => early.has(x.creator_id)), (a) => saveMonth(admin, a, month, { old: early.get(a.creator_id) }));
  }
  // 정기 수집: 가장 최근 1일/16일 이후 아직 안 한 CC
  const periodStart = latestPeriodStart();
  await step("periodic", live.filter((a) => dbReady
    ? !a.last_periodic_at || Date.parse(a.last_periodic_at) < periodStart
    : [1, 16].includes(+jstToday().slice(8, 10))), // SQL 전: 날짜로만 판단
  (a) => collectPeriodic(admin, a, { deadline, skip: got.get(a.creator_id) }));
  // 과거분: 남은 시간 동안, CC마다 나눠서. 6/1까지의 아카이빙은 이 작업이 끝난 뒤 별도 자동 작업(./archive.ts)이 함
  if (dbReady) await step("backfill", live.filter((x) => !x.backfill_done_at), (a) => backfillCreator(admin, a, Math.min(deadline, Date.now() + 60_000)), 20000);
  if (v4Ready) await step("dailyBackfill", live.filter((x) => !x.daily_backfill_done), (a) => backfillDaily(admin, a, Math.min(deadline, Date.now() + 30_000)), 10000);

  log.rateLimited = stopAll; // 한도에 걸린 날은 과거분 작업도 쉼
  log.unsupportedMetrics = unsupportedMetrics();
  log.seconds = Math.round((Date.now() - startedAt.getTime()) / 1000);
  if (run?.data) {
    const w = await admin.from("ig_collect_runs").update({ finished_at: new Date().toISOString(), log: JSON.parse(JSON.stringify(log, (_, v) => (typeof v === "string" ? scrubTokens(v) : v))) }).eq("id", run.data.id);
    if (w.error) console.error("[ig 수집] 실행 기록", w.error.message);
  }
  return log;
}
