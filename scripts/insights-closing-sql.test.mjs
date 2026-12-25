// SQL 테스트 (요청서 ⑩-A) — 운영 DB가 아니라 이 PC 메모리 안의 임시 Postgres에서 실행.
// 준비: 아무 폴더에서 npm i @electric-sql/pglite 후 PGLITE_DIR=그 폴더 로 실행. 없으면 건너뜀(저장소에 패키지를 추가하지 않기 위해).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
let PGlite = null;
try { PGlite = createRequire(path.join(process.env.PGLITE_DIR || process.cwd(), "x.js"))("@electric-sql/pglite").PGlite; } catch { /* 없음 */ }
const skip = PGlite ? false : "PGLITE_DIR 미설정";
const read = (f) => fs.readFileSync(new URL(`../supabase/${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const sql = read("insights_closing_v2.sql"), uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
let db;
const rows = async (q, p) => (await db.query(q, p)).rows, one = async (q, p) => (await rows(q, p))[0];

// 지금 운영 DB와 같은 상태(v4 + 아카이브 실행 완료, 정산 세션이 마감 저장을 꺼 둠)를 만든 뒤 새 파일을 두 번 실행
before(async () => {
  if (skip) return;
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create type content_status as enum ('planned','uploaded','canceled'); create type content_kind as enum ('pr','own','deal');
    create table creators (id uuid primary key, code text, name text, user_id uuid);
    create table contents (id uuid primary key, creator_id uuid not null references creators, deal_id uuid, ig_media_id text unique, permalink text, thumbnail_url text, product text, kind content_kind not null, published_at timestamptz, status content_status not null default 'planned', year_month text, brand_id uuid);
    create table deals (id uuid primary key default gen_random_uuid(), content_id uuid references contents);
    create table secondary_usage_requests (id uuid primary key default gen_random_uuid(), content_id uuid references contents);
    create table content_insight_requests (content_id uuid primary key references contents);
    create table content_metric_snapshots (id uuid primary key default gen_random_uuid(), content_id uuid not null references contents on delete cascade, captured_at timestamptz not null,
      views int, reach int, likes int, comments int, saved int, shares int, follows int, avg_watch_time numeric, milestone text, source text, reposts int, skip_rate numeric, profile_visits int, unique (content_id, captured_at));
    create table audience_snapshots (id uuid primary key default gen_random_uuid(), creator_id uuid, date date);
    create table ig_accounts (creator_id uuid primary key, status text);
    create table creator_account_snapshots (creator_id uuid references creators, date date, followers int, metrics_month text, reach int, primary key (creator_id, date));
    create function is_admin() returns boolean language sql stable as $$ select false $$; create function my_creator_id() returns uuid language sql stable as $$ select null::uuid $$;
    grant usage on schema public to anon, authenticated, service_role; alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create schema storage; create table storage.buckets (id text primary key, name text, public boolean);
    insert into creators values ('${uid(1)}', 'CC001', 'a', null), ('${uid(2)}', 'CC002', 'b', null);
    insert into creator_account_snapshots values ('${uid(1)}', '2026-11-01', null, '2026-11', 5), ('${uid(2)}', '2026-11-01', 90, '2026-11', 6), ('${uid(1)}', '2026-10-01', null, '2026-10', 7), ('${uid(1)}', '2026-11-20', 100, null, null);`);
  await db.exec(read("ig_insights_v4.sql")); await db.exec(read("insights_archive.sql"));
  await db.query("insert into creator_month_closings (creator_id, month, posts, views) values ($1, '2026-10', 3, 44)", [uid(1)]);
  await db.exec("revoke insert on creator_month_closings from service_role");
  await db.exec(sql);
  await db.query("update creator_account_snapshots set metrics_captured_at = '2026-12-20T00:00:00Z' where creator_id = $1 and metrics_month = '2026-11'", [uid(2)]);
  await db.exec(sql); // 두 번 실행해도 안전
});

