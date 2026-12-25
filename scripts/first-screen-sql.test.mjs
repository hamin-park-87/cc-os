// SQL 테스트 (요청서 ⑪-B-1 최신 지표 보기, ⑪-C 조회 권한 규칙) — 운영 DB가 아니라 이 PC 메모리 안의 임시 Postgres에서 실행.
// 준비: 아무 폴더에서 npm i @electric-sql/pglite 후 PGLITE_DIR=그 폴더 로 실행. 없으면 건너뜀(저장소에 패키지를 추가하지 않기 위해).
import "./_ts-hooks.mjs";
import { test, before, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
let PGlite = null;
try { PGlite = createRequire(path.join(process.env.PGLITE_DIR || process.cwd(), "x.js"))("@electric-sql/pglite").PGlite; } catch { /* 없음 */ }
const skip = PGlite ? false : "PGLITE_DIR 미설정";
const read = (f) => fs.readFileSync(new URL(`../supabase/${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n").replace(/create extension[^;]*;/g, "");
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const WHO = { 운영진: 1, "CC 1": 2, "CC 2": 3, "정지된 CC": 4, "소속 없는 사람": 5, 브랜드: 6, "정지된 운영진": 7, "계정 정보가 없는 사람": 8 }, NONE = ["정지된 CC", "소속 없는 사람", "정지된 운영진", "계정 정보가 없는 사람"];
const VIEW = "content_latest_metrics", SNAPS = "content_metric_snapshots";
let db, asked = []; const policies = [], shown = { before: {}, after: {} };
const rows = async (q) => (await db.query(q)).rows;
/** 화면 코드가 보내는 요청(표·칸·순서·범위)을 임시 DB에서 그대로 실행 */
const from = (t) => {
  const s = { cols: "*", tail: "" }; asked.push(t);
  const q = { select(c) { s.cols = c; return q; }, order(k) { s.tail += ` order by ${k}`; return q; }, range(a, b) { s.tail += ` limit ${b - a + 1} offset ${a}`; return q; }, limit(n) { s.tail += ` limit ${n}`; return q; },
    then(ok, no) { return rows(`select to_jsonb(x) v from (select ${s.cols} from ${t}${s.tail}) x`).then((r) => ({ data: r.map((x) => x.v), error: null }), (e) => ({ data: null, error: { message: e.message } })).then(ok, no); } };
  return q;
};
globalThis.__fakeSupabase = { users: {}, db: { from } };
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x" });
const { supabaseProvider } = await import("../src/lib/data/supabase.ts");
mock.method(console, "warn", () => {});

/** 그 사람의 브라우저처럼 실행. who가 null이면 로그인하지 않은 상태 */
async function as(who, run, role = who ? "authenticated" : "anon") {
  await db.exec(`select set_config('t.uid', '${who ? uid(WHO[who]) : ""}', false); set role ${role}`);
  try { return await (typeof run === "string" ? rows(run) : run()); } catch (e) { return e.message; } finally { await db.exec("reset role"); }
}
/** 그 사람이 화면을 열었을 때 나오는 게시물과, 보기·지표 표에 보낸 요청 수 */
const screen = async (who) => { asked = []; const list = await as(who, () => supabaseProvider.contents()); return { list, asked: [VIEW, SNAPS].map((t) => asked.filter((x) => x === t).length) }; };
const rules = () => rows("select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies where schemaname = 'public' order by 1, 2");

before(async () => {
  if (skip) return;
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key, email text); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role; alter default privileges in schema public grant all on tables to anon, authenticated, service_role;`);
  for (const f of ["migrations/0001_enums.sql", "migrations/0002_tables.sql", "migrations/0003_rls.sql", "account_deactivate.sql", "contents_month.sql", "contents_sample.sql", "contents_sample_ship.sql", "contents_sample_status.sql"]) await db.exec(read(f));
  await db.exec(`alter table ${SNAPS} add column source text;
    insert into auth.users select ('00000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid from generate_series(1, 8) g;
    insert into profiles (id, role, status) values ('${uid(1)}', 'admin', 'active'), ('${uid(2)}', 'creator', 'active'), ('${uid(3)}', 'creator', 'active'), ('${uid(4)}', 'creator', 'disabled'), ('${uid(5)}', 'creator', 'active'), ('${uid(6)}', 'brand', 'active'), ('${uid(7)}', 'admin', 'disabled');
    insert into brands (id, name) values ('${uid(50)}', 'b1'), ('${uid(51)}', 'b2'); insert into brand_members (brand_id, user_id) values ('${uid(50)}', '${uid(6)}');
    insert into creators (id, name, user_id) values ('${uid(60)}', 'cc1', '${uid(2)}'), ('${uid(61)}', 'cc2', '${uid(3)}'), ('${uid(62)}', 'off', '${uid(4)}');
    -- 게시물 240건: 세 CC에게 번갈아, 브랜드는 b1·b2·없음. 10건에 1건은 지표가 아예 없음
    insert into contents (id, creator_id, brand_id, kind, status) select ('00000000-0000-0000-0001-' || lpad(g::text, 12, '0'))::uuid, (array['${uid(60)}', '${uid(61)}', '${uid(62)}'])[1 + g % 3]::uuid, (array['${uid(50)}', '${uid(51)}', null])[1 + (g / 3) % 3]::uuid, 'own', 'uploaded' from generate_series(1, 240) g;
    -- 지표는 게시물마다 1~7줄. 넣은 순서와 날짜 순서가 다르고, 항목마다 비어 있는 날이 다르며, 끝까지 빈 항목도 있음
    insert into ${SNAPS} (content_id, captured_at, views, reach, likes, comments, saved, shares, avg_watch_time, source)
    select ('00000000-0000-0000-0001-' || lpad(g::text, 12, '0'))::uuid, timestamptz '2026-12-01 03:00:00+00' + d * interval '1 day' + (g % 5) * interval '0.123 second',
      case when (g + d) % 3 > 0 then g * 100 + d end, case when (g * d) % 4 in (1, 2) then g * 80 + d end, case when (g + d) % 6 > 0 then g + d end, case when d % 2 = 0 then d end, case when g % 7 > 0 and d % 3 = 0 then g + d end, case when g % 11 > 0 and d % 4 > 0 then d end, case when (g + d) % 5 = 0 then d + 0.25 end,
      (array['manual', 'archive', null, 'discovery'])[1 + (g + d * d) % 4]
    from generate_series(1, 240) g, generate_series(1, 7) d where g % 10 > 0 and d <= 1 + g % 7 order by (g * 37 + d * 101) % 997;`);
  policies.push(await rules());
  await db.exec(read("rls_speed.sql")); await db.exec(read("rls_speed.sql")); policies.push(await rules());
  for (const who of Object.keys(WHO)) shown.before[who] = await screen(who);
  await db.exec(read("content_latest_metrics.sql")); await db.exec(read("content_latest_metrics.sql")); // 두 번 실행해도 됨
  for (const who of Object.keys(WHO)) shown.after[who] = await screen(who);
});

