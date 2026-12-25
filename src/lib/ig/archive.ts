import type { SupabaseClient } from "@supabase/supabase-js";
import { ARCHIVE_COLS, CONNECTED, collectDay, jstToday, patchAcct, prevMonth, saveMonth, utcToday, writeMetrics, type Acct } from "./collect";
import { classifyError, errText, recordFailure } from "./health";
import { runClosings } from "@/lib/insights/closing";
import { runThumbs } from "./thumbs";
import { fetchMediaMetrics, listMedia, type MediaItem } from "./insights";
import { addDays, archiveScope, ARCHIVE_SOURCE, diffDays, isoTime, isSettled, jstDay, monthEnd, scrubTokens, zeroRuns, type ArchiveScope } from "./rules";

// 과거 데이터 채우기 (요청서 ⑨-1): 2026-06-01(계약일이 더 빠르면 계약일)부터. 매일 수집이 끝난 뒤 따로 도는 자동 작업.
// - 있는 값은 건드리지 않고 없는 것만 받음 → 언제 멈춰도 다음 날 이어짐
// - CC마다 조금씩 돌아가며 받음. 호출 한도에 걸리면 그날은 멈춤
// - 계약이 끝난 CC도 연동이 살아 있으면 종료일까지 받음. 종료일 뒤는 받지 않음
// ⚠ 정산·평가 숫자를 바꾸지 않기 위한 규칙:
//   · 지금 조회하면 「지금까지의 누적값」이 옴 → source='archive' 로만 저장. D+7·D+30·정기 값으로 저장하지 않음
//   · PR 카드(상태·투고일·링크)는 고치지 않음. 새로 찾은 게시물은 일반 투고로만 추가하고 from_archive 표시
//   · 팔로워 수와 팔로워 구성은 저장하지 않음 (과거 값을 받을 수 없음)

const RECENT_DAYS = 60; // 계약 중인 CC의 최근 60일 게시물은 정기 수집이 받음
const SLICE_MS = 12_000;
type Row = Record<string, unknown>;

async function readAll(make: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make(from, from + 999);
    if (error) throw new Error("DB: " + error.message);
    out.push(...((data ?? []) as Row[]));
    if (((data ?? []) as Row[]).length < 1000) return out;
  }
}

/** 연결 계정. ready=false면 insights_archive.sql 실행 전 */
export async function loadArchiveAccounts(admin: SupabaseClient, creatorId?: string): Promise<{ ready: boolean; accts: Acct[] }> {
  let q = admin.from("ig_accounts").select(ARCHIVE_COLS);
  if (creatorId) q = q.eq("creator_id", creatorId);
  const { data, error } = await q;
  return error ? { ready: false, accts: [] } : { ready: true, accts: (data ?? []) as unknown as Acct[] };
}
async function loadScopes(admin: SupabaseClient, creatorId?: string): Promise<Map<string, ArchiveScope | null>> {
  const rows = await readAll((a, b) => { const q = admin.from("creators").select("id, contract_date, contract_state, contract_ended_on, contract_end"); return (creatorId ? q.eq("id", creatorId) : q).order("id").range(a, b); });
  return new Map(rows.map((c) => [String(c.id), archiveScope(c, jstToday())]));
}

// ── 일별 지표: 아직 확정된 값이 없는 날만 ──
const dailyRows = (admin: SupabaseClient, id: string, s: ArchiveScope) => readAll((a, b) => admin.from("creator_daily_metrics")
  .select("date, captured_at, follows, unfollows, reach, views, accounts_engaged, total_interactions").eq("creator_id", id).gte("date", s.since).lte("date", s.lastDay).order("date").range(a, b));
/** 받아야 할 날 (최근 날짜부터) */
export function missingDays(s: ArchiveScope, rows: { date?: unknown; captured_at?: unknown }[], empty: string[]): string[] {
  const have = new Set(rows.filter((r) => isSettled(String(r.date).slice(0, 10), r.captured_at)).map((r) => String(r.date).slice(0, 10)));
  for (const d of empty) have.add(String(d).slice(0, 10));
  return Array.from({ length: Math.max(0, diffDays(s.since, s.lastDay) + 1) }, (_, i) => addDays(s.lastDay, -i)).filter((d) => !have.has(d));
}