test("SQL: 칸 추가, 함수 교체, 11월 행의 받은 시각 채우기만 함 (DROP/DELETE 없음)", () => {
  const code = sql.replace(/--.*$/gm, ""), list = code.replace(/\$\$[\s\S]*?\$\$/g, "$$").split(";").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
  assert.doesNotMatch(code, /\bdrop\b|\bdelete\s+from\b|\btruncate\b/i);
  const allowed = [/^alter table public\.(creator_month_closings|creator_account_snapshots) add column if not exists \w+ (int|timestamptz)$/, /^create or replace function public\.(ccos_merge_ig_duplicates\(\)|ccos_unmerge_ig_duplicate\(p_own uuid\)) /, /^(revoke all|grant execute) on function public\.ccos_(merge_ig_duplicates\(\)|unmerge_ig_duplicate\(uuid\)) /, /^notify pgrst, 'reload schema'$/];
  assert.deepEqual(list.filter((s) => !allowed.some((r) => r.test(s))), ["update public.creator_account_snapshots set metrics_captured_at = '2026-12-15T00:00:00+09:00' where metrics_month = '2026-11' and metrics_captured_at is null"]);
});
test("SQL: 받은 시각은 11월 행의 빈칸만 채움. 이미 있는 시각과 다른 달·다른 칸은 그대로", { skip }, async () => {
  assert.deepEqual((await rows("select creator_id, date::text d, followers, reach, metrics_captured_at at from creator_account_snapshots order by 2, 1")).map((r) => [r.creator_id, r.d, r.followers, r.reach, r.at?.toISOString() ?? null]), [
    [uid(1), "2026-10-01", null, 7, null], [uid(1), "2026-11-01", null, 5, "2026-12-14T15:00:00.000Z"], [uid(2), "2026-11-01", 90, 6, "2026-12-20T00:00:00.000Z"], [uid(1), "2026-11-20", 100, null, null]]);
});
test("SQL: 꺼 둔 마감 저장 권한은 그대로. 이미 저장된 기록도 그대로. 권한을 다시 켜면 새 칸까지 저장되고 수정은 계속 막힘", { skip }, async () => {
  const can = async (p) => (await one("select has_table_privilege('service_role', 'creator_month_closings', $1) ok", [p])).ok;
  assert.deepEqual([await can("INSERT"), await can("SELECT")], [false, true]);
  assert.deepEqual(await rows("select posts, views, views_days, reach_days, follows, unfollows from creator_month_closings"), [{ posts: 3, views: 44, views_days: null, reach_days: null, follows: null, unfollows: null }]);
  const put = () => db.query("insert into creator_month_closings (creator_id, month, posts, views, views_days, reach, reach_days, follows, unfollows) values ($1, '2026-12', 1, 3100, 31, 700, 30, 186, 62)", [uid(1)]);
  await db.exec("set role service_role"); await assert.rejects(put(), /permission denied/); await db.exec("reset role");
  await db.exec("grant insert on creator_month_closings to service_role; set role service_role"); await put(); await assert.rejects(db.exec("update creator_month_closings set views_days = 1"), /바꾸거나 지울 수 없습니다/); await db.exec("reset role");
  assert.deepEqual(await one("select views_days, reach_days, follows, unfollows from creator_month_closings where month = '2026-12'"), { views_days: 31, reach_days: 30, follows: 186, unfollows: 62 });
});

// n: 카드 번호(10의 자리), PR 카드 n0 + 일반 투고 n1
const T1 = "2026-12-05T00:00:00Z", T2 = "2026-12-05T10:20:00Z";
async function pair(n, pr = {}, own = {}) {
  const add = (id, o) => db.query("insert into contents (id, creator_id, kind, status, ig_media_id, permalink, product, published_at, posted_at, thumbnail_url, year_month) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'t','2026-11')", [uid(id), uid(1), o.kind, o.status, o.media ?? null, `https://www.instagram.com/reel/C${n}/`, "p" + id, o.pub ?? null, o.at ?? null]);
  await add(n * 10, { kind: "pr", status: "planned", ...pr }); await add(n * 10 + 1, { kind: "own", status: "uploaded", media: "m" + n, pub: T1, at: T2, ...own });
}
const card = (n) => one("select * from contents where id = $1", [uid(n * 10)]), view = async (n) => { const c = await card(n); return [c.status, c.published_at?.toISOString().slice(0, 10) ?? null, c.posted_at?.toISOString() ?? null, c.ig_media_id]; };
const merge = async () => (await one("select ccos_merge_ig_duplicates() r")).r, undo = async (n) => (await one("select ccos_unmerge_ig_duplicate($1) r", [uid(n * 10 + 1)])).r;
const AT = new Date(T2).toISOString();

