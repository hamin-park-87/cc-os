// 과거 데이터 채우기 테스트 (요청서 ⑨-1). 인스타 응답과 DB는 모두 가짜 — 실제 API를 부르지 않음.
import "./_ts-hooks.mjs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = {};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
const { NextRequest } = await import("next/server");
const A = await import("../src/lib/ig/archive.ts");
const { runDaily, jstToday, prevMonth } = await import("../src/lib/ig/collect.ts");
const R = await import("../src/lib/ig/rules.ts");
const scorecard = await import("../src/app/api/scorecard/route.ts"), archiveApi = await import("../src/app/api/ig/archive/route.ts");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const T = jstToday(), ago = (n) => R.addDays(T, -n), SINCE = "2026-06-01";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, CC = uid(1), CC2 = uid(2);
const reel = (id, day) => ({ id, permalink: `https://www.instagram.com/reel/${id}/`, caption: `글 ${id}`, media_type: "VIDEO", media_product_type: "REELS", timestamp: `${day}T03:00:00+0000`, thumbnail_url: "" });
/** 가짜 인스타. asked: 물어본 [토큰, 날짜 또는 달] */
function ig({ media = [], over = () => null } = {}) {
  const asked = [], calls = [];
  globalThis.fetch = async (u) => {
    const url = new URL(String(u)), p = url.pathname.replace(/^\/v\d+\.\d+\//, ""), metric = url.searchParams.get("metric") ?? "", tok = url.searchParams.get("access_token");
    const since = Number(url.searchParams.get("since")), until = Number(url.searchParams.get("until")), day = since ? R.jstDay(new Date(since * 1000).toISOString()) : null;
    calls.push({ p, metric, tok, day, until });
    let j = over({ p, metric, tok, day });
    if (!j && p === "me/media") j = { data: media };
    if (!j && p === "me") j = { followers_count: 500 };
    if (!j && /insights$/.test(p) && !day) j = { data: [{ name: "views", values: [{ value: 9000 }] }, { name: "reach", values: [{ value: 800 }] }, { name: "saved", values: [{ value: 8 }] }] };
    if (!j && metric === "follows_and_unfollows") j = { data: [{ name: metric, total_value: { breakdowns: [{ results: [{ dimension_values: ["FOLLOWER"], value: 5 }, { dimension_values: ["NON_FOLLOWER"], value: 2 }] }] } }] };
    if (!j && metric === "reach" && url.searchParams.get("breakdown")) j = { data: [{ name: "reach", total_value: { value: 90, breakdowns: [{ results: [{ dimension_values: ["FOLLOWER"], value: 10 }, { dimension_values: ["NON_FOLLOWER"], value: 80 }] }] } }] };
    if (!j) j = { data: metric.split(",").map((name) => ({ name, total_value: { value: 7 } })) };
    if (metric.startsWith("reach,") && !j.error) asked.push([tok, day]);
    return { ok: !j.error, json: async () => j };
  };
  return { asked, calls };
}
const acct = (id, o = {}) => ({ creator_id: id, token: "tok-" + id, ig_user_id: "u", status: "active", backfill_done_at: "2026-12-01", daily_backfill_done: true, daily_backfill_date: "2026-09-01", last_account_month: prevMonth(), last_periodic_at: new Date().toISOString(), archive_done: false, archive_empty: [], ...o });
const cr = (id, o = {}) => ({ id, name: "cc" + id.slice(-1), code: "CC00" + id.slice(-1), status: "active", dormant: false, category: null, contract_state: "active", contract_date: "2026-08-01", contract_end: null, contract_ended_on: null, monthly_quota: 4, ...o });
const settledRow = (id, date, o = {}) => ({ creator_id: id, date, reach: 1, follows: 1, unfollows: 1, captured_at: `${R.addDays(date, 4)}T00:00:00Z`, ...o });
const tables = (accts, creators, o = {}) => ({ ig_accounts: accts, creators, contents: [], content_metric_snapshots: [], creator_daily_metrics: [], creator_account_snapshots: [], ig_collect_runs: [], content_insight_requests: [], ...o });
const far = () => Date.now() + 60000;
const dates = (db, id = CC) => db.tables.creator_daily_metrics.filter((r) => r.creator_id === id).map((r) => r.date).sort();
const span = (a, b) => Array.from({ length: R.diffDays(a, b) + 1 }, (_, i) => R.addDays(a, i));

test("범위: 6/1부터, 계약일이 더 빠르면 계약일부터. 계약이 끝났으면 종료일까지, 종료일을 모르면 받지 않음", () => {
  const s = (o) => R.archiveScope(o, "2027-01-10");
  assert.deepEqual(s({ contract_date: "2026-08-01", contract_state: "active", contract_end: "2027-03-31" }), { since: SINCE, until: null, lastDay: "2027-01-07" });
  assert.equal(s({ contract_date: "2026-04-15" }).since, "2026-04-15"); assert.equal(s({ contract_date: null }).since, SINCE);
  assert.equal(s({ contract_date: "2020-01-01" }).since, "2025-01-11"); // 2년 전까지만
  assert.deepEqual(s({ contract_state: "ended", contract_ended_on: "2026-12-31" }), { since: SINCE, until: "2026-12-31", lastDay: "2026-12-31" });
  assert.equal(R.archiveScope({ contract_state: "ended", contract_ended_on: "2026-12-31" }, "2027-01-01").lastDay, "2026-12-29"); // 숫자가 확정된 날까지만
  assert.equal(s({ contract_state: "ended" }), null);
});

test("일별: 9/1에서 완료로 표시된 CC도 6/1까지 이어짐. 이미 받은 날은 다시 받지 않음", async () => {
  const { asked } = ig(), have = span("2026-09-01", ago(3)).filter((d) => d !== "2026-10-10");
  const db = fakeDb(tables([acct(CC)], [cr(CC)], { creator_daily_metrics: have.map((d) => settledRow(CC, d)) }));
  await A.runArchive(db, far());
  assert.deepEqual(asked.map((x) => x[1]).sort(), [...span(SINCE, "2026-08-31"), "2026-10-10"]); // 중간에 빠진 날도 채움
  assert.deepEqual(dates(db), span(SINCE, ago(3)));
  const a = db.tables.ig_accounts[0]; assert.deepEqual([a.archive_done, a.archive_since, a.archive_date], [true, SINCE, SINCE]);
  asked.length = 0; await A.runArchive(db, far()); assert.equal(asked.length, 0);
});

test("일별: 하루치가 덜 모였을 때 받은 값(48시간 안)은 확정된 뒤 다시 받음", () => {
  const s = { since: "2026-12-01", until: "2026-12-03", lastDay: "2026-12-03" };
  const at = (date, captured_at) => ({ date, captured_at });
  assert.deepEqual(A.missingDays(s, [at("2026-12-01", "2026-12-03T19:00:00Z"), at("2026-12-02", "2026-12-04T19:00:00Z"), at("2026-12-03", "2026-12-04T19:00:00Z")], []), ["2026-12-03"]);
  assert.deepEqual(A.missingDays(s, [], ["2026-12-02"]), ["2026-12-03", "2026-12-01"]);
});

test("중간에 멈춰도 이어서 받음. 시작일이 더 빨라지면 완료된 CC도 다시 이어짐", async () => {
  let n = 0;
  const { asked } = ig({ over: ({ metric, day }) => (metric.startsWith("reach,") && day && ++n === 6 ? { error: { code: 4, message: "limit" } } : null) });
  const db = fakeDb(tables([acct(CC)], [cr(CC)]));
  const r = await A.runArchive(db, far());
  assert.equal(r.rateLimited, true); assert.equal(dates(db).length, 5);
  assert.deepEqual([db.tables.ig_accounts[0].status, db.tables.ig_accounts[0].archive_done, db.tables.ig_accounts[0].archive_date], ["active", false, dates(db)[0]]); // 한도는 연결 오류가 아님
  const first = asked.map((x) => x[1]); asked.length = 0;
  await A.runArchive(db, far());
  assert.deepEqual(asked.map((x) => x[1]).filter((d) => first.includes(d)), []); assert.deepEqual(dates(db), span(SINCE, ago(3)));
  db.tables.creators[0].contract_date = "2026-05-20"; asked.length = 0;
  await A.runArchive(db, far()); assert.deepEqual(asked.map((x) => x[1]).sort(), span("2026-05-20", "2026-05-31"));
});

test("값이 없는 날은 0으로 채우지 않고 따로 적어 두고, 다음 날 다시 묻지 않음", async () => {
  const none = ago(10), { asked } = ig({ over: ({ day }) => (day === none ? { data: [] } : null) });
  const db = fakeDb(tables([acct(CC)], [cr(CC)])); await A.runArchive(db, far());
  assert.ok(!dates(db).includes(none)); assert.deepEqual(db.tables.ig_accounts[0].archive_empty, [none]); assert.equal(db.tables.ig_accounts[0].archive_done, true);
  asked.length = 0; await A.runArchive(db, far()); assert.equal(asked.length, 0);
});

test("CC마다 나눠서 진행: 한 명이 시간을 다 쓰지 않음. 한 명이 끊겨도 나머지는 계속", async (t) => {
  // 시계를 멈추고, 인스타를 한 번 부를 때마다 10밀리초씩만 가게 함 → 컴퓨터가 빠르든 느리든 같은 결과
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { asked } = ig({ over: () => { t.mock.timers.tick(10); return null; } }); const db = fakeDb(tables([acct(CC), acct(CC2)], [cr(CC), cr(CC2)]));
  await A.runArchive(db, far(), 25); // 한 번에 아주 조금씩
  const order = asked.map((x) => x[0]), turns = order.filter((x, i) => x !== order[i - 1]).length;
  assert.ok(turns > 20, `차례가 ${turns}번뿐`); // 두 명이 번갈아 받음 (한 명이 다 받은 뒤 다음으로 가면 2번)
  assert.deepEqual([dates(db), dates(db, CC2)], [span(SINCE, ago(3)), span(SINCE, ago(3))]);
  ig({ over: ({ tok }) => (tok === "tok-" + CC ? { error: { code: 190, message: "expired" } } : null) });
  const db2 = fakeDb(tables([acct(CC), acct(CC2)], [cr(CC), cr(CC2)])); await A.runArchive(db2, far());
  assert.equal(db2.tables.ig_accounts[0].status, "disconnected"); assert.equal(dates(db2, CC2).length, span(SINCE, ago(3)).length); assert.equal(dates(db2, CC).length, 0);
});

test("계약이 끝난 CC: 6/1~종료일만. 종료일 뒤의 일별·게시물·월은 받지 않음", async () => {
  const { calls } = ig({ media: [reel("late", "2026-10-21"), reel("in", "2026-10-20"), reel("jun", "2026-06-05")] });
  const db = fakeDb(tables([acct(CC, { backfill_done_at: null })], [cr(CC, { contract_state: "ended", contract_ended_on: "2026-10-20" })]));
  await A.runArchive(db, far());
  assert.deepEqual(dates(db), span(SINCE, "2026-10-20"));
  assert.deepEqual(db.tables.contents.map((c) => c.ig_media_id).sort(), ["in", "jun"]); assert.ok(!calls.some((c) => c.p.startsWith("late")));
  assert.deepEqual(db.tables.creator_account_snapshots.map((r) => r.metrics_month), ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10"]);
  const end = Date.parse("2026-10-21T00:00:00+09:00") / 1000; assert.ok(calls.every((c) => !c.until || c.until <= end));
  assert.equal(db.tables.ig_accounts[0].archive_done, true);
});

test("연동이 없거나 끊긴 CC, 종료일을 모르는 CC는 받지 않음 (받을 수 없음)", async () => {
  const { calls } = ig(); const db = fakeDb(tables([acct(CC, { status: "disconnected" }), acct(CC2)], [cr(CC), cr(CC2, { contract_state: "ended" })]));
  await A.runArchive(db, far()); assert.equal(calls.length, 0);
  assert.deepEqual([(await A.archiveProgress(db, CC)).state, (await A.archiveProgress(db, CC2)).state, (await A.archiveProgress(db, uid(9))).state], ["no_link", "no_end", "no_link"]);
});

test("게시물: 도달이 없는 것만, 지금 값(누적)을 과거분 표시로 저장. D+7·D+30·정기로 저장하지 않고 기존 값·PR 카드를 고치지 않음", async () => {
  const media = [reel("recent", ago(5)), reel("prlink", "2026-07-03"), reel("has", "2026-07-02"), reel("none", "2026-07-01"), reel("new", "2026-06-10")]; ig({ media });
  const contents = [{ id: "pr", creator_id: CC, kind: "pr", status: "planned", ig_media_id: null, permalink: "https://instagram.com/p/prlink/", published_at: null, year_month: "2026-07" },
    { id: "has", creator_id: CC, kind: "deal", status: "uploaded", ig_media_id: "has", permalink: "x", published_at: "2026-07-05" }, { id: "none", creator_id: CC, kind: "own", status: "uploaded", ig_media_id: "none", permalink: "y", published_at: "2026-07-01" }];
  const before = JSON.stringify(contents), old = { content_id: "has", captured_at: "2026-07-12T12:00:00Z", milestone: "d7", reach: 5, views: 10 };
  const db = fakeDb(tables([acct(CC)], [cr(CC)], { contents, content_metric_snapshots: [{ ...old }, { content_id: "none", captured_at: "2026-09-01T00:00:00Z", likes: 3 }] }));
  await A.runArchive(db, far());
  assert.equal(JSON.stringify(db.tables.contents.slice(0, 3)), before);
  assert.deepEqual(db.tables.contents.slice(3).map((c) => [c.ig_media_id, c.kind, c.from_archive, c.published_at]), [["new", "own", true, "2026-06-10"]]);
  const snaps = db.tables.content_metric_snapshots; assert.deepEqual(snaps[0], old); assert.equal(snaps.length, 5);
  for (const s of snaps.slice(2)) { assert.equal(s.source, "archive"); assert.equal(s.milestone ?? null, null); assert.equal(s.reach, 800); assert.equal(s.captured_at.slice(0, 10), new Date().toISOString().slice(0, 10)); }
  await A.runArchive(db, far()); assert.equal(snaps.length, 5); assert.equal(db.tables.contents.length, 4);
});

test("게시물 목록을 끝까지 받지 못하면 완료로 표시하지 않음", async () => {
  const f = ig({ media: [reel("a", "2026-07-01")], over: ({ p }) => (p === "me/media" ? { data: [reel("a", "2026-07-01")], paging: { next: "https://graph.instagram.com/v1.0/next" } } : p === "next" ? { error: { code: 2, message: "temporary" } } : null) }); void f;
  const db = fakeDb(tables([acct(CC)], [cr(CC)])); await A.runArchive(db, far());
  assert.equal(db.tables.ig_accounts[0].archive_posts_at ?? null, null); assert.ok(!db.tables.ig_accounts[0].archive_done); assert.match(db.tables.ig_accounts[0].archive_error, /temporary/);
});

test("월간: 없는 달만 소급 표시로. 그 행의 팔로워는 그대로, 팔로워 구성은 요청하지 않음", async () => {
  const { calls } = ig(); const months = R.addDays(prevMonth() + "-01", -1).slice(0, 7);
  const db = fakeDb(tables([acct(CC)], [cr(CC)], { creator_account_snapshots: [{ creator_id: CC, date: "2026-10-01", followers: 777 }, { creator_id: CC, date: "2026-09-01", metrics_month: "2026-09", reach: 1 }] }));
  await A.runArchive(db, far());
  const rows = db.tables.creator_account_snapshots, by = Object.fromEntries(rows.map((r) => [r.date, r]));
  assert.deepEqual([by["2026-10-01"].followers, by["2026-10-01"].metrics_source, by["2026-10-01"].reach], [777, "archive", 90]);
  assert.deepEqual([by["2026-09-01"].reach, by["2026-09-01"].metrics_source ?? null], [1, null]); assert.ok(rows.every((r) => r.date === "2026-10-01" || r.followers === undefined));
  assert.equal(rows.map((r) => r.metrics_month).sort().at(-1), months); // 지난달은 매일 수집이 받음
  assert.ok(!calls.some((c) => /demographics/.test(c.metric))); assert.equal(db.tables.audience_snapshots, undefined);
});

test("숫자가 바뀌지 않음: 과거분을 채우기 전과 후의 평가 결과가 완전히 같고, PR 카드·안건도 그대로", async () => {
  ig({ media: [reel("own2", "2026-08-20"), reel("own1", "2026-08-10"), reel("pr1", "2026-09-02"), reel("d1", "2026-09-10")] });
  const admin = uid(90);
  const T0 = { ...tables([acct(CC)], [cr(CC)]), profiles: [{ id: admin, role: "admin", status: "active" }], brands: [{ id: "b", name: "abib", monthly_amount: 1000 }], assignments: [{ brand_id: "b", creator_id: CC, year_month: "2026-09", quota: 2 }],
    deals: [{ id: "deal", creator_id: CC, brand: "x", fee: 50000, share_company: 50, content_id: "d1" }], creator_follower_snapshots: [{ creator_id: CC, date: "2026-09-01", followers: 100, captured_at: "2026-09-01T00:00:00Z" }], creator_quota_periods: [], creator_reviews: [], creator_gate_events: [], party_contracts: [],
    contents: [{ id: "pr1", creator_id: CC, kind: "pr", status: "uploaded", ig_media_id: "pr1", permalink: "p", published_at: "2026-09-02", posted_at: null, year_month: "2026-09", brand_id: "b", planned_date: "2026-09-03" }, { id: "pr0", creator_id: CC, kind: "pr", status: "planned", ig_media_id: null, permalink: null, published_at: null, year_month: "2026-09", brand_id: "b" },
      { id: "d1", creator_id: CC, kind: "deal", status: "uploaded", ig_media_id: "d1", permalink: "d", published_at: "2026-09-10", posted_at: null }],
    content_metric_snapshots: [{ content_id: "pr1", captured_at: "2026-09-09T12:00:00Z", milestone: "d7", views: 300 }, { content_id: "d1", captured_at: "2026-12-01T00:00:00Z", views: 40 }] };
  const db = fakeDb(T0); Object.assign(globalThis.__fakeSupabase, { db, users: { t: admin }, uploads: [] });
  const get = async (to) => { const r = await scorecard.GET(new NextRequest(`https://os.example.com/api/scorecard?to=${to}`, { headers: { authorization: "Bearer t" } })); assert.equal(r.status, 200); return r.json(); };
  const before = [await get("2026-12"), await get("2026-08")], cards = JSON.stringify(T0.contents), deals = JSON.stringify(T0.deals);
  assert.equal(before[0].rows[0].quota.achieved, 2);
  await A.runArchive(db, far());
  assert.equal(T0.contents.length, 5); assert.ok(T0.content_metric_snapshots.length > 2); assert.ok(T0.creator_account_snapshots.some((r) => r.reach_followers != null)); // 실제로 채워짐
  assert.deepEqual([await get("2026-12"), await get("2026-08")], before);
  assert.equal(JSON.stringify(T0.contents.slice(0, 3)), cards); assert.equal(JSON.stringify(T0.deals), deals);
});

test("매일 수집이 먼저: 끝나지 않았거나 한도에 걸린 날은 과거분을 받지 않음. 매일 수집은 과거분 작업을 부르지 않음", async () => {
  const { calls } = ig(), now = new Date().toISOString();
  for (const runs of [[], [{ job: "daily", started_at: now, finished_at: null }], [{ job: "daily", started_at: now, finished_at: now, log: { rateLimited: true } }], [{ job: "daily", started_at: "2026-01-01T00:00:00Z", finished_at: now }]]) {
    const r = await A.archiveJob(fakeDb(tables([acct(CC)], [cr(CC)], { ig_collect_runs: runs })), far()); assert.ok(r.archive.skipped);
  }
  assert.equal(calls.length, 0);
  const db = fakeDb(tables([acct(CC)], [cr(CC)]));
  await runDaily(db, far()); assert.deepEqual(dates(db), [ago(3), ago(2), ago(1)]);
  const r = await A.archiveJob(db, far()); assert.equal(r.archive.results[0].done, true); assert.equal(dates(db)[0], SINCE);
});

test("SQL 실행 전이면 아무것도 하지 않고, 기존 화면(평가)은 그대로 동작", async () => {
  const { calls } = ig(), db = fakeDb({ ...tables([acct(CC)], [cr(CC)]), profiles: [{ id: "u", role: "admin", status: "active" }] }, { missing: { ig_accounts: ["archive_since"], contents: ["from_archive"], creator_account_snapshots: ["metrics_source"] } });
  assert.deepEqual(await A.runArchive(db, far()), { ready: false }); assert.equal(calls.length, 0); assert.equal((await A.archiveProgress(db, CC)).state, "not_ready");
  Object.assign(globalThis.__fakeSupabase, { db, users: { t: "u" }, uploads: [] });
  assert.equal((await scorecard.GET(new NextRequest("https://x.example.com/api/scorecard", { headers: { authorization: "Bearer t" } }))).status, 200);
});

test("모두 0인 날이 7일 이상 이어지면 「확인 필요」. 6일이거나 값이 비어 있는 날은 아님", () => {
  const z = (d) => ({ date: d, reach: 0, views: 0, follows: null }), days = span("2026-07-01", "2026-07-07");
  assert.deepEqual(R.zeroRuns(days.map(z)), [["2026-07-01", "2026-07-07"]]); assert.deepEqual(R.zeroRuns(days.slice(1).map(z)), []);
  assert.deepEqual(R.zeroRuns(days.map((date) => ({ date, reach: null }))), []); assert.deepEqual(R.zeroRuns(days.map((d, i) => ({ ...z(d), reach: i === 3 ? 1 : 0 }))), []);
});

test("권한·진행 상황: 운영진만. 며칠까지 받았는지와 남은 날짜를 돌려주고 토큰은 없음", async () => {
  ig(); const db = fakeDb({ ...tables([acct(CC)], [cr(CC)], { creator_daily_metrics: span("2026-09-01", ago(3)).map((d) => settledRow(CC, d)) }), profiles: [{ id: "ad", role: "admin", status: "active" }, { id: "ah", role: "ahchannel", status: "active" }, { id: "cc", role: "creator", status: "active" }] });
  Object.assign(globalThis.__fakeSupabase, { db, users: { ad: "ad", ah: "ah", cc: "cc" }, uploads: [] });
  const get = (t) => archiveApi.GET(new NextRequest(`https://x.example.com/api/ig/archive?creatorId=${CC}`, { headers: { authorization: "Bearer " + t } }));
  const post = (t) => archiveApi.POST(new NextRequest("https://x.example.com/api/ig/archive", { method: "POST", body: JSON.stringify({ creatorId: CC }), headers: { authorization: "Bearer " + t } }));
  for (const t of ["ah", "cc"]) { assert.equal((await get(t)).status, 403); assert.equal((await post(t)).status, 403); }
  const j = await (await get("ad")).json(); assert.deepEqual([j.progress.reached, j.progress.left, j.progress.done], ["2026-09-01", 92, false]);
  const p = await (await post("ad")).json(); assert.equal(p.done, true); assert.doesNotMatch(JSON.stringify([j, p]), /tok-/);
});
