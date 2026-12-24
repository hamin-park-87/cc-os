// insight_viewers.sql 테스트 (요청서 ⑧) — 운영 DB가 아니라 이 PC 메모리 안의 임시 Postgres에서 실행. 준비 방법은 insights-sql.test.mjs 와 같음(PGLITE_DIR)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
let PGlite = null;
try { PGlite = createRequire(path.join(process.env.PGLITE_DIR || process.cwd(), "x.js"))("@electric-sql/pglite").PGlite; } catch { /* 없음 */ }
const skip = PGlite ? false : "PGLITE_DIR 미설정";
const read = (f) => fs.readFileSync(new URL(`../supabase/${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const sql = read("insight_viewers.sql"), uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const [ADMIN, VIEWER, CCU, BRAND, OFF] = [1, 2, 3, 4, 5].map(uid);
const TABLES = ["deals", "creators", "contents", "contracts", "assignments", "content_metric_snapshots", "secondary_usage_requests", "ig_accounts", "creator_feedback", "party_contracts"];

test("SQL: DROP/DELETE 문이 없음", () => assert.doesNotMatch(sql.replace(/--.*$/gm, "").replace(/on delete (cascade|set null)/g, "").replace(/grant [^;]*;/g, ""), /\bdrop\b|\bdelete\b|\btruncate\b/i));

test("SQL: 열람자 명단·피드백 칸·첨부 목록 잠그기 (실제 규칙 파일들 위에서 두 번 실행)", { skip }, async () => {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key, email text); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create schema storage; create table storage.buckets (id text primary key, name text, public boolean); create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, unique (bucket_id, name)); alter table storage.objects enable row level security;
    grant usage on schema public, auth, storage to anon, authenticated, service_role; alter default privileges in schema public grant all on tables to anon, authenticated, service_role; grant all on storage.objects to anon, authenticated;`);
  for (const f of ["0001_enums", "0002_tables", "0003_rls"]) await db.exec(read(`migrations/${f}.sql`).replace(/create extension[^;]*;/g, ""));
  await db.exec("alter type app_role add value if not exists 'ahchannel'");
  await db.exec(`create table party_contracts (id int); alter table party_contracts enable row level security; insert into party_contracts values (1);`);
  for (const f of ["account_deactivate.sql", "deal_external.sql", "creator_feedback.sql", "feedback_attachments.sql"]) await db.exec(read(f));
  await db.exec(`insert into auth.users select ('00000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'u' || g from generate_series(1, 5) g;
    insert into profiles (id, role, status) values ('${ADMIN}','admin','active'), ('${VIEWER}','ahchannel','active'), ('${CCU}','creator','active'), ('${BRAND}','brand','active'), ('${OFF}','admin','disabled') on conflict (id) do update set role = excluded.role, status = excluded.status;
    insert into brands (id, name) values ('${uid(50)}', 'b'); insert into creators (id, name, status, user_id) values ('${uid(60)}', 'cc', 'active', '${CCU}'), ('${uid(61)}', 'cc2', 'active', null);
    insert into contents (id, creator_id, brand_id) values ('${uid(70)}', '${uid(60)}', '${uid(50)}'); insert into deals (title, client, creator_id) values ('d', 'c', '${uid(60)}');
    insert into storage.objects (bucket_id, name) values ('attachments', 'invoice/1.pdf');
    insert into creator_feedback (creator_id, year_month, body, attachments) select id, '2026-12', '기존 ' || name, '[{"url":"u","name":"n"}]' from creators;`);
  const rows = async (q, p) => (await db.query(q, p)).rows, snap = () => rows("select id, creator_id, year_month, body, attachments, updated_at from creator_feedback order by id");
  const as = async (role, id, run) => { await db.exec(`select set_config('test.uid', '${id ?? ""}', false); set role ${role}`); try { return await run(); } finally { await db.exec("reset role"); } };
  const files = async () => (await rows("select count(*)::int n from storage.objects"))[0].n;
  assert.equal(await as("anon", null, files), 1, "고치기 전: 로그인 없이 목록이 보임(문제 재현)");
  const before = await snap();
  await db.exec(sql); await db.exec(sql);
  assert.deepEqual(await snap(), before, "기존 피드백이 그대로");

  // 첨부 목록: 관리자만
  assert.deepEqual([await as("anon", null, files), await as("authenticated", VIEWER, files), await as("authenticated", BRAND, files), await as("authenticated", CCU, files), await as("authenticated", OFF, files), await as("authenticated", ADMIN, files)], [0, 0, 0, 0, 0, 1]);
  // 업로드: 새 파일만 올리는 방식(upsert: false)은 관리자·브랜드 모두 됨. 예전의 덮어쓰기 방식은 브랜드에서 막힘
  const put = (n) => db.query("insert into storage.objects (bucket_id, name) values ('attachments', $1)", [n]);
  for (const [i, u] of [ADMIN, BRAND].entries()) await as("authenticated", u, () => put(`orient/${i}.png`));
  await assert.rejects(as("authenticated", BRAND, () => db.query("insert into storage.objects (bucket_id, name) values ('attachments', 'orient/9.png') on conflict (bucket_id, name) do update set name = excluded.name returning *")), /row-level security/);
  await assert.rejects(as("anon", null, () => put("orient/anon.png")), /row-level security/);

  // 열람자 명단: 관리자만 읽고 씀
  const add = (id) => db.query("insert into insight_viewers (user_id) values ($1)", [id]);
  for (const u of [VIEWER, CCU, BRAND, OFF]) await assert.rejects(as("authenticated", u, () => add(u)), /row-level security/);
  await assert.rejects(as("anon", null, () => add(VIEWER)), /permission denied/);
  await as("authenticated", ADMIN, () => add(VIEWER));
  assert.equal((await as("authenticated", VIEWER, () => rows("select * from insight_viewers"))).length, 0);
  assert.equal((await as("authenticated", ADMIN, () => rows("select * from insight_viewers"))).length, 1);

  // 열람자로 등록돼도 표를 직접 조회하면 0건
  for (const t of TABLES) assert.equal((await as("authenticated", VIEWER, () => rows(`select count(*)::int n from ${t}`)))[0].n, 0, t);
  assert.ok((await as("authenticated", ADMIN, () => rows("select * from deals"))).length, "관리자는 보임(조회 자체는 동작)");
  // CC 본인은 자기 피드백만 그대로 읽음
  assert.deepEqual((await as("authenticated", CCU, () => rows("select body from creator_feedback"))).map((r) => r.body), ["기존 cc"]);
  // 계정이 삭제돼도 피드백은 남음
  await db.query("update creator_feedback set updated_by = $1", [VIEWER]); await db.query("delete from auth.users where id = $1", [VIEWER]);
  assert.equal((await rows("select count(*)::int n from creator_feedback where updated_by is null"))[0].n, 2); assert.equal((await rows("select * from insight_viewers")).length, 0);
});
