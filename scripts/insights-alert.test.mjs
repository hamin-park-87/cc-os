// 연동 끊김 알림 테스트 (요청서 ⑩-B-3). 슬랙과 DB는 모두 가짜 — 실제로 보내지 않음.
import "./_ts-hooks.mjs";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = {};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x", SLACK_BOT_TOKEN: "xoxb-test", CRON_SECRET: "cron-secret" });
const { NextRequest } = await import("next/server");
const { igIssue } = await import("../src/lib/ig/issue.ts");
const { alertJob } = await import("../src/lib/ig/alert.ts");
const { addDays } = await import("../src/lib/ig/rules.ts");
const route = await import("../src/app/api/ig/alert-cron/route.ts");

const realFetch = globalThis.fetch;
let posts, slackOk; // 슬랙에 실제로 올라간 글
beforeEach(() => {
  posts = []; slackOk = true;
  globalThis.fetch = async (url, init) => { assert.equal(String(url), "https://slack.com/api/chat.postMessage"); if (slackOk) posts.push(JSON.parse(init.body)); return { ok: true, json: async () => (slackOk ? { ok: true, ts: "1.1" } : { ok: false, error: "not_in_channel" }) }; };
});
afterEach(() => { globalThis.fetch = realFetch; });

const jst = (day, time) => Date.parse(`2027-01-${String(day).padStart(2, "0")}T${time}:00+09:00`), iso = (ms) => new Date(ms).toISOString();
const SECRET = { token: "IGcanarytoken0123456789abcdef", error: "unknown: canary raw error text" };
const cc = (n, o = {}) => ({ id: "id" + n, code: "CC00" + n, name: "cc" + n, handle: "@handle" + n, contract_state: "active", ...o });
const link = (n, status, o = {}) => ({ creator_id: "id" + n, status, linked_at: "2026-11-01T00:00:00+00:00", fail_count: 0, last_error: status === "active" ? null : SECRET.error, token: SECRET.token, ...o });
/** DB 함수 ccos_ig_alerts() 가 돌려주는 모양 그대로 (supabase/ig_insights_v3.sql) */
const alerts = (T) => () => T.ig_accounts.flatMap((a) => {
  const c = T.creators.find((x) => x.id === a.creator_id), who = { cc: c.code, name: c.name }, out = [];
  if (["disconnected", "expired", "revoked"].includes(a.status)) out.push({ kind: "끊김", ...who, handle: c.handle, since: a.last_error_at, error: a.last_error });
  if (["error", "expiring"].includes(a.status) && a.fail_count >= 3) out.push({ kind: "3일 연속 오류", ...who, days: a.fail_count, error: a.last_error, at: a.last_error_at });
  if (a.status === "expiring") out.push({ kind: "곧 만료(연장 실패)", ...who, expires_at: a.expires_at, error: a.last_error });
  return out;
});
function world(creators, accts, opts = {}) {
  const T = { creators, ig_accounts: accts, ig_collect_runs: [], creator_daily_metrics: [] }, db = fakeDb(T, opts);
  opts.rpc ??= { ccos_ig_alerts: alerts(T) };
  /** 그날 새벽 작업 기록을 넣고 아침 확인을 돌림. daily: 끝남 / 끝나지 않음 / 없음. quiet: 04:00 수집에서 값을 하나도 받지 못한 CC */
  const morning = async (day, { daily = "끝남", log = {}, closings = { ready: true, saved: 0, waiting: 0 }, quiet = [] } = {}) => {
    if (daily === "끝남") for (const a of T.ig_accounts) if (["active", "error", "expiring"].includes(a.status) && !quiet.includes(a.creator_id)) for (const n of [1, 2, 3]) { // 매일 수집은 어제·그제·그끄제 값을 받음
      const date = addDays(`2027-01-${String(day).padStart(2, "0")}`, -n); if (!T.creator_daily_metrics.some((r) => r.creator_id === a.creator_id && r.date === date)) T.creator_daily_metrics.push({ creator_id: a.creator_id, date, views: 100, follows: 5 });
    }
    if (daily !== "없음") T.ig_collect_runs.push({ id: day * 1000, job: "daily", started_at: iso(jst(day, "04:00")), finished_at: daily === "끝남" ? iso(jst(day, "04:04")) : null, log });
    if (closings) T.ig_collect_runs.push({ id: day * 1000 + 1, job: "archive", started_at: iso(jst(day, "05:20")), finished_at: iso(jst(day, "05:22")), log: { thumbs: {}, archive: {}, closings } });
    const before = posts.length, r = await alertJob(db, jst(day, "09:05"));
    return { r, texts: posts.slice(before).map((p) => p.text) };
  };
  return { T, db, morning, acct: (n) => T.ig_accounts.find((a) => a.creator_id === "id" + n) };
}

