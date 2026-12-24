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
    insert into creators values ('${uid(1)}', 'CC001', 'a'); insert into contents (id, creator_id, status, ig_media_id) values ('${uid(10)}', '${uid(1)}', 'uploaded', 'm1');`);
  await db.exec(sql);
  await db.exec(sql); // 두 번 실행해도 안전
});

test("SQL: DROP/DELETE 문이 없음", () => {
  assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /\bdrop\b|\bdelete\s+from\b|\btruncate\b/i);
});

test("SQL: 두 번 실행해도 기존 행이 그대로이고 새 칸은 비어 있음", { skip }, async () => {
  assert.deepEqual(await rows("select status, ig_media_id, from_archive from contents"), [{ status: "uploaded", ig_media_id: "m1", from_archive: null }]);
});
