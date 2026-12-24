// SQL 테스트 (요청서 ⑦) — 운영 DB가 아니라 이 PC 메모리 안의 임시 Postgres에서 실행.
// 준비: 아무 폴더에서 npm i @electric-sql/pglite 후 PGLITE_DIR=그 폴더 로 실행. 없으면 건너뜀(저장소에 패키지를 추가하지 않기 위해).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
let PGlite = null;
try { PGlite = createRequire(path.join(process.env.PGLITE_DIR || process.cwd(), "x.js"))("@electric-sql/pglite").PGlite; } catch { /* 없음 */ }
const skip = PGlite ? false : "PGLITE_DIR 미설정";
const read = (f) => fs.readFileSync(new URL(`../supabase/${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const schema = read("ig_insights_v4.sql"), data = read("ig_insights_v4_data.sql");
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create type content_status as enum ('planned','uploaded','canceled'); create type content_kind as enum ('pr','own','deal'); create type match_source as enum ('auto','manual');
    create table creators (id uuid primary key, code text, name text, user_id uuid);
    create table contents (id uuid primary key, creator_id uuid not null references creators, deal_id uuid, ig_media_id text unique, permalink text, thumbnail_url text, product text,
      kind content_kind not null, published_at timestamptz, status content_status not null default 'planned', match_source match_source, sched jsonb not null default '{}', year_month text, brand_id uuid);
    create table deals (id uuid primary key default gen_random_uuid(), content_id uuid references contents);
    create table secondary_usage_requests (id uuid primary key default gen_random_uuid(), content_id uuid references contents);
    create table content_insight_requests (content_id uuid primary key references contents);
    create table content_metric_snapshots (id uuid primary key default gen_random_uuid(), content_id uuid not null references contents on delete cascade, captured_at timestamptz not null,
      views int, reach int, likes int, comments int, saved int, shares int, follows int, avg_watch_time numeric, milestone text, source text, reposts int, skip_rate numeric, profile_visits int, unique (content_id, captured_at));
    create unique index cms_u on content_metric_snapshots (content_id, milestone) where milestone in ('d7','d30');
    create table audience_snapshots (id uuid primary key default gen_random_uuid(), creator_id uuid, date date, female_pct int, ages jsonb, raw jsonb);
    create table ig_accounts (creator_id uuid primary key, status text);
    create function is_admin() returns boolean language sql stable as $$ select current_setting('test.role', true) = 'admin' $$;
    create function my_creator_id() returns uuid language sql stable as $$ select nullif(current_setting('test.cc', true), '')::uuid $$;
    grant usage on schema public to authenticated, service_role; alter default privileges in schema public grant all on tables to authenticated, service_role;
    insert into creators values ('${uid(1)}', 'CC001', 'a', null), ('${uid(2)}', 'CC002', 'b', null);`);
  await db.exec(schema);
  await db.exec(schema); // 두 번 실행해도 안전
  return db;
}
const add = (db, id, o) => db.query(`insert into contents (id, creator_id, kind, status, ig_media_id, permalink, product, published_at, year_month) values ($1,$2,$3,$4,$5,$6,$7,$8,'2026-12')`,
  [uid(id), uid(o.cc ?? 1), o.kind, o.status ?? "uploaded", o.media ?? null, o.link, o.product ?? "p", o.pub ?? "2026-12-01"]);
const snap = (db, id, at, reach, extra = {}) => db.query(`insert into content_metric_snapshots (content_id, captured_at, reach, views, milestone) values ($1,$2,$3,$4,$5)`, [uid(id), at, reach, extra.views ?? null, extra.milestone ?? null]);
const one = async (db, q, p) => (await db.query(q, p)).rows[0];
const merge = async (db) => (await one(db, "select ccos_merge_ig_duplicates() r")).r;

test("SQL: DROP/DELETE 문이 없음", () => {
  for (const s of [schema, data]) assert.doesNotMatch(s.replace(/--.*$/gm, ""), /\bdrop\b|\bdelete\s+from\b|\btruncate\b/i);
});