test("연동 이슈 기준: 끊김(옛 값 포함) · 만료 임박 · 3일 이상 오류. 계약이 끝난 CC는 뺌", () => {
  const k = (status, failCount, o = {}) => igIssue({ ig: { status, failCount }, contractState: "active", ...o });
  assert.deepEqual(["disconnected", "expired", "revoked"].map((s) => k(s, 0)), ["lost", "lost", "lost"]);
  assert.equal(k("expiring", 0), "expiring"); assert.equal(k("expiring", 5), "expiring");
  assert.deepEqual([k("error", 0), k("error", 2), k("error", 3), k("error", 4), k("error", null)], [null, null, "failing", "failing", null]);
  assert.equal(k("active", 0), null); assert.equal(k("active", 9), null); assert.equal(igIssue({ contractState: "active" }), null); // 연동한 적 없음
  for (const s of ["disconnected", "expired", "revoked", "expiring", "error"]) assert.equal(k(s, 9, { contractState: "ended" }), null);
  assert.equal(k("disconnected", 0, { dormant: true }), "lost"); // 휴면은 계약이 이어지므로 포함
});

test("새로 끊긴 CC: 정해진 채널에 한 번만. 같은 끊김은 다음 날에도 다시 보내지 않음", async () => {
  const w = world([cc(1), cc(2)], [link(1, "active"), link(2, "active")]);
  assert.deepEqual((await w.morning(5)).texts, []);
  Object.assign(w.acct(1), { status: "disconnected", last_error: SECRET.error, last_error_at: iso(jst(6, "03:00")) });
  const { texts } = await w.morning(6);
  assert.equal(texts.length, 1); assert.match(texts[0], /끊김/); assert.match(texts[0], /CC001 cc1/); assert.doesNotMatch(texts[0], /cc2/);
  assert.equal(posts[0].channel, "C0C84LC8127");
  for (const d of [7, 8, 9]) { w.acct(1).last_error_at = iso(jst(d, "10:00")); assert.deepEqual((await w.morning(d)).texts, []); } // 운영진이 수동 수집을 눌러 오류 시각이 바뀌어도 같은 끊김
  assert.equal((await alertJob(w.db, jst(9, "11:00"))).sent, 0); // 같은 날 손으로 한 번 더 돌려도
  assert.equal(posts.length, 1);
});

test("다시 연동한 뒤 또 끊기면 새 알림. 아침 확인 사이에 연동과 끊김이 모두 지나가도 놓치지 않음", async () => {
  const w = world([cc(1)], [link(1, "disconnected")]);
  assert.equal((await w.morning(5)).texts.length, 1);
  Object.assign(w.acct(1), { status: "active", linked_at: iso(jst(5, "14:00")) }); assert.deepEqual((await w.morning(6)).texts, []);
  w.acct(1).status = "disconnected"; assert.equal((await w.morning(7)).texts.length, 1);
  w.acct(1).linked_at = iso(jst(7, "15:00")); assert.equal((await w.morning(8)).texts.length, 1); // 7일 오후에 다시 연동했지만 8일 새벽에 또 끊김
  assert.deepEqual((await w.morning(9)).texts, []);
});

