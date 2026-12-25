// SQL 테스트 (요청서 ⑩-B-4 접속 토큰 보호, ⑩-B-3 알림이 읽는 DB 함수) — 운영 DB가 아니라 이 PC 메모리 안의 임시 Postgres에서 실행.
// 준비: 아무 폴더에서 npm i @electric-sql/pglite 후 PGLITE_DIR=그 폴더 로 실행. 없으면 건너뜀(저장소에 패키지를 추가하지 않기 위해).
import "./_ts-hooks.mjs";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
let PGlite = null;
try { PGlite = createRequire(path.join(process.env.PGLITE_DIR || process.cwd(), "x.js"))("@electric-sql/pglite").PGlite; } catch { /* 없음 */ }
const skip = PGlite ? false : "PGLITE_DIR 미설정";
const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const sql = read("supabase/ig_token_guard.sql"), uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const IG_COLS = read("src/lib/data/supabase.ts").match(/const IG_COLS = "([^"]+)"/)[1], OLD_COLS = "creator_id,status,linked_at,expires_at,last_synced_at"; // 지금 배포된 화면이 읽는 칸
let db; const seen = {};
/** 그 사람의 브라우저처럼 실행. who: admin / CC 번호 / null(로그인 안 함) */
async function as(role, who, q) {
  await db.exec(`set role ${role}; select set_config('t.admin', '${who === "admin"}', false), set_config('t.cc', '${typeof who === "number" ? uid(who) : ""}', false);`);
  try { return (await db.query(q)).rows; } catch (e) { return e.message; } finally { await db.exec("reset role"); }
}

