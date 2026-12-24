import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchProfile, igGet } from "@/lib/ingest/meta";
import { listMedia, fetchMediaMetrics, fetchAccountMonth, fetchDemographics, type MediaMetrics } from "./insights";
import { upsertReelsToContents, parseAudience, parseTopBreakdown } from "./sync";
import { recordSuccess, recordFailure, classifyError } from "./health";
import { elapsedDays, milestoneWindow, postedDay } from "./rules";

// 인사이트 수집 (매일 1회 자동 작업이 "그날 할 일"만 처리)
//  ① 정기: 매월 1일·16일(일본 시간) — 최근 60일 게시물 지표
//  ② 전략 PR·외부 PR(kind pr/deal): 게시 7~10일(D+7) · 30~33일(D+30)에 1회씩 → 별도 행(정오 시각)
//     기간을 놓친 게시물(연결이 늦은 경우 등)은 D+7/D+30으로 부르지 않고 is_late 로 표시
//  ③ 매월 1일: 지난달 계정 지표 + 팔로워 구성
//  ④ 과거분 채우기: 계약일 이후 아직 지표가 없는 게시물 (backfill_done_at 비어 있는 CC를 1명씩)
//  ⑤ 스크린샷 요청: 연결 안 된 CC의 전략 PR 게시물 D+7에 1회 (21일째 자동 종료)
// 못 끝낸 일은 진행 기록(last_periodic_at 등)을 보고 다음 날 이어서 함.
//
// ⚠️ discovery(회사 계정 공개 데이터)와 같은 행(content_id, captured_at 00:00)을 함께 씀.
//    → 값이 없는(null) 지표는 아예 보내지 않음 = 서로의 값을 null로 덮지 않음.
//    → D+7/D+30은 같은 날 12:00 시각의 별도 행이라 discovery가 건드리지 않음.

const DAY = 86400000;
export const CONNECTED = ["active", "error", "expiring"];
const DEFAULT_SINCE = "2026-09-01"; // 계약일이 비어 있을 때 과거분 시작일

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
};
const NEW_COLS = "creator_id, token, ig_user_id, status, expires_at, fail_count, last_error_at, backfill_done_at, last_periodic_at, last_account_month";
const OLD_COLS = "creator_id, token, ig_user_id, status, expires_at";

/** 연결 계정 목록. dbReady=false면 PR② SQL 실행 전(진행 기록 칸 없음) */
export async function loadAccounts(admin: SupabaseClient, creatorId?: string): Promise<{ accts: Acct[]; dbReady: boolean }> {
  const run = (cols: string) => { let q = admin.from("ig_accounts").select(cols); if (creatorId) q = q.eq("creator_id", creatorId); return q; };
  const full = await run(NEW_COLS);
  if (!full.error) return { accts: (full.data ?? []) as unknown as Acct[], dbReady: true };
  const old = await run(OLD_COLS);
  return { accts: (old.data ?? []) as unknown as Acct[], dbReady: false };
}