test("오류는 3일째에 한 번. 풀렸다가 다시 3일 이어지면 또 한 번. 오류였던 CC가 끊기면 끊김으로 알림", async () => {
  const w = world([cc(1)], [link(1, "error", { fail_count: 1 })]), run = async (day, o) => { Object.assign(w.acct(1), o); return (await w.morning(day)).texts; };
  assert.deepEqual(await run(5, {}), []); assert.deepEqual(await run(6, { fail_count: 2 }), []);
  const [text, ...more] = await run(7, { fail_count: 3 }); assert.match(text, /3일/); assert.match(text, /CC001 cc1/); assert.doesNotMatch(text, /끊김/); assert.equal(more.length, 0);
  assert.deepEqual(await run(8, { fail_count: 4 }), []); assert.deepEqual(await run(9, { status: "expiring", fail_count: 5 }), []);
  assert.deepEqual(await run(10, { status: "active", fail_count: 0 }), []); assert.equal((await run(13, { status: "error", fail_count: 3 })).length, 1);
  assert.match((await run(14, { status: "disconnected" }))[0], /끊김/); assert.deepEqual(await run(15, {}), []);
});

test("계약이 끝난 CC와 다른 종류(곧 만료·계정명 불일치·스크린샷 대기)는 알리지 않음", async () => {
  const w = world([cc(1, { contract_state: "ended" }), cc(2, { contract_state: "ended" }), cc(3), cc(4)], [link(1, "disconnected"), link(2, "error", { fail_count: 7 }), link(3, "expiring", { fail_count: 1 }), link(4, "active")]);
  const base = alerts(w.T)(); w.db.rpc = async () => ({ data: [...base, { kind: "계정명 불일치", cc: "CC004", name: "cc4", registered: "@a", tried: "@b" }, { kind: "스크린샷 입력 대기", cc: "CC004", name: "cc4" }], error: null });
  assert.ok(base.length >= 3); assert.deepEqual((await w.morning(5)).texts, []);
});

test("여러 일이 한꺼번에 생기면 글 하나에 모음. CC 이름과 할 일만 있고 토큰·오류 원문·계정명·내부 번호는 없음", async () => {
  const w = world([cc(1), cc(2), cc(3, { name: "<!channel> & co" })], [link(1, "revoked"), link(2, "error", { fail_count: 3 }), link(3, "expired")]);
  const { r, texts } = await w.morning(5, { daily: "끝나지 않음", closings: { error: `DB: ${SECRET.error}` } });
  assert.equal(texts.length, 1); const [text] = texts;
  for (const s of ["CC001 cc1", "CC002 cc2", "CC003 &lt;!channel&gt; &amp; co", "연동 상태", "매일 수집", "월 마감"]) assert.ok(text.includes(s), s);
  const kept = JSON.stringify([text, r, w.T.ig_collect_runs.filter((x) => x.job === "alert")]);
  for (const s of [SECRET.token, SECRET.error, "canary", "@handle"]) assert.ok(!kept.includes(s), s);
  assert.doesNotMatch(text, /id\d|<!channel>/);
});

test("그날의 매일 수집이 없거나 끝나지 않으면 알림. 이어지는 동안은 한 번만, 회복했다가 또 생기면 다시", async () => {
  const w = world([cc(1)], [link(1, "active")]);
  assert.deepEqual((await w.morning(5)).texts, []);
  assert.match((await w.morning(6, { daily: "없음", closings: { skipped: "오늘 매일 수집이 아직 없음" } })).texts[0], /매일 수집/);
  assert.deepEqual((await w.morning(7, { daily: "끝나지 않음", closings: { skipped: "매일 수집이 끝나지 않음" } })).texts, []);
  assert.deepEqual((await w.morning(8)).texts, []);
  assert.equal((await w.morning(9, { daily: "끝나지 않음" })).texts.length, 1);
  assert.deepEqual((await w.morning(10, { log: { rateLimited: true } })).texts, []); // 호출 한도에 걸렸어도 끝까지 돌았으면 알리지 않음
  w.T.ig_collect_runs.push({ id: 11999, job: "daily", started_at: iso(jst(11, "04:00")), finished_at: null, log: null }); assert.deepEqual((await w.morning(11)).texts, []); // 두 번 불렸고 한 번은 끝남
});

