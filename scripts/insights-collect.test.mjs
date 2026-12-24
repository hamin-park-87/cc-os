// 매일 04시 수집 흐름 테스트 (요청서 ⑦-2). 인스타 응답과 DB는 모두 가짜 — 실제 API를 부르지 않음.
import "./_ts-hooks.mjs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "./_fake-db.mjs";
const C = await import("../src/lib/ig/collect.ts");
const { fetchEngaged } = await import("../src/lib/ig/insights.ts");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const iso = (days) => new Date(Date.now() - days * 86400000).toISOString().replace(/\.\d+Z/, "+0000");
const day = (days) => new Date(Date.now() + 9 * 3600000 - days * 86400000).toISOString().slice(0, 10);
const total = (name, value) => ({ name, total_value: { value } });
/** 가짜 인스타. over(url) 가 값을 주면 그 응답을 씀 */
function ig(over = () => null) {
  const urls = [];
  globalThis.fetch = async (u) => {
    const url = new URL(String(u)); urls.push(url);
    const p = url.pathname.replace(/^\/v\d+\.\d\//, ""), metric = url.searchParams.get("metric") ?? "";
    let j = over(p, metric, url);
    if (!j) {
      if (p === "me/media") j = { data: [{ id: "m1", permalink: "https://www.instagram.com/reel/A/", media_type: "VIDEO", media_product_type: "REELS", timestamp: iso(2) }] };
      else if (p === "me") j = { followers_count: 500 };
      else if (p === "m1/insights") j = { data: [{ name: "views", values: [{ value: 90 }] }, { name: "reach", values: [{ value: 40 }] }] }; // saved 없음
      else if (metric.includes("demographics")) j = { data: [] };
      else if (metric === "follows_and_unfollows") j = { data: [{ name: metric, total_value: { breakdowns: [{ results: [{ dimension_values: ["FOLLOWER"], value: 12 }, { dimension_values: ["NON_FOLLOWER"], value: 3 }] }] } }] };
      else j = { data: metric.split(",").filter((m) => m !== "views").map((m) => total(m, 7)) }; // views 없음
    }
    return { ok: !j.error, json: async () => j };
  };
  return urls;
}
const acct = (id, o = {}) => ({ creator_id: id, token: "tok-" + id, ig_user_id: "u-" + id, status: "active", expires_at: null, fail_count: 0, last_error_at: null, backfill_done_at: "2026-01-01", last_periodic_at: new Date().toISOString(),
  last_account_month: C.prevMonth(), last_recent_at: null, last_daily_at: null, daily_backfill_date: null, daily_backfill_done: true, last_story_at: null, ...o });
const base = (accts, creators) => ({ ig_accounts: accts, creators: creators ?? accts.map((a) => ({ id: a.creator_id, contract_state: "active", dormant: false })), contents: [], content_metric_snapshots: [], creator_daily_metrics: [], ig_collect_runs: [], content_insight_requests: [] });
const run = (db, ms = 60000) => C.runDaily(db, Date.now() + ms);

test("최근 14일 게시물과 일별 3일치를 저장. 값이 없는 지표는 0이 아니라 저장하지 않음", async () => {
  ig(); const db = fakeDb(base([acct("a")]));
  await run(db);
  const m = db.tables.content_metric_snapshots.find((r) => r.reach === 40);
  assert.equal(m.views, 90); assert.equal("saved" in m, false);
  assert.deepEqual(db.tables.creator_daily_metrics.map((r) => r.date).sort(), [day(3), day(2), day(1)]);
  const d = db.tables.creator_daily_metrics[0];
  assert.deepEqual([d.follows, d.unfollows, d.reach], [12, 3, 7]); assert.equal(d.views ?? null, null);
  assert.ok(db.tables.ig_accounts[0].last_recent_at && db.tables.ig_accounts[0].last_daily_at);
  assert.equal(db.tables.ig_collect_runs.length, 1); assert.ok(db.tables.ig_collect_runs[0].finished_at);
});

test("계약종료 CC는 정기·일별·월간을 멈추고 이미 올린 PR의 D+7만 받음. 휴면 CC는 계속 받음", async () => {
  ig(); const db = fakeDb(base([acct("end", { last_account_month: null, last_periodic_at: null }), acct("dor")], [{ id: "end", contract_state: "ended" }, { id: "dor", contract_state: "active", dormant: true }]));
  db.tables.contents.push({ id: "p", creator_id: "end", kind: "pr", status: "uploaded", ig_media_id: "m1", published_at: day(8), posted_at: null });
  await run(db);
  assert.deepEqual([...new Set(db.tables.creator_daily_metrics.map((r) => r.creator_id))], ["dor"]);
  assert.equal(db.tables.ig_accounts[0].last_account_month, null);
  assert.equal(db.tables.content_metric_snapshots.find((r) => r.content_id === "p").milestone, "d7");
});

test("오래 밀린 CC부터 처리", async () => {
  const urls = ig(); const db = fakeDb(base([acct("new", { last_recent_at: "2026-12-20T00:00:00Z" }), acct("old", { last_recent_at: "2026-12-01T00:00:00Z" }), acct("never")]));
  await run(db);
  assert.deepEqual(urls.filter((u) => u.pathname.endsWith("me/media")).map((u) => u.searchParams.get("access_token")), ["tok-never", "tok-old", "tok-new"]);
});

test("한 CC가 끊겨도 나머지는 계속. 호출 한도를 넘으면 멈춤", async () => {
  ig((p, m, u) => u.searchParams.get("access_token") === "tok-bad" ? { error: { code: 190, message: "expired" } } : null);
  const db = fakeDb(base([acct("bad"), acct("ok")]));
  await run(db);
  assert.equal(db.tables.ig_accounts[0].status, "disconnected"); assert.equal(db.tables.creator_daily_metrics.length, 3);
  const urls = ig(() => ({ error: { code: 4, message: "limit" } }));
  const db2 = fakeDb(base([acct("a"), acct("b")])); await run(db2);
  assert.equal(urls.length, 1); assert.equal(db2.tables.ig_accounts[1].status, "active");
});

test("SQL 실행 전(새 칸·표 없음)에도 기존 수집이 멈추지 않음", async () => {
  ig(); const db = fakeDb(base([acct("a")]), { missing: { ig_accounts: ["last_recent_at"], contents: ["posted_at"], content_metric_snapshots: ["is_late"] }, missingTables: ["creator_daily_metrics", "ig_collect_runs"] });
  const log = await run(db);
  assert.equal(db.tables.content_metric_snapshots.length, 1);
  assert.equal(log.v4Ready, false); assert.equal(db.tables.ig_accounts[0].status, "active");
});

test("일별 과거분: 7일 연속 값이 없으면 그만두고 완료로 표시", async () => {
  const limit = Date.now() / 1000 - 20 * 86400;
  ig((p, m, u) => p.startsWith("u-") && Number(u.searchParams.get("since")) < limit ? { data: [] } : null);
  const db = fakeDb(base([acct("a", { daily_backfill_done: false })]));
  await run(db);
  assert.equal(db.tables.ig_accounts[0].daily_backfill_done, true);
  const n = db.tables.creator_daily_metrics.length; assert.ok(n >= 18 && n <= 20, String(n));
});

test("반응한 사람 구성: 되는 기간을 찾아 쓰고, 안 되면 사유만 남김", async () => {
  ig((p, m, u) => m === "engaged_audience_demographics" ? (u.searchParams.get("timeframe") === "this_month" ? { error: { code: 100, message: "bad timeframe" } } : { data: [{ total_value: { breakdowns: [{ dimension_keys: ["age", "gender"], results: [{ dimension_values: ["18-24", "F"], value: 9 }] }] } }] }) : null);
  assert.equal((await fetchEngaged("t", "u")).timeframe, "this_week");
  ig(() => ({ error: { code: 10, message: "no permission" } }));
  const r = await fetchEngaged("t", "u"); assert.equal(r.data, null); assert.match(r.errors.join(), /no permission/);
});

test("월간 수집: 반응한 사람 구성이 실패해도 팔로워 구성은 저장", async () => {
  const demo = { data: [{ total_value: { breakdowns: [{ dimension_keys: ["age", "gender"], results: [{ dimension_values: ["18-24", "F"], value: 80 }, { dimension_values: ["18-24", "M"], value: 20 }, { dimension_values: ["18-24", "U"], value: 100 }] }] } }] };
  ig((p, m, u) => m === "follower_demographics" && u.searchParams.get("breakdown") === "age,gender" ? demo : m === "engaged_audience_demographics" ? { error: { code: 100, message: "x" } } : null);
  const db = fakeDb({ ...base([acct("a", { last_account_month: null })]), audience_snapshots: [], creator_account_snapshots: [] });
  await run(db);
  assert.deepEqual([db.tables.audience_snapshots[0].female_pct, db.tables.audience_snapshots[0].gender_unknown_pct], [80, 50]);
  assert.equal(db.tables.creator_account_snapshots[0].followers ?? null, null);
  assert.equal(db.tables.ig_accounts[0].last_account_month, C.prevMonth());
});