before(async () => {
  if (skip) return;
  db = new PGlite();
  const fn = read("supabase/ig_insights_v3.sql").match(/create or replace function public\.ccos_ig_alerts\(\)[\s\S]*?\$\$;\nrevoke[^;]*;/)[0]; // 운영 DB에 있는 함수 그대로
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role; alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create function is_admin() returns boolean language sql stable as $$ select coalesce(current_setting('t.admin', true), '') = 'true' $$;
    create function my_creator_id() returns uuid language sql stable as $$ select nullif(current_setting('t.cc', true), '')::uuid $$;
    create type ig_account_status as enum ('active', 'expired', 'revoked', 'disconnected', 'expiring', 'error');
    create table creators (id uuid primary key, code text, name text, handle text, contract_state text);
    create table ig_accounts (id uuid primary key default gen_random_uuid(), creator_id uuid not null references creators, ig_user_id text, token text, scope text[] not null default '{}', linked_at timestamptz, expires_at timestamptz,
      status ig_account_status not null default 'active', last_synced_at timestamptz, fail_count int not null default 0, last_error text, last_error_at timestamptz, ig_username text);
    create table ig_link_requests (creator_id uuid, registered_handle text, ig_username text, created_at timestamptz); create table content_insight_requests (creator_id uuid, content_id uuid, status text, uploaded_at timestamptz);
    alter table ig_accounts enable row level security;
    create policy ig_admin on ig_accounts for all using (is_admin()) with check (is_admin()); create policy ig_self on ig_accounts for select using (creator_id = my_creator_id());
    insert into creators values ('${uid(1)}', 'CC001', 'a', '@a', 'active'), ('${uid(2)}', 'CC002', 'b', '@b', 'active'), ('${uid(3)}', null, 'c', '@c', 'active');
    insert into ig_accounts (creator_id, token, status, linked_at, fail_count, last_error) values ('${uid(1)}', 'canary-1', 'disconnected', '2026-11-01', 0, 'token_invalid: x'), ('${uid(2)}', 'canary-2', 'error', '2026-11-02', 3, 'unknown: y'), ('${uid(3)}', 'canary-3', 'expiring', '2026-11-03', 4, 'z');`);
  await db.exec(fn);
  seen.before = [await as("authenticated", "admin", "select token from ig_accounts order by token"), await as("authenticated", 1, "select token from ig_accounts")];
  await db.exec(sql); await db.exec(sql); // 두 번 실행해도 안전
});

test("SQL: 읽기 권한만 좁힘. 데이터·표·규칙은 건드리지 않음 (DROP/DELETE 없음)", () => {
  const list = sql.replace(/--.*$/gm, "").split(";").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
  assert.deepEqual(list.map((s) => s.match(/^(revoke select|grant select|select)\b/)?.[0] ?? s), ["revoke select", "grant select", "select"]);
});
test("SQL: 화면이 읽는 칸(IG_COLS)은 모두 허용 목록에 있고, 토큰·계정 번호·오류 원문은 없음", () => {
  const allowed = sql.replace(/--.*$/gm, "").match(/grant select \(([^)]+)\)/)[1].split(",").map((s) => s.trim());
  assert.deepEqual(IG_COLS.split(",").filter((c) => !allowed.includes(c)), []);
  assert.deepEqual(allowed.filter((c) => !IG_COLS.split(",").includes(c)), ["id"]); // 목록 정렬용
  for (const c of ["token", "ig_user_id", "scope", "last_error", "ig_username"]) assert.ok(!allowed.includes(c), c);
});
test("SQL: 실행 전에는 브라우저에서 토큰이 읽혔고, 실행 뒤에는 운영진도 CC 본인도 읽을 수 없음", { skip }, async () => {
  assert.deepEqual(seen.before, [[{ token: "canary-1" }, { token: "canary-2" }, { token: "canary-3" }], [{ token: "canary-1" }]]);
  for (const who of ["admin", 1]) for (const q of ["select token from ig_accounts", "select * from ig_accounts", "select status from ig_accounts where token like 'canary%'", "select status from ig_accounts order by token", "select ig_user_id from ig_accounts", "select last_error from ig_accounts", "update ig_accounts set fail_count = 0 returning token"])
    assert.match(String(await as("authenticated", who, q)), /permission denied/, `${who}: ${q}`);
  for (const c of ["token", "status"]) assert.match(String(await as("anon", null, `select ${c} from ig_accounts`)), /permission denied/);
});
test("SQL: 화면은 그대로. 운영진은 전체, CC는 본인 것만. 지금 배포된 화면(되돌리기 포함)과 새 화면 모두", { skip }, async () => {
  for (const cols of [OLD_COLS, IG_COLS]) {
    const q = `select ${cols} from ig_accounts order by id asc limit 1000`; // 화면이 보내는 요청과 같은 모양 (id 순 정렬)
    const all = await as("authenticated", "admin", q), mine = await as("authenticated", 2, q);
    assert.deepEqual([...all].map((r) => r.creator_id).sort(), [uid(1), uid(2), uid(3)]); assert.deepEqual(mine.map((r) => [r.creator_id, r.status]), [[uid(2), "error"]]);
    assert.deepEqual(Object.keys(mine[0]), cols.split(","));
  }
  assert.deepEqual(await as("authenticated", null, `select ${IG_COLS} from ig_accounts order by id`), []);
});
test("SQL: 서버의 자동 수집은 그대로 토큰을 읽고 상태를 저장함", { skip }, async () => {
  assert.equal((await as("service_role", null, "select token from ig_accounts")).length, 3);
  assert.deepEqual(await as("service_role", null, `update ig_accounts set last_synced_at = now() where creator_id = '${uid(1)}' returning token`), [{ token: "canary-1" }]);
});
test("SQL: 아침 알림이 읽는 DB 함수는 그대로 동작하고, 알림 코드가 쓰는 모양과 같음. 브라우저에서는 부를 수 없음", { skip }, async () => {
  const [{ v }] = await as("service_role", null, "select ccos_ig_alerts() v"), pick = (kind) => v.filter((x) => x.kind === kind).map((x) => [x.cc, x.name]);
  assert.deepEqual(pick("끊김"), [["CC001", "a"]]); assert.deepEqual(pick("3일 연속 오류").sort(), [[null, "c"], ["CC002", "b"]]); assert.doesNotMatch(JSON.stringify(v), /canary/);
  for (const r of ["anon", "authenticated"]) assert.match(String(await as(r, "admin", "select ccos_ig_alerts()")), /permission denied/);
  Object.assign(process.env, { SLACK_BOT_TOKEN: "xoxb-test" }); const { alertJob } = await import("../src/lib/ig/alert.ts"), { fakeDb } = await import("./_fake-db.mjs"), posts = [], real = globalThis.fetch;
  globalThis.fetch = async (_u, init) => { posts.push(JSON.parse(init.body).text); return { json: async () => ({ ok: true, ts: "1" }) }; }; // 실제 함수 결과를 알림 코드에 그대로 넣어 봄 (슬랙은 가짜)
  try {
    const T = { creators: await as("service_role", null, "select id, code, name, contract_state from creators"), ig_accounts: await as("service_role", null, "select creator_id, linked_at from ig_accounts"), ig_collect_runs: [{ id: 1, job: "daily", started_at: new Date().toISOString(), finished_at: new Date().toISOString() }] };
    assert.equal((await alertJob(fakeDb(T, { rpc: { ccos_ig_alerts: () => v } }))).sent, 3);
  } finally { globalThis.fetch = real; }
  assert.match(posts[0], /끊김\*: CC001 a\n/); assert.match(posts[0], /CC002 b, c\n/);
});