test("월 마감 저장 오류: 한 번만. 저장을 해 보지 못한 날(건너뜀)은 풀린 것으로 보지 않음", async () => {
  const w = world([cc(1)], [link(1, "active")]), err = { closings: { error: "DB: permission denied for table creator_month_closings" } };
  const [text] = (await w.morning(5, err)).texts; assert.match(text, /월 마감/); assert.doesNotMatch(text, /permission|creator_month/);
  assert.deepEqual((await w.morning(6, err)).texts, []);
  for (const [d, closings] of [[7, { skipped: "매일 수집이 끝나지 않음" }], [8, null], [9, { ready: false }]]) assert.deepEqual((await w.morning(d, { closings })).texts, []);
  assert.deepEqual((await w.morning(10, err)).texts, []); // 같은 오류가 계속된 것
  assert.deepEqual((await w.morning(11)).texts, []); assert.equal((await w.morning(12, err)).texts.length, 1); // 저장이 된 뒤 다시 실패
});

test("슬랙에 올리지 못했으면 보낸 것으로 적지 않고 다음 날 다시. 이미 보낸 것은 다시 보내지 않음", async () => {
  const w = world([cc(1), cc(2)], [link(1, "disconnected"), link(2, "active")]);
  assert.equal((await w.morning(5)).texts.length, 1);
  w.acct(2).status = "disconnected"; slackOk = false; const { r } = await w.morning(6); assert.equal(r.sent, 0); assert.ok(r.error);
  slackOk = true; const { texts } = await w.morning(7); assert.equal(texts.length, 1); assert.match(texts[0], /cc2/); assert.doesNotMatch(texts[0], /cc1/);
});

test("자동 작업이 동시에 두 번 불려도 한 번만 보냄", async () => {
  const w = world([cc(1)], [link(1, "disconnected")]); w.T.ig_collect_runs.push({ id: 1, job: "daily", started_at: iso(jst(5, "04:00")), finished_at: iso(jst(5, "04:04")), log: {} });
  await Promise.all([1, 2, 3].map(() => alertJob(w.db, jst(5, "09:05")))); assert.equal(posts.length, 1);
  await alertJob(w.db, jst(5, "09:06")); assert.equal(posts.length, 1);
});

test("보낸 기록을 남길 수 없으면 보내지 않음 (같은 알림이 매일 나가는 것을 막음)", async () => {
  for (const op of ["insert", "select", "update"]) { const w = world([cc(1)], [link(1, "disconnected")], { fail: { [`ig_collect_runs.${op}`]: "permission denied" } }); const { r } = await w.morning(5); assert.ok(r.error, op); assert.equal(posts.length, 0, op); }
});

test("연동 상태를 읽지 못한 날: 나머지는 알리고, 전에 보낸 끊김은 기억해 두어 다시 보내지 않음", async () => {
  const w = world([cc(1)], [link(1, "disconnected")]), rpc = w.db.rpc; assert.equal((await w.morning(5)).texts.length, 1);
  w.db.rpc = async () => ({ data: null, error: { message: "canary raw error text" } });
  const { r, texts } = await w.morning(6, { daily: "없음" }); assert.equal(texts.length, 1); assert.match(texts[0], /매일 수집/); assert.ok(r.error); assert.doesNotMatch(JSON.stringify(r), /canary/);
  w.db.rpc = rpc; assert.deepEqual((await w.morning(7)).texts, []);
});