test("보기: 누구에게나 원래 표와 같은 게시물만 보임 (운영진 전체, CC·브랜드는 본인 것, 정지되거나 소속이 없으면 0건)", { skip }, async () => {
  const all = await rows(`select distinct s.content_id id, c.creator_id cc, c.brand_id brand from ${SNAPS} s join contents c on c.id = s.content_id`), ids = (l) => l.map((r) => r.id).sort();
  const want = { 운영진: ids(all), "CC 1": ids(all.filter((r) => r.cc === uid(60))), "CC 2": ids(all.filter((r) => r.cc === uid(61))), 브랜드: ids(all.filter((r) => r.brand === uid(50))), ...Object.fromEntries(NONE.map((w) => [w, []])) };
  assert.deepEqual([all.length, want["CC 1"].length, want.브랜드.length], [216, 72, 72]);
  for (const who of Object.keys(WHO)) {
    assert.deepEqual(ids(await as(who, `select distinct content_id id from ${SNAPS}`)), want[who], `원래 표: ${who}`);
    assert.deepEqual(ids(await as(who, `select content_id id from ${VIEW}`)), want[who], `보기: ${who}`); // 게시물마다 한 줄
  }
});

test("첫 화면: SQL 실행 전(지표 표 전체를 읽음)과 실행 후(보기만 읽음)에 나오는 게시물과 지표가 누구에게나 같음", { skip }, () => {
  for (const who of Object.keys(WHO)) {
    const a = shown.before[who], b = shown.after[who];
    assert.deepEqual(b.list.filter((c, i) => !isDeepStrictEqual(c, a.list[i])).slice(0, 1), [], who); assert.deepEqual([a.asked, b.asked], [[1, 2], [1, 0]], who); // [보기, 지표 표]
    assert.equal(b.list.length, { 운영진: 240, "CC 1": 80, "CC 2": 80, 브랜드: 80 }[who] ?? 0, who);
  }
  const l = shown.after.운영진.list; // 비교가 뜻이 있도록, 「직접 입력」 표시·빈 항목·지표 없는 게시물이 모두 들어 있음
  assert.ok(l.some((c) => c.manualMetrics) && l.some((c) => c.reach > 0 && !c.manualMetrics) && l.some((c) => c.views > 0 && !c.shares) && l.some((c) => c.watch) && l.some((c) => !c.views && !c.likes));
});