// ── 월간 성과: 없는 달과, 확정되기 전에 받은 달만 ──
/** 받을 수 있는 달. 시작일이 달 중간이면 그 달은 뺌. 계약 중이면 지난달은 매일 수집이 받으므로 뺌 */
export function archiveMonths(s: ArchiveScope, lastMonth: string): { month: string; lastDay?: string }[] {
  const out: { month: string; lastDay?: string }[] = [];
  let first = s.since.slice(0, 7) + "-01";
  if (first < s.since) first = addDays(first, 32).slice(0, 7) + "-01";
  for (; ; first = addDays(first, 32).slice(0, 7) + "-01") {
    const month = first.slice(0, 7), end = monthEnd(month);
    if (s.until ? first > s.until : month >= lastMonth) return out;
    const lastDay = s.until && s.until < end ? s.until : end;
    if (lastDay > s.lastDay) return out; // 아직 확정되지 않은 달
    out.push({ month, ...(lastDay < end ? { lastDay } : {}) });
  }
}
/** 아직 받아야 할 달: 없는 달, 확정되기 전에 받은 달(계약이 막 끝난 CC 등), 계약 종료일이 바뀌어 덮는 기간이 달라진 달. old: 이미 저장된 값 */
async function monthsTodo(admin: SupabaseClient, id: string, s: ArchiveScope): Promise<{ month: string; lastDay?: string; old?: Row }[]> {
  const last = prevMonth(), cols = "metrics_month, reach, views, accounts_engaged, until:account_raw->>until";
  const read = (c: string) => readAll((a, b) => admin.from("creator_account_snapshots").select(c).eq("creator_id", id).not("metrics_month", "is", null).order("metrics_month").range(a, b));
  let timed = true;
  const rows = await read(cols + ", metrics_captured_at").catch(() => { timed = false; return read(cols); }); // 받은 시각 칸이 없으면(insights_closing_v2.sql 실행 전) 예전처럼 없는 달만
  const have = new Map(rows.map((r) => [String(r.metrics_month), r]));
  return archiveMonths(s, last).flatMap((x) => {
    const old = have.get(x.month), at = old?.metrics_captured_at;
    // 받은 시각이 없는 예전 달은 확정된 뒤에 소급해서 받은 값
    const settled = at ? isSettled(x.lastDay ?? monthEnd(x.month), at) : x.month !== last;
    return old && (!timed || (settled && (old.until ?? undefined) === x.lastDay)) ? [] : [{ ...x, old }];
  });
}
async function fillMonths(admin: SupabaseClient, a: Acct, s: ArchiveScope, deadline: number): Promise<{ added: number; complete: boolean }> {
  let added = 0;
  for (const { month, lastDay, old } of await monthsTodo(admin, a.creator_id, s)) {
    if (Date.now() > deadline) return { added, complete: false };
    const r = await saveMonth(admin, a, month, { lastDay, old, extra: old ? {} : { metrics_source: ARCHIVE_SOURCE } }); // 매일 수집이 받은 달에는 소급 표시를 붙이지 않음 (평가가 쓰던 값이 빠지지 않게)
    if (r.dbError) throw new Error("DB: " + r.dbError);
    added++;
  }
  return { added, complete: true };
}

