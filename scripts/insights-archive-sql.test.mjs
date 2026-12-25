// SQL 테스트 (요청서 ⑨) — 운영 DB가 아니라 이 PC 메모리 안의 임시 Postgres에서 실행.
// 준비: 아무 폴더에서 npm i @electric-sql/pglite 후 PGLITE_DIR=그 폴더 로 실행. 없으면 건너뜀(저장소에 패키지를 추가하지 않기 위해).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
let PGlite = null;
try { PGlite = createRequire(path.join(process.env.PGLITE_DIR || process.cwd(), "x.js"))("@electric-sql/pglite").PGlite; } catch { /* 없음 */ }
const skip = PGlite ? false : "PGLITE_DIR 미설정";
const sql = fs.readFileSync(new URL("../supabase/insights_archive.sql", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
let db;
const rows = async (q, p) => (await db.query(q, p)).rows;

// 임시 DB는 만드는 데 오래 걸려 한 번만 만들어 함께 씀
before(async () => {
  if (skip) return;
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table creators (id uuid primary key, code text, name text);
    create table ig_accounts (creator_id uuid primary key references creators on delete cascade, status text, token text);
    create table contents (id uuid primary key default gen_random_uuid(), creator_id uuid references creators on delete cascade, status text not null default 'planned', ig_media_id text, thumbnail_url text);
    create table content_metric_snapshots (id uuid primary key default gen_random_uuid(), content_id uuid references contents on delete cascade, reach int);
    create table creator_account_snapshots (creator_id uuid references creators on delete cascade, date date, followers int, primary key (creator_id, date));
    create table creator_follower_snapshots (creator_id uuid references creators on delete cascade, date date, followers int);
    create table creator_daily_metrics (creator_id uuid references creators on delete cascade, date date, reach int);
    create table audience_snapshots (creator_id uuid references creators on delete cascade, date date);
    create table ig_story_metrics (story_id text, creator_id uuid references creators on delete cascade);
    create function is_admin() returns boolean language sql stable as $$ select current_setting('test.role', true) = 'admin' $$;
    grant usage on schema public to anon, authenticated, service_role; alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create schema storage; create table storage.buckets (id text primary key, name text, public boolean);
    insert into creators values ('${uid(1)}', 'CC001', 'a'); insert into contents (id, creator_id, status, ig_media_id) values ('${uid(10)}', '${uid(1)}', 'uploaded', 'm1');`);
  await db.exec(sql);
  await db.exec(sql); // 두 번 실행해도 안전
});

test("SQL: DROP/DELETE 문이 없음", () => {
  assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /\bdrop\b|\bdelete\s+from\b|\btruncate\s+(table|only|public)\b/i);
});

test("SQL: 두 번 실행해도 기존 행이 그대로이고 새 칸은 비어 있음", { skip }, async () => {
  assert.deepEqual(await rows("select status, ig_media_id, from_archive from contents"), [{ status: "uploaded", ig_media_id: "m1", from_archive: null }]);
});

const addCc = (n) => db.query("insert into creators values ($1, $2, 'x')", [uid(n), "T" + n]);
const delCc = (n) => db.query("delete from creators where id=$1", [uid(n)]);
test("SQL: 게시물이나 지표가 있는 CC는 DB에서도 삭제 불가, 지표가 없는 CC는 삭제 가능", { skip }, async () => {
  await assert.rejects(delCc(1), /휴면/); assert.equal((await rows("select 1 from contents")).length, 1);
  await addCc(2); await db.query("insert into contents (creator_id) values ($1)", [uid(2)]); await db.query("insert into ig_accounts (creator_id) values ($1)", [uid(2)]); // 예정 카드만 있는 예시 CC
  await delCc(2); assert.equal((await rows("select 1 from creators where id=$1", [uid(2)])).length, 0);
  let n = 20;
  for (const t of ["creator_account_snapshots", "creator_follower_snapshots", "creator_daily_metrics", "audience_snapshots"]) { await addCc(++n); await db.query(`insert into ${t} (creator_id, date) values ($1, '2026-12-01')`, [uid(n)]); await assert.rejects(delCc(n), /휴면/, t); }
  await addCc(++n); await db.query("insert into ig_story_metrics values ('s', $1)", [uid(n)]); await assert.rejects(delCc(n), /휴면/);
  await addCc(++n); const c = (await rows("insert into contents (creator_id) values ($1) returning id", [uid(n)]))[0].id; await db.query("insert into content_metric_snapshots (content_id, reach) values ($1, 1)", [c]); await assert.rejects(delCc(n), /휴면/);
});
test("SQL: 월 마감 기록은 수정·삭제·비우기 모두 불가, 다시 저장해도 처음 값 그대로", { skip }, async () => {
  const put = (posts) => db.query("insert into creator_month_closings (creator_id, month, posts) values ($1, '2026-11', $2) on conflict (creator_id, month) do nothing", [uid(1), posts]);
  await put(3); await put(99);
  assert.deepEqual(await rows("select posts from creator_month_closings"), [{ posts: 3 }]);
  for (const q of ["update creator_month_closings set posts = 5", "delete from creator_month_closings", "truncate creator_month_closings"]) await assert.rejects(db.exec(q), /바꾸거나 지울 수 없습니다/, q);
  await db.exec("set role service_role"); await assert.rejects(db.exec("update creator_month_closings set posts = 5"), /바꾸거나/); await db.exec("reset role");
  await assert.rejects(db.query("insert into creator_month_closings (creator_id, month, posts) values ($1, '2026-13', 1)", [uid(1)]));
});
test("SQL: 월 마감 기록은 운영진만 보고, 화면에서는 아무도 쓸 수 없음. 썸네일 보관함은 비공개", { skip }, async () => {
  await db.exec("set role authenticated"); assert.equal((await rows("select * from creator_month_closings")).length, 0);
  await db.exec("set test.role = 'admin'"); assert.equal((await rows("select * from creator_month_closings")).length, 1);
  await assert.rejects(db.query("insert into creator_month_closings (creator_id, month, posts) values ($1, '2026-10', 1)", [uid(1)]), /permission denied/);
  await db.exec("reset role"); await db.exec("reset test.role");
  await db.exec("set role anon"); await assert.rejects(rows("select * from creator_month_closings"), /permission denied/); await db.exec("reset role");
  assert.deepEqual(await rows("select id, public from storage.buckets"), [{ id: "insight-thumbs", public: false }]);
});
test("SQL: 데이터 받기 기록은 운영진만 보고, 화면에서는 아무도 쓰거나 지울 수 없음", { skip }, async () => {
  const put = () => db.query("insert into insight_exports (user_id, creator_ids, creator_names, date_from, date_to) values ($1, array[$1::uuid], array['a'], '2026-06-01', '2026-06-30')", [uid(1)]);
  await put();
  await db.exec("set role authenticated"); assert.equal((await rows("select * from insight_exports")).length, 0);
  await db.exec("set test.role = 'admin'"); assert.equal((await rows("select * from insight_exports")).length, 1);
  await assert.rejects(put(), /permission denied/); await assert.rejects(db.exec("delete from insight_exports"), /permission denied/);
  await db.exec("reset role"); await db.exec("reset test.role");
});