test("합치기: 「예정」 카드가 투고 완료로 바뀌고 투고일이 들어감. 되돌리면 합치기 전과 완전히 같음", { skip }, async () => {
  await pair(1); const was = await card(1), own = await one("select * from contents where id = $1", [uid(11)]);
  const r = await merge(); assert.deepEqual([r.merged.length, r.skipped, r.failed], [1, [], []]);
  assert.deepEqual(await view(1), ["uploaded", "2026-12-05", AT, "m1"]); const c = await card(1); assert.deepEqual([c.kind, c.product, c.year_month], ["pr", "p10", "2026-11"]);
  assert.deepEqual((await merge()).merged, []); assert.equal(await undo(1), "되돌림"); assert.deepEqual(await card(1), was);
  const { merged_info, ...back } = await one("select * from contents where id = $1", [uid(11)]), { merged_info: _, ...first } = own; assert.deepEqual(back, first); assert.equal(merged_info.keep_apart, true);
  assert.equal(await undo(1), "합친 기록이 없습니다"); assert.deepEqual((await merge()).merged, []); assert.deepEqual(await card(1), was); // 다시 합쳐지지 않음
});
test("합치기: 이미 있는 투고일, 이미 투고 완료인 카드, 취소된 카드는 건드리지 않음", { skip }, async () => {
  await pair(2, { pub: "2026-12-02T00:00:00Z" }); await pair(3, { status: "uploaded", pub: "2026-12-03T00:00:00Z", at: "2026-12-03T01:00:00Z" }); await pair(4, { status: "canceled" }); const gone = await card(4);
  const r = await merge(); assert.deepEqual(r.merged.map((x) => x.pr).sort(), [uid(20), uid(30)]);
  assert.deepEqual(await view(2), ["uploaded", "2026-12-02", AT, "m2"]); assert.deepEqual(await view(3), ["uploaded", "2026-12-03", "2026-12-03T01:00:00.000Z", "m3"]); assert.deepEqual(await card(4), gone);
  assert.deepEqual([await undo(2), await undo(3)], ["되돌림", "되돌림"]);
  assert.deepEqual(await view(2), ["planned", "2026-12-02", null, null]); assert.deepEqual(await view(3), ["uploaded", "2026-12-03", "2026-12-03T01:00:00.000Z", null]);
});
test("되돌리기: 합친 뒤에 자동 수집이 채운 날짜도 비움. 사람이 고친 투고일과 취소한 카드는 그대로 둠", { skip }, async () => {
  await pair(5, {}, { pub: null, at: null }); await pair(6); await pair(7); await pair(8); assert.equal((await merge()).merged.length, 4);
  const set = (n, s) => db.query(`update contents set ${s} where id = $1`, [uid(n * 10)]);
  await set(5, `published_at = '${T1}', posted_at = '${T2}'`); await set(6, "published_at = '2026-12-09T00:00:00Z'"); await set(7, "status = 'canceled'"); await set(8, "ig_media_id = 'other'"); const linked = await card(8);
  for (const n of [5, 6, 7, 8]) assert.equal(await undo(n), "되돌림");
  assert.deepEqual(await view(5), ["planned", null, null, null]); assert.deepEqual((await view(6)).slice(0, 2), ["planned", "2026-12-09"]); assert.equal((await view(7))[0], "canceled");
  assert.deepEqual(await card(8), linked); // 그 사이에 다른 게시물과 연결된 카드
});
test("되돌리기: 예전 방식으로 합친 쌍(합치기 전 기록이 없음)은 지금처럼 연결만 풂", { skip }, async () => {
  await pair(9); await merge(); await db.query("update contents set merged_info = merged_info - 'before' where id = $1", [uid(91)]);
  assert.equal(await undo(9), "되돌림"); assert.deepEqual(await view(9), ["uploaded", "2026-12-05", AT, null]);
});
test("SQL: 두 함수는 화면(로그인한 사용자)에서 직접 실행할 수 없고, 자동 작업은 합치기만 할 수 있음", { skip }, async () => {
  const can = async (role, f) => (await one("select has_function_privilege($1, $2, 'EXECUTE') ok", [role, f])).ok, M = "public.ccos_merge_ig_duplicates()", U = "public.ccos_unmerge_ig_duplicate(uuid)";
  for (const role of ["anon", "authenticated"]) for (const f of [M, U]) assert.equal(await can(role, f), false, role + f);
  assert.deepEqual([await can("service_role", M), await can("service_role", U)], [true, false]);
});