// ── 게시물 ──
const codeOf = (u: unknown) => String(u ?? "").match(/instagram\.com\/(?:share\/)?(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i)?.[1] ?? "";
type Known = { id: string; kind: string; status: string; ig_media_id: string | null; permalink: string | null };
/** 게시물 → DB 행. PR 카드가 링크로만 등록돼 있으면 그 카드에 지표만 붙임 (카드 내용은 고치지 않음) */
async function matchPosts(admin: SupabaseClient, creatorId: string) {
  const rows = (await readAll((a, b) => admin.from("contents").select("id, kind, status, ig_media_id, permalink").eq("creator_id", creatorId).order("id").range(a, b))) as unknown as Known[];
  const byMedia = new Map(rows.filter((r) => r.ig_media_id).map((r) => [String(r.ig_media_id), r.id])), byCode = new Map<string, string>();
  for (const r of rows) if (r.kind !== "own" && r.status !== "canceled" && !r.ig_media_id && codeOf(r.permalink)) byCode.set(codeOf(r.permalink), r.id);
  return (m: MediaItem) => byMedia.get(m.igMediaId) ?? byCode.get(codeOf(m.permalink));
}
async function fillPosts(admin: SupabaseClient, a: Acct, s: ArchiveScope, deadline: number, cache: Map<string, MediaItem[]>): Promise<{ added: number; complete: boolean; errors: string[] }> {
  const errors: string[] = [];
  if (!s.until && !a.backfill_done_at) return { added: 0, complete: false, errors }; // 계약 중이면 기존 과거분(계약일 이후)이 먼저
  if (!cache.has(a.creator_id)) cache.set(a.creator_id, await listMedia(a.token, { since: s.since, max: 3000, strict: true }));
  const edge = s.until ?? addDays(jstToday(), -RECENT_DAYS - 1);
  const media = cache.get(a.creator_id)!.filter((m) => m.publishedAt && m.publishedAt <= edge);
  let find = await matchPosts(admin, a.creator_id);
  const fresh = media.filter((m) => !find(m)).map((m) => ({
    creator_id: a.creator_id, ig_media_id: m.igMediaId, permalink: m.permalink, caption: m.caption, product: (m.caption || "인스타 콘텐츠").split("\n")[0].slice(0, 60),
    kind: "own", status: "uploaded", match_source: "auto", video_status: "ready", thumbnail_url: m.thumbnailUrl || "", published_at: m.publishedAt, posted_at: isoTime(m.timestamp), from_archive: true,
  }));
  if (fresh.length) {
    const { error } = await admin.from("contents").upsert(fresh, { onConflict: "ig_media_id", ignoreDuplicates: true });
    if (error) throw new Error("DB: " + error.message);
    find = await matchPosts(admin, a.creator_id);
  }
  const ids = [...new Set(media.flatMap((m) => find(m) ?? []))], filled = new Set<string>();
  for (let i = 0; i < ids.length; i += 50) for (const r of await readAll((x, y) => admin.from("content_metric_snapshots").select("content_id").in("content_id", ids.slice(i, i + 50)).not("reach", "is", null).order("content_id").range(x, y))) filled.add(String(r.content_id));
  const capturedAt = `${utcToday()}T06:00:00Z`; // 매일 수집(00시)·D+7(12시) 행과 겹치지 않는 시각
  let added = 0;
  for (const m of media) {
    const id = find(m);
    if (!id || filled.has(id)) continue;
    if (Date.now() > deadline) return { added, complete: false, errors };
    try {
      if (await writeMetrics(admin, id, capturedAt, await fetchMediaMetrics(a.token, m), { source: ARCHIVE_SOURCE }, errors)) added++;
      filled.add(id);
    } catch (e) {
      const k = classifyError(e);
      if (k !== "unknown" && k !== "permission") throw e;
      // 그 게시물만 인사이트를 주지 않는 경우는 건너뜀
    }
  }
  return { added, complete: !errors.length, errors };
}

export type ArchiveResult = { done: boolean; days: number; posts: number; months: number; left: number; stuck?: boolean; errors: string[] };
/** CC 1명을 deadline까지. 월간 → 게시물 → 일별(최근 날짜부터) */
export async function archiveCreator(admin: SupabaseClient, a: Acct, s: ArchiveScope, deadline: number, cache = new Map<string, MediaItem[]>()): Promise<ArchiveResult> {
  const months = await fillMonths(admin, a, s, deadline);
  const postsDone = !!a.archive_posts_at && !!a.archive_since && a.archive_since <= s.since && (a.archive_until ?? null) === s.until
    && (!s.until || jstDay(a.archive_posts_at)! > s.until); // 계약이 끝난 CC는 종료일이 지난 뒤에 한 번 더 확인 (마지막 날 올린 게시물)
  const posts = postsDone ? { added: 0, complete: true, errors: [] } : await fillPosts(admin, a, s, deadline, cache);
  if (!postsDone && posts.complete) a.archive_posts_at = new Date().toISOString();
  const empty = [...(a.archive_empty ?? [])], errors = new Set(posts.errors);
  const todo = missingDays(s, await dailyRows(admin, a.creator_id, s), empty);
  let days = 0, i = 0, dbError = false;
  try {
    for (; i < todo.length && Date.now() <= deadline; i++) {
      const r = await collectDay(admin, a, todo[i]);
      r.errors.forEach((e) => errors.add(e));
      if (r.dbError) { errors.add("일별 지표 저장: " + r.dbError); dbError = true; break; }
      if (r.empty) empty.push(todo[i]); else days++;
    }
  } finally { // 한도에 걸려 멈춰도 여기까지는 기록
    const left = todo.length - i;
    Object.assign(a, { archive_since: s.since, archive_until: s.until, archive_empty: empty, archive_date: left ? (i ? todo[i - 1] : a.archive_date ?? null) : s.since,
      archive_done: !left && months.complete && posts.complete, archive_last_at: new Date().toISOString() });
    await patchAcct(admin, a.creator_id, { archive_since: a.archive_since, archive_until: a.archive_until, archive_empty: empty, archive_date: a.archive_date, archive_done: a.archive_done,
      archive_posts_at: a.archive_posts_at ?? null, archive_last_at: a.archive_last_at, archive_error: errors.size ? [...errors].join(" / ").slice(0, 300) : null });
  }
  // 시간이 남았는데도 더 받을 것이 없으면(기존 과거분 대기 등) 오늘은 다시 줄 세우지 않음
  const moved = days + posts.added + months.added > 0 || i > 0;
  return { done: !!a.archive_done, days, posts: posts.added, months: months.added, left: todo.length - i, errors: [...errors].slice(0, 5), ...(dbError || (!a.archive_done && !moved && Date.now() <= deadline) ? { stuck: true } : {}) };
}

/** 여러 CC를 조금씩 돌아가며. 오래 밀린 CC부터 */
export async function runArchive(admin: SupabaseClient, deadline: number, sliceMs = SLICE_MS) {
  const { ready, accts } = await loadArchiveAccounts(admin);
  if (!ready) return { ready };
  const scopes = await loadScopes(admin), cache = new Map<string, MediaItem[]>();
  const queue = accts.filter((a) => CONNECTED.includes(a.status) && a.token && scopes.get(a.creator_id))
    .sort((x, y) => (Date.parse(x.archive_last_at ?? "") || 0) - (Date.parse(y.archive_last_at ?? "") || 0));
  const total = new Map<string, Row>();
  let rateLimited = false;
  while (queue.length && !rateLimited && Date.now() < deadline) {
    const a = queue.shift()!, prev = total.get(a.creator_id) ?? { creatorId: a.creator_id, days: 0, posts: 0, months: 0 };
    total.set(a.creator_id, prev);
    try {
      const r = await archiveCreator(admin, a, scopes.get(a.creator_id)!, Math.min(deadline, Date.now() + sliceMs), cache);
      Object.assign(prev, { days: Number(prev.days) + r.days, posts: Number(prev.posts) + r.posts, months: Number(prev.months) + r.months, left: r.left, done: r.done, errors: r.errors });
      if (!r.done && !r.stuck) queue.push(a);
    } catch (e) {
      const kind = classifyError(e);
      prev.error = errText(kind, e);
      if (kind === "rate_limit") rateLimited = true; // 오늘은 여기까지. 연결 상태는 바꾸지 않음
      else if (kind === "token_invalid") await recordFailure(admin, a, e);
      await patchAcct(admin, a.creator_id, { archive_error: prev.error, archive_last_at: new Date().toISOString() });
    }
  }
  return { ready, rateLimited, waiting: queue.length, results: [...total.values()] };
}

/** 자동 작업: 오늘 매일 수집이 끝났고 호출 한도에 걸리지 않았을 때만 */
export async function dailyFinished(admin: SupabaseClient, now = Date.now()): Promise<string | null> {
  const { data, error } = await admin.from("ig_collect_runs").select("started_at, finished_at, log").eq("job", "daily").order("started_at", { ascending: false }).limit(1);
  if (error) return "실행 기록을 읽지 못함";
  const last = (data ?? [])[0];
  if (!last || now - Date.parse(last.started_at) > 12 * 3600_000) return "오늘 매일 수집이 아직 없음";
  if (!last.finished_at) return "매일 수집이 끝나지 않음";
  return (last.log as { rateLimited?: boolean } | null)?.rateLimited ? LIMITED : null;
}

// ── 화면용 진행 상황 ──
export type ArchiveProgress = { state: "not_ready" | "no_link" | "no_end" | "ok"; since?: string; until?: string | null; lastDay?: string; reached?: string | null; have?: number; left?: number; empty?: number; check?: [string, string][]; posts?: boolean; monthsLeft?: string[]; done?: boolean; lastAt?: string | null };
export async function archiveProgress(admin: SupabaseClient, creatorId: string): Promise<ArchiveProgress> {
  const { ready, accts } = await loadArchiveAccounts(admin, creatorId);
  if (!ready) return { state: "not_ready" };
  const a = accts[0], s = (await loadScopes(admin, creatorId)).get(creatorId);
  if (!a?.token || !CONNECTED.includes(a.status)) return { state: "no_link" };
  if (!s) return { state: "no_end" };
  const rows = await dailyRows(admin, creatorId, s), empty = a.archive_empty ?? [], left = missingDays(s, rows, empty);
  return {
    state: "ok", since: s.since, until: s.until, lastDay: s.lastDay, reached: left.length ? (left[0] < s.lastDay ? addDays(left[0], 1) : null) : s.since, have: rows.length, left: left.length, empty: empty.length,
    check: zeroRuns(rows as { date: string }[]), posts: !!a.archive_posts_at && (a.archive_since ?? "9") <= s.since,
    monthsLeft: (await monthsTodo(admin, creatorId, s)).map((m) => m.month), done: !!a.archive_done, lastAt: a.archive_last_at ?? null,
  };
}

/** 운영진이 CC 1명을 직접 이어서 받기. 남은 날이 없으면 값이 없던 날을 다시 물어봄 */
export async function archiveOne(admin: SupabaseClient, creatorId: string, deadline: number): Promise<ArchiveResult | { error: string }> {
  const { ready, accts } = await loadArchiveAccounts(admin, creatorId), a = accts[0];
  if (!ready) return { error: "DB 준비 필요: supabase/insights_archive.sql 을 실행해 주세요" };
  if (!a?.token || !CONNECTED.includes(a.status)) return { error: "받을 수 없음: 인스타 연동이 없습니다" };
  const s = (await loadScopes(admin, creatorId)).get(creatorId);
  if (!s) return { error: "받을 수 없음: 계약 종료일이 비어 있습니다" };
  if (a.archive_done) a.archive_empty = [];
  return archiveCreator(admin, a, s, deadline);
}

const LIMITED = "오늘 호출 한도에 걸림";
/** 자동 작업 본체 (실행 기록 포함). 썸네일 보관 → 과거분 → 월 마감. 하나가 실패해도 나머지는 계속 */
export async function archiveJob(admin: SupabaseClient, deadline: number) {
  const startedAt = new Date().toISOString();
  const wait = await dailyFinished(admin);
  const safe = (p: Promise<Row>) => p.catch((e): Row => ({ error: scrubTokens((e as Error).message) }));
  const thumbs = await safe(runThumbs(admin, Math.min(deadline, Date.now() + 60_000), !wait)), limited = thumbs.rateLimited ? LIMITED : wait;
  const log: Row = { thumbs, archive: limited ? { skipped: limited } : await safe(runArchive(admin, deadline - 30_000)) };
  log.closings = wait && wait !== LIMITED ? { skipped: wait } : await safe(runClosings(admin)); // 매일 수집이 끝난 뒤에만
  const w = await admin.from("ig_collect_runs").insert({ job: "archive", started_at: startedAt, finished_at: new Date().toISOString(), log });
  if (w.error) console.error("[과거분] 실행 기록", w.error.message);
  return log;
}