test("SQL: PR·일반 쌍을 합치면 지표가 PR 카드로 가고, 다시 실행해도 그대로, 되돌리기 가능", { skip }, async () => {
  const db = await setup();
  await add(db, 10, { kind: "pr", link: "https://www.instagram.com/p/AbC_1/?x=1", product: "브랜드 콘텐츠", pub: "2026-12-02" });
  await add(db, 11, { kind: "own", media: "m1", link: "https://www.instagram.com/reel/AbC_1/", pub: "2026-12-01" });
  await add(db, 12, { kind: "own", media: "m2", link: "https://www.instagram.com/reel/abc_1/" }); // 대소문자가 다르면 다른 게시물
  await add(db, 13, { kind: "pr", cc: 2, link: "https://www.instagram.com/reel/AbC_1/" });        // 다른 CC
  await snap(db, 11, "2026-12-08T12:00Z", 100, { milestone: "d7" }); await snap(db, 11, "2026-12-09T00:00Z", 120, { views: 500 }); await snap(db, 10, "2026-12-09T00:00Z", null, { views: 400 });
  const r = await merge(db);
  assert.equal(r.merged.length, 1); assert.deepEqual(r.failed, []); assert.deepEqual(r.skipped, []);
  const pr = await one(db, "select * from contents where id=$1", [uid(10)]), own = await one(db, "select * from contents where id=$1", [uid(11)]);
  assert.equal(pr.ig_media_id, "m1"); assert.equal(pr.product, "브랜드 콘텐츠"); assert.equal(pr.kind, "pr"); assert.equal(pr.year_month, "2026-12");
  assert.equal(pr.published_at.toISOString().slice(0, 10), "2026-12-02");
  assert.equal(own.status, "canceled"); assert.equal(own.ig_media_id, null); assert.equal(own.merged_into, uid(10));
  const ms = (await db.query("select reach, views from content_metric_snapshots where content_id=$1 order by captured_at", [uid(10)])).rows;
  assert.deepEqual(ms, [{ reach: 100, views: null }, { reach: 120, views: 400 }]); // 겹친 시각은 빈 칸만 채움
  assert.equal((await one(db, "select count(*)::int n from contents where status='uploaded' and creator_id=$1 and permalink like '%AbC_1%'", [uid(1)])).n, 1); // 두 번 세지 않음
  const before = (await db.query("select * from contents order by id")).rows;
  assert.deepEqual(await merge(db), { merged: [], skipped: [], failed: [] });
  assert.deepEqual((await db.query("select * from contents order by id")).rows, before);
  const l = await one(db, "select * from ccos_latest_metrics(array[$1::uuid])", [uid(10)]);
  assert.deepEqual([l.reach, l.views, l.saved], [120, 400, null]);
  assert.equal((await one(db, "select ccos_unmerge_ig_duplicate($1) r", [uid(11)])).r, "되돌림");
  assert.equal((await one(db, "select ig_media_id, status from contents where id=$1", [uid(11)])).ig_media_id, "m1");
  assert.equal((await one(db, "select count(*)::int n from content_metric_snapshots where content_id=$1", [uid(11)])).n, 2);
  const again = await merge(db); assert.equal(again.merged.length, 0); assert.match(again.skipped[0].reason, /되돌린/);
});

test("SQL: 다른 표가 가리키는 일반 투고·애매한 쌍은 합치지 않고 보고", { skip }, async () => {
  const db = await setup();
  const L = (c) => `https://www.instagram.com/reel/${c}/`;
  for (const [i, code] of ["D", "S", "R", "X"].entries()) { await add(db, 20 + i, { kind: "pr", link: L(code) }); await add(db, 30 + i, { kind: "own", media: `k${i}`, link: L(code) }); }
  await add(db, 24, { kind: "deal", link: L("X") }); // 같은 링크의 PR 카드가 2개
  await db.query("insert into deals (content_id) values ($1)", [uid(30)]); await db.query("insert into secondary_usage_requests (content_id) values ($1)", [uid(31)]); await db.query("insert into content_insight_requests values ($1)", [uid(32)]);
  const r = await merge(db);
  assert.equal(r.merged.length, 0); assert.equal(r.skipped.length, 5);
  assert.match(JSON.stringify(r.skipped), /deals.*secondary_usage.*content_insight.*여러 개/s);
  assert.equal((await one(db, "select count(*)::int n from contents where status='canceled'")).n, 0);
});

test("SQL: 데이터 정리 파일 — 성별 재계산, 전체를 두 번 실행해도 같음", { skip }, async () => {
  const db = await setup();
  const raw = [{ total_value: { breakdowns: [{ dimension_keys: ["age", "gender"], results: [["18-24", "F", 350], ["18-24", "M", 50], ["25-34", "U", 600]].map(([a, g, value]) => ({ dimension_values: [a, g], value })) }] } }];
  await db.query("insert into audience_snapshots (creator_id, date, female_pct, raw) values ($1,'2026-12-01',35,$2), ($1,'2026-11-01',41,null)", [uid(1), JSON.stringify(raw)]);
  for (let i = 0; i < 2; i++) {
    await db.exec(data);
    const rows = (await db.query("select female_pct, gender_unknown_pct from audience_snapshots order by date desc")).rows;
    assert.deepEqual(rows, [{ female_pct: 88, gender_unknown_pct: 60 }, { female_pct: 41, gender_unknown_pct: null }]);
  }
});

test("SQL: 일별 지표·스토리 권한 — CC는 본인만, 브랜드는 0건, 함수는 직접 실행 불가", { skip }, async () => {
  const db = await setup();
  await db.exec(`insert into creator_daily_metrics (creator_id, date, reach) values ('${uid(1)}','2026-12-01',5), ('${uid(2)}','2026-12-01',6);
    insert into ig_story_metrics (creator_id, story_id) values ('${uid(1)}','s1'), ('${uid(2)}','s2'); insert into ig_collect_runs (job) values ('daily');`);
  const as = async (role, cc) => { await db.exec(`reset role; select set_config('test.role','${role}',false), set_config('test.cc','${cc}',false); set role authenticated;`);
    const n = []; for (const t of ["creator_daily_metrics", "ig_story_metrics", "ig_collect_runs"]) n.push((await one(db, `select count(*)::int n from ${t}`)).n); return n; };
  assert.deepEqual(await as("admin", ""), [2, 2, 1]);
  assert.deepEqual(await as("creator", uid(1)), [1, 1, 0]);
  assert.deepEqual(await as("brand", ""), [0, 0, 0]);
  for (const f of ["ccos_merge_ig_duplicates()", "ccos_ig_duplicate_pairs()", "ccos_latest_metrics('{}')"]) await assert.rejects(db.query(`select * from ${f}`), /permission denied/);
  await assert.rejects(db.query("insert into creator_daily_metrics (creator_id, date) values ($1,'2026-12-02')", [uid(1)]), /row-level security/);
});