test("자동 작업 주소: 비밀번호가 맞아야 실행. 매일 아침, 새벽 작업이 모두 끝난 뒤", async (t) => {
  const w = world([cc(1)], [link(1, "disconnected")]); globalThis.__fakeSupabase.db = w.db; t.mock.timers.enable({ apis: ["Date"], now: jst(5, "09:05") });
  const get = (h) => route.GET(new NextRequest("https://cc-os.example.com/api/ig/alert-cron", { headers: h }));
  assert.equal((await get({})).status, 401); assert.equal((await get({ authorization: "Bearer x" })).status, 401); assert.equal(posts.length, 0); assert.equal(w.T.ig_collect_runs.length, 0);
  const res = await get({ authorization: "Bearer cron-secret" }), body = await res.text(); assert.equal(res.status, 200); assert.equal(posts.length, 1); for (const s of ["canary", "@handle", "cc1"]) assert.ok(!body.includes(s), s);
  const { crons } = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8")), mine = crons.filter((c) => c.path === "/api/ig/alert-cron"); assert.equal(mine.length, 1);
  const jstMin = (c) => { const [m, h] = c.schedule.split(" ").map(Number); return ((h + 9) % 24) * 60 + m; }, at = (p) => Math.max(...crons.filter((c) => c.path === p).map(jstMin).filter((m) => m < 12 * 60));
  assert.match(mine[0].schedule, /^\d+ \d+ \* \* \*$/); assert.ok(jstMin(mine[0]) >= 8 * 60 && jstMin(mine[0]) < 11 * 60);
  for (const p of ["/api/ig/maintain", "/api/ig/cron", "/api/ig/archive-cron", "/api/ig/stories-cron"]) assert.ok(at(p) + 5 < jstMin(mine[0]), p);
});