test("보기: 로그인하지 않으면 읽을 수 없고, 로그인해도 읽기만 됨", { skip }, async () => {
  assert.match(String(await as(null, `select * from ${VIEW}`)), /permission denied/);
  assert.deepEqual(await rows(`select r, array_agg(p order by p) can from unnest(array['anon', 'authenticated']) r, unnest(array['select', 'insert', 'update', 'delete']) p where has_table_privilege(r, '${VIEW}', p) group by r`), [{ r: "authenticated", can: ["select"] }]);
  assert.equal((await as("운영진", `select * from ${VIEW}`, "service_role")).length, 216);
});

test("조회 규칙: 예전 파일(0003_rls.sql · setup_all.sql)이 rls_speed.sql 을 실행한 상태와 같음. 다시 실행해도 느린 방식으로 돌아가지 않음", { skip }, async () => {
  assert.equal(policies[0].length, 33); assert.deepEqual(policies[1], policies[0]);
  // is_admin()·my_creator_id() 가 불린 횟수를 셈. 줄마다 부르면 게시물 240줄에 240번이 넘음
  await db.exec(`create sequence asked;
    create or replace function is_admin() returns boolean language plpgsql stable security definer set search_path = public as $$ begin perform nextval('asked'); return exists (select 1 from profiles where id = auth.uid() and role = 'admin' and status <> 'disabled'); end $$;
    create or replace function my_creator_id() returns uuid language plpgsql stable security definer set search_path = public as $$ begin perform nextval('asked'); return (select id from creators where user_id = auth.uid()); end $$;`);
  const count = async () => Number((await rows("select case when is_called then last_value else 0 end n from asked"))[0].n);
  for (const who of ["운영진", "CC 1"]) for (const t of ["contents", SNAPS, VIEW]) { const from = await count(), [{ n }] = await as(who, `select count(*)::int n from ${t}`), asked = (await count()) - from; assert.ok(n >= 72 && asked < 12, `${who} ${t}: ${n}줄에 ${asked}번`); }
  await db.exec(read("setup_all.sql")); assert.deepEqual(await rules(), policies[0]); // 표를 모두 새로 만드는 파일이라 맨 마지막에 실행
});
