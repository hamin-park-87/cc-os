// 스토리 수집 테스트 (요청서 ⑦-4). 인스타 응답과 DB는 모두 가짜
import "./_ts-hooks.mjs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "./_fake-db.mjs";
const { runStories } = await import("../src/lib/ig/stories.ts");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const val = (name, value) => ({ name, values: [{ value }] });
const nav = (o) => ({ data: [{ name: "navigation", total_value: { breakdowns: [{ results: Object.entries(o).map(([k, value]) => ({ dimension_values: [k], value })) }] } }] });
function ig(over = () => null) {
  const urls = [];
  globalThis.fetch = async (u) => {
    const url = new URL(String(u)); urls.push(url);
    const p = url.pathname.replace(/^\/v\d+\.\d\//, ""), metric = url.searchParams.get("metric") ?? "";
    const j = over(p, metric, url) ?? (p.endsWith("/stories") ? { data: [{ id: "s1", timestamp: "2026-12-24T01:00:00+0000" }] }
      : metric === "navigation" ? nav({ tap_forward: 5, TAP_EXIT: 2 }) : { data: [val("views", 30), val("reach", 20), val("shares", 0)] });
    return { ok: !j.error, json: async () => j };
  };
  return urls;
}
const acct = (id, o = {}) => ({ creator_id: id, token: "tok-" + id, ig_user_id: "u-" + id, status: "active", last_story_at: null, story_error: null, ...o });
const db0 = (accts, creators = accts.map((a) => ({ id: a.creator_id, contract_state: "active" }))) => ({ ig_accounts: accts, creators, ig_story_metrics: [], ig_collect_runs: [] });
const run = (db) => runStories(db, Date.now() + 60000);

test("같은 스토리는 한 줄을 갱신. 없는 지표는 0으로 저장하지 않음. 답장·이미지는 저장하지 않음", async () => {
  const db = fakeDb(db0([acct("a")]));
  const urls = ig(); await run(db);
  ig((p, m) => (p === "s1/insights" && m !== "navigation" ? { data: [val("views", 44)] } : null)); await run(db);
  assert.equal(db.tables.ig_story_metrics.length, 1);
  const s = db.tables.ig_story_metrics[0];
  assert.deepEqual([s.views, s.reach, s.shares, s.tap_forward, s.tap_exit, s.tap_back ?? null, s.follows ?? null, s.insufficient], [44, 20, 0, 5, 2, null, null, false]);
  assert.ok(!urls.some((u) => /replies|media_url|thumbnail/.test(u.search)));
  assert.ok(db.tables.ig_accounts[0].last_story_at);
});

test("시청자 5명 미만 오류는 실패가 아니라 「데이터 부족」. 이미 받은 값은 지우지 않음", async () => {
  const few = (p) => (p === "s1/insights" ? { error: { code: 10, message: "(#10) Not enough viewers for the media to show insights" } } : null);
  const db = fakeDb(db0([acct("a")]));
  ig(few); await run(db);
  assert.equal(db.tables.ig_story_metrics[0].insufficient, true); assert.equal(db.tables.ig_story_metrics[0].views ?? null, null);
  assert.equal(db.tables.ig_accounts[0].story_error, null); assert.equal(db.tables.ig_accounts[0].status, "active");
  ig(); await run(db); assert.deepEqual([db.tables.ig_story_metrics[0].insufficient, db.tables.ig_story_metrics[0].views], [false, 30]);
  ig(few); await run(db); assert.deepEqual([db.tables.ig_story_metrics[0].insufficient, db.tables.ig_story_metrics[0].views], [false, 30]);
});

test("권한이 없으면 사유만 남기고 연결 상태는 그대로. 다른 CC는 계속", async () => {
  ig((p, m, u) => (u.searchParams.get("access_token") === "tok-a" ? { error: { code: 10, message: "permission denied access_token=SECRET" } } : null));
  const db = fakeDb(db0([acct("a"), acct("b")])); await run(db);
  assert.equal(db.tables.ig_accounts[0].status, "active"); assert.match(db.tables.ig_accounts[0].story_error, /permission/); assert.ok(!/SECRET/.test(JSON.stringify(db.tables)));
  assert.deepEqual(db.tables.ig_story_metrics.map((s) => s.creator_id), ["b"]);
});

test("계약종료 CC는 받지 않고, 호출 한도면 멈추고, SQL 실행 전이면 아무것도 하지 않음", async () => {
  let urls = ig(); await run(fakeDb(db0([acct("end")], [{ id: "end", contract_state: "ended" }]))); assert.equal(urls.length, 0);
  urls = ig(() => ({ error: { code: 4, message: "limit" } })); await run(fakeDb(db0([acct("a"), acct("b")]))); assert.equal(urls.length, 1);
  urls = ig(); await run(fakeDb(db0([acct("a")]), { missing: { ig_accounts: ["last_story_at"] } })); assert.equal(urls.length, 0);
});