// ── 값이 안 들어오는 CC (요청서 ⑩-B-5) ──
test("연동은 살아 있는데 최근 3일의 조회수가 하나도 없는 CC: 「3일 이상 오류」와 같은 알림에 한 번만. 값이 다시 들어왔다가 또 끊기면 새로 알림", async () => {
  // 인사이트만 막힘(오류로 기록되지 않음) / 04:00 수집만 실패(03:00 연결 확인이 성공할 때마다 오류 횟수가 0으로 돌아감)
  for (const state of [{ status: "active", fail_count: 0 }, { status: "error", fail_count: 1 }]) {
    const w = world([cc(1), cc(2)], [link(1, "active"), link(2, "active")]), off = async (day) => { Object.assign(w.acct(1), state); return (await w.morning(day, { quiet: ["id1"] })).texts; };
    assert.deepEqual((await w.morning(5)).texts, []); assert.deepEqual([await off(6), await off(7)], [[], []]); // 1/4 값이 아직 최근 3일 안에 있음
    const [text, ...more] = await off(8); assert.equal(more.length, 0); assert.match(text, /3일 이상/); assert.match(text, /CC001 cc1/); assert.match(text, /프로 계정/); assert.doesNotMatch(text, /cc2|끊김/);
    assert.deepEqual([await off(9), await off(10)], [[], []]);
    Object.assign(w.acct(1), { status: "active", fail_count: 0 }); assert.deepEqual((await w.morning(11)).texts, []); // 다시 들어옴
    assert.deepEqual([await off(12), await off(13)], [[], []]); assert.equal((await off(14)).length, 1); assert.deepEqual(await off(15), []);
    assert.deepEqual([...new Set(w.db.calls.filter((c) => c.op !== "select").map((c) => c.t))], ["ig_collect_runs"]); // 오류 횟수나 연동 상태는 바꾸지 않음
  }
});
test("오류 3일과 값 없음에 모두 걸려도 한 번만. 한쪽이 풀려도 다른 쪽이 이어지면 다시 보내지 않고, 모두 풀렸다가 생기면 새로 알림", async () => {
  const w = world([cc(1)], [link(1, "active")]), run = async (day, status, fail_count, quiet = []) => { Object.assign(w.acct(1), { status, fail_count }); return (await w.morning(day, { quiet })).texts; };
  const [text, ...more] = await run(5, "error", 3, ["id1"]); assert.equal(more.length, 0); assert.equal(text.split("cc1").length, 2); // 글 하나에 이름도 한 번
  assert.deepEqual([await run(6, "active", 0, ["id1"]), await run(7, "error", 4), await run(8, "active", 0)], [[], [], []]);
  assert.equal((await run(9, "error", 3)).length, 1);
});
test("값이 없어도 알리지 않는 경우: 계약이 끝난 CC, 연동한 지 3일이 안 된 CC. 끊긴 CC는 끊김으로만", async () => {
  const w = world([cc(1, { contract_state: "ended" }), cc(2), cc(3), cc(4)], [link(1, "active"), link(2, "active", { linked_at: iso(jst(5, "09:10")) }), link(3, "disconnected"), link(4, "active", { linked_at: iso(jst(5, "09:00")) })]), off = { quiet: ["id1", "id2", "id3", "id4"] };
  const { texts } = await w.morning(8, off); assert.equal(texts.length, 1); // 09:05에 확인
  assert.match(texts[0], /끊김\*: CC003 cc3\n/); assert.match(texts[0], /3일 이상 이어짐\*: CC004 cc4\n/); assert.doesNotMatch(texts[0], /cc1|cc2/);
  const next = (await w.morning(9, off)).texts; assert.equal(next.length, 1); assert.match(next[0], /cc2/); assert.doesNotMatch(next[0], /cc[134]/);
});
test("그날 매일 수집이 끝나지 않았으면 건너뜀. 이미 보낸 것을 풀린 것으로 보지도 않음", async () => {
  const w = world([cc(1), cc(2)], [link(1, "active"), link(2, "active")]), off = { quiet: ["id1", "id2"] };
  assert.match((await w.morning(5, { quiet: ["id1"] })).texts[0], /cc1/); assert.deepEqual([(await w.morning(6, off)).texts, (await w.morning(7, off)).texts], [[], []]);
  for (const [day, daily] of [[8, "끝나지 않음"], [9, "없음"]]) for (const t of (await w.morning(day, { ...off, daily })).texts) { assert.match(t, /매일 수집/); assert.doesNotMatch(t, /cc\d/); } // cc2도 3일째지만 그날은 알 수 없음
  const { texts } = await w.morning(10, off); assert.equal(texts.length, 1); assert.match(texts[0], /cc2/); assert.doesNotMatch(texts[0], /cc1/);
});
test("일별 값을 읽지 못한 날: 나머지는 알리고, 전에 보낸 것은 기억해 두어 다시 보내지 않음. 오류 원문은 남기지 않음", async () => {
  const opts = {}, w = world([cc(1), cc(2)], [link(1, "active"), link(2, "active")], opts), off = { quiet: ["id1"] };
  assert.equal((await w.morning(5, off)).texts.length, 1);
  opts.fail = { "creator_daily_metrics.select": "canary raw error text" }; w.acct(2).status = "disconnected";
  const { r, texts } = await w.morning(6, off); assert.equal(texts.length, 1); assert.match(texts[0], /끊김\*: CC002 cc2/); assert.doesNotMatch(texts[0], /cc1/); assert.match(r.error, /일별/);
  assert.doesNotMatch(JSON.stringify([r, w.T.ig_collect_runs]), /canary/); opts.fail = {}; assert.deepEqual((await w.morning(7, off)).texts, []);
});
test("값이 들어왔는지는 조회수로 봄: 팔로우 수만 들어오면 알리고, 조회수가 0인 날은 값이 들어온 것으로 봄", async () => {
  const w = world([cc(1), cc(2)], [link(1, "active"), link(2, "active")]);
  w.T.creator_daily_metrics.push({ creator_id: "id1", date: "2027-01-04", views: null, follows: 5 }, { creator_id: "id2", date: "2027-01-02", views: 0, follows: null }, { creator_id: "id1", date: "2027-01-01", views: 9 }, { creator_id: "id1", date: "2027-01-05", views: 9 }); // 1/1과 오늘(1/5)은 최근 3일이 아님
  const { texts } = await w.morning(5, { quiet: ["id1", "id2"] }); assert.equal(texts.length, 1); assert.match(texts[0], /cc1/); assert.doesNotMatch(texts[0], /cc2/);
});