async function patchAcct(admin: SupabaseClient, creatorId: string, patch: Record<string, unknown>) {
  await admin.from("ig_accounts").update(patch).eq("creator_id", creatorId); // 칸이 없으면(SQL 전) 조용히 실패 → 다음에 다시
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
  if (extra.is_late) { errors.push(`지표 저장: ${error.message}`); return false; } // 늦음 표시를 못 남기면 저장하지 않음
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

// ── ① 정기 수집 (CC 1명): 최근 sinceDays일 게시물 ──
export async function collectPeriodic(admin: SupabaseClient, a: Acct, opts: { sinceDays?: number; deadline?: number } = {}) {
  const followers = await saveFollowers(admin, a.creator_id, a.token);
  await recordSuccess(admin, a.creator_id, { last_synced_at: new Date().toISOString() });
  const media = await listMedia(a.token, { since: daysAgo(opts.sinceDays ?? 60) });
  const idByMedia = await upsertReelsToContents(admin, a.creator_id, media);
  const capturedAt = `${utcToday()}T00:00:00Z`;
  let metrics = 0, complete = true;
  for (const m of media) {
    if (opts.deadline && Date.now() > opts.deadline) { complete = false; break; }
    const cid = idByMedia.get(m.igMediaId);
    if (!cid) continue;
    try {
      const v = await fetchMediaMetrics(a.token, m);
      if (await writeMetrics(admin, cid, capturedAt, v, { milestone: "periodic" })) metrics++;
    } catch (e) {
      const k = classifyError(e);
      if (k === "token_invalid" || k === "rate_limit") throw e;
      // 게시물 단위 오류(인사이트 미지원 등)는 그 게시물만 건너뜀
    }
  }
  if (complete) await patchAcct(admin, a.creator_id, { last_periodic_at: new Date().toISOString() });
  return { followers, contents: media.length, metrics, complete };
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

// ── ③ 계정 지표(지난달) + 팔로워 구성 (CC 1명) ──
export async function collectMonthly(admin: SupabaseClient, a: Acct, month = prevMonth()) {
  const m = await fetchAccountMonth(a.token, a.ig_user_id ?? "", month);
  const row: Record<string, unknown> = { creator_id: a.creator_id, date: `${month}-01`, metrics_month: month, account_raw: { ...m.raw, errors: m.errors } };
  for (const k of ["reach", "reach_followers", "reach_non_followers", "views", "accounts_engaged", "total_interactions", "follows", "unfollows", "profile_links_taps"] as const) {
    if (m[k] != null) row[k] = m[k];
  }
  const w = await admin.from("creator_account_snapshots").upsert(row, { onConflict: "creator_id,date" });
  if (w.error) return { month, dbError: `월간 지표 저장: ${w.error.message}` }; // 완료로 기록하지 않음 → 다음 날 다시

  const d = await fetchDemographics(a.token, a.ig_user_id ?? "");
  const parsed = parseAudience(d.genderAge);
  const countries = parseTopBreakdown(d.country), cities = parseTopBreakdown(d.city);
  if (parsed || countries.length || cities.length) {
    const base = { creator_id: a.creator_id, date: utcToday(), female_pct: parsed?.female ?? null, ages: parsed?.ages ?? null, countries, cities, raw: d.genderAge };
    let s = await admin.from("audience_snapshots").upsert({ ...base, gender_unknown_pct: parsed?.unknown ?? null }, { onConflict: "creator_id,date" });
    if (s.error) s = await admin.from("audience_snapshots").upsert(base, { onConflict: "creator_id,date" }); // 미확인 칸이 없으면(SQL 전)
    if (s.error) d.errors.push(`저장: ${s.error.message}`);
  }
  // 실패 원인을 남김(성공하면 비움) — 조용히 삼키지 않음
  await patchAcct(admin, a.creator_id, d.errors.length
    ? { audience_error: d.errors.join(" / ").slice(0, 500), audience_error_at: new Date().toISOString(), last_account_month: month }
    : { audience_error: null, audience_error_at: null, last_account_month: month });
  return { month, accountErrors: m.errors, audienceErrors: d.errors };
}

// ── ④ 과거분 채우기 (CC 1명): 계약일 이후 게시물 중 아직 도달(reach) 지표가 없는 것만 ──
export async function backfillCreator(admin: SupabaseClient, a: Acct, deadline: number) {
  const { data: cr } = await admin.from("creators").select("contract_date").eq("id", a.creator_id).maybeSingle();
  const since = (cr?.contract_date as string | null)?.slice(0, 10) || DEFAULT_SINCE;
  const media = await listMedia(a.token, { since });
  const idByMedia = await upsertReelsToContents(admin, a.creator_id, media);
  const ids = media.map((m) => idByMedia.get(m.igMediaId)).filter(Boolean) as string[];
  const filled = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await admin.from("content_metric_snapshots").select("content_id").in("content_id", ids.slice(i, i + 100)).not("reach", "is", null);
    for (const r of data ?? []) filled.add(r.content_id as string);
  }
  const capturedAt = `${utcToday()}T00:00:00Z`;
  let added = 0, complete = true;
  for (const m of media) {
    const cid = idByMedia.get(m.igMediaId);
    if (!cid || filled.has(cid)) continue;
    if (Date.now() > deadline) { complete = false; break; }
    try {
      const v = await fetchMediaMetrics(a.token, m);
      if (await writeMetrics(admin, cid, capturedAt, v, { milestone: "periodic" })) added++;
    } catch (e) {
      if (classifyError(e) === "token_invalid" || classifyError(e) === "rate_limit") throw e;
      // 오래된 게시물 등 인사이트 미지원은 건너뜀
    }
  }
  if (complete) await patchAcct(admin, a.creator_id, { backfill_done_at: new Date().toISOString() });
  return { since, posts: media.length, alreadyHad: filled.size, added, complete };
}

// ── ⑤ 스크린샷 요청 만들기 / 기한 지난 요청 닫기 ──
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
  const { accts, dbReady } = await loadAccounts(admin);
  const live = accts.filter((a) => CONNECTED.includes(a.status) && a.token);
  const errors: { creatorId: string; step: string; kind: string }[] = [];
  const log: Record<string, unknown> = { dbReady, errors };
  let stopAll = false;
  // 한 CC 처리: 실패하면 상태 기록. 호출 한도 초과면 오늘은 여기서 멈춤.
  const guard = async (a: Acct, label: string, fn: () => Promise<unknown>) => {
    try { return await fn(); }
    catch (e) {
      const kind = await recordFailure(admin, a, e);
      errors.push({ creatorId: a.creator_id, step: label, kind });
      if (kind === "rate_limit") stopAll = true;
      if (kind === "token_invalid") a.status = "disconnected";
      return null;
    }
  };

  // PR 카드와 일반 투고로 두 번 저장된 게시물 합치기 (ig_insights_v4.sql 실행 전이면 오류만 기록하고 계속)
  const mg = await admin.rpc("ccos_merge_ig_duplicates");
  log.merge = mg.error ? { error: mg.error.message } : mg.data;
  if (dbReady) log.screenshots = await syncScreenshotRequests(admin, accts);
  const ms = await collectMilestones(admin, live, deadline);
  log.milestones = ms;
  if ("rateLimited" in ms && ms.rateLimited) stopAll = true;

  // 정기 수집: 가장 최근 1일/16일 이후 아직 안 한 CC
  const periodStart = latestPeriodStart();
  const periodicDue = live.filter((a) => dbReady
    ? !a.last_periodic_at || Date.parse(a.last_periodic_at) < periodStart
    : [1, 16].includes(+jstToday().slice(8, 10))); // SQL 전: 날짜로만 판단
  const periodic = [];
  for (const a of periodicDue) {
    if (stopAll || Date.now() > deadline) break;
    if (!CONNECTED.includes(a.status)) continue;
    periodic.push({ creatorId: a.creator_id, r: await guard(a, "periodic", () => collectPeriodic(admin, a, { deadline })) });
  }
  log.periodic = periodic;

  if (dbReady) {
    // 지난달 계정 지표·팔로워 구성: 아직 안 받은 CC
    const month = prevMonth();
    const monthly = [];
    for (const a of live.filter((x) => x.last_account_month !== month)) {
      if (stopAll || Date.now() > deadline) break;
      if (!CONNECTED.includes(a.status)) continue;
      monthly.push({ creatorId: a.creator_id, r: await guard(a, "monthly", () => collectMonthly(admin, a, month)) });
    }
    log.monthly = monthly;
    // 과거분 채우기: 남은 시간 동안 1명씩
    const backfill = [];
    for (const a of live.filter((x) => !x.backfill_done_at)) {
      if (stopAll || Date.now() > deadline - 20000) break;
      if (!CONNECTED.includes(a.status)) continue;
      backfill.push({ creatorId: a.creator_id, r: await guard(a, "backfill", () => backfillCreator(admin, a, deadline)) });
    }
    log.backfill = backfill;
  }
  return log;
}
