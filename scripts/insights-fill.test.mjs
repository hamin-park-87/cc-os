// 「기록 부족」 채우기 테스트 (요청서 ⑩-B-2). 가장 중요한 것: 실제 기록이 있으면 숫자가 배포 전과 같음
import "./_ts-hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "./_fake-db.mjs";
const { buildCreator, compareRow, periodRange } = await import("../src/lib/insights/calc.ts");
const { loadRaw } = await import("../src/lib/insights/load.ts");
const { addDays } = await import("../src/lib/ig/rules.ts");
const T = "2026-12-25";
const cc = (o = {}) => ({ id: "c1", code: "CC001", name: "merumi", handle: "@m", dormant: false, contractState: "active", contractEndedOn: null, connected: true, followers: [], daily: [], months: [], posts: [], audience: null, engaged: null, ...o });
/** 지금 상태를 그대로 흉내: 일별 값은 6/1부터 매일 +10, 실제 팔로워 기록은 12/15부터. extra: 그보다 앞의 실제 기록 */
function now({ from = "2026-06-01", realFrom = "2026-12-15", drift = 0, extra = {} } = {}) {
  const daily = [], followers = [];
  for (let i = 0, d = from; d <= "2026-12-24"; d = addDays(from, ++i)) {
    daily.push({ date: d, follows: 12, unfollows: 2, reach: 5 });
    if (d >= realFrom || extra[d]) followers.push({ date: d, followers: extra[d] ?? 10000 + i * (10 + drift) });
  }
  return cc({ daily, followers });
}
const at = (d) => 10000 + 10 * Math.round((Date.parse(d) - Date.parse("2026-06-01")) / 864e5);

test("실제 기록만으로 계산할 수 없는 기간만 추정으로 계산. 실제 기록 칸은 비워 둠", () => {
  const raw = now(), m = buildCreator(raw, "last_month", T);
  assert.deepEqual([m.now.followers, m.now.change, m.now.changePct, m.now.followersAt], [null, null, null, null]);
  assert.deepEqual(m.now.est, { followers: at("2026-11-30"), change: 300, changePct: Math.round((300 / at("2026-10-31")) * 1e4) / 100 });
  assert.equal(m.prev.change, null); assert.equal(m.prev.est.change, 300); // 이전 기간(10/2~10/31)도
  const t = buildCreator(raw, "this_month", T); // 끝(12/24)은 실제, 시작 전날(11/30)만 추정
  assert.deepEqual([t.now.followers, t.now.change], [at("2026-12-24"), null]); assert.deepEqual([t.now.est.followers, t.now.est.change], [null, 240]);
});
test("실제 기록이 있는 기간은 추정이 있어도 배포 전과 같은 숫자. 추정을 붙이지 않음", () => {
  const raw = now(), v = buildCreator(raw, "7d", T), none = buildCreator({ ...raw, daily: [] }, "7d", T);
  assert.deepEqual([v.now.change, v.now.followersFrom, v.now.est], [70, "2026-12-17", null]); assert.deepEqual(v.now, none.now);
  assert.equal(v.prev.change, null); assert.equal(v.prev.est.change, 70); // 이전 기간(12/11~12/17)의 시작 전날은 기록이 없음
  const real = now({ extra: { "2026-10-31": 12000, "2026-11-30": 15000 } }), m = buildCreator(real, "last_month", T);
  assert.deepEqual([m.now.followers, m.now.change, m.now.est], [15000, 3000, null]); // 실제끼리의 차이 (일별 값으로는 +300)
});
test("한쪽만 실제 기록이면 실제 값과 추정 값의 차이", () => {
  const raw = now({ extra: { "2026-10-31": at("2026-10-31") - 7 } }), m = buildCreator(raw, "last_month", T); // hina·ryuoong·koharu처럼 10/31만 실제
  assert.equal(m.now.change, null); assert.equal(m.now.est.change, 307);
});
test("추정을 숨기는 조건은 그대로: 비교할 날 부족·오차 2% 초과·뒤바뀜 의심이면 「기록 부족」", () => {
  const few = now({ realFrom: "2026-12-21" }), bad = now({ drift: 300 }), base = now();
  const swapped = { ...base, followers: base.followers.map((x) => ({ ...x, followers: x.followers + 100000 })), daily: base.daily.map((d) => ({ ...d, follows: d.unfollows, unfollows: d.follows })) };
  for (const [k, raw] of Object.entries({ few, bad, swapped })) {
    const v = buildCreator(raw, "last_month", T);
    assert.deepEqual([v.now.est, v.prev.est, v.now.change], [null, null, null], k); assert.ok(v.days.every((d) => d.est === null), k);
    assert.ok(!v.summary.some((s) => s.k === "followers"), k); assert.equal(compareRow(raw, "last_month", T).est, null, k);
  }
});
test("추정할 수 없는 날(일별 값이 빠짐, 마지막 실제 기록 뒤)은 「기록 부족」 그대로", () => {
  const raw = now(), gap = { ...raw, daily: raw.daily.filter((d) => d.date !== "2026-12-05") }, v = buildCreator(gap, "last_month", T);
  assert.equal(v.now.est, null);
  const old = { ...raw, followers: raw.followers.filter((f) => f.date <= "2026-12-20") }; // 12/20부터 기록이 끊김
  assert.equal(buildCreator(old, "7d", T).now.est, null); assert.equal(buildCreator(old, "7d", T).now.followers, null);
  const half = { ...raw, daily: raw.daily.filter((d) => d.date !== "2026-11-10") }; // 월말만 추정할 수 있음
  assert.deepEqual(buildCreator(half, "last_month", T).now.est, { followers: at("2026-11-30"), change: null, changePct: null });
});
test("자동 요약: 추정으로 계산한 증감에는 표시가 붙음. 실제 기록이면 붙지 않음", () => {
  const raw = now(), s = (k) => buildCreator(raw, k, T).summary.find((x) => x.k === "followers");
  assert.deepEqual([s("last_month").change, s("last_month").est, s("last_month").prev, s("last_month").prevEst], [300, true, 300, true]);
  const w = s("7d"); assert.deepEqual([w.change, "est" in w, w.prev, w.prevEst], [70, false, 70, true]);
});
test("전체 비교: 기간 증감만 채우고 팔로워 칸은 그대로 비움", () => {
  const r = compareRow(now(), "last_month", T);
  assert.deepEqual([r.followers, r.change, r.est.change], [null, null, 300]);
  assert.equal(compareRow(now(), "7d", T).est, null);
});
test("그래프: 실제 기록이 없는 날만 추정(점선). 모든 기간에서", () => {
  const raw = now(), v = buildCreator(raw, "30d", T), before = v.days.filter((d) => d.date < "2026-12-15"), after = v.days.filter((d) => d.date >= "2026-12-15");
  assert.ok(before.length && before.every((d) => d.followers === null && d.est === at(d.date) && d.change === null)); assert.ok(after.every((d) => d.followers != null && d.est === null));
  assert.deepEqual([v.est, v.estHide], [null, null]); // 「전체 기간」에만 있는 칸은 그대로
});
test("데이터 기준일은 추정 때문에 바뀌지 않음. 「전체 기간」의 숫자도 그대로", () => {
  const raw = now(); assert.equal(buildCreator(raw, "last_month", T).basis, null);
  const a = buildCreator(raw, "all", T); assert.deepEqual([a.now.change, a.now.followersFrom, a.now.est, a.prev.est], [90, "2026-12-15", null, null]); assert.equal(a.est.from, "2026-06-01");
});
test("추정을 숨길지는 기간과 상관없이 같은 기록으로 판단: 짧은 기간도 6/1부터 읽음", async () => {
  const raw = now(), db = fakeDb({ creators: [{ id: "c1", name: "merumi", status: "active" }], ig_accounts: [], brands: [], contents: [], audience_snapshots: [], creator_month_closings: [],
    creator_account_snapshots: [{ date: "2026-07-01", followers: 99999 }, { date: "2026-07-03", followers: 99999 }, ...raw.followers].map((x) => ({ creator_id: "c1", ...x })), creator_daily_metrics: raw.daily.map((d) => ({ creator_id: "c1", ...d })) });
  for (const k of ["7d", "last_month", "all"]) {
    const [r] = await loadRaw(db, periodRange(k, T)); assert.equal(r.daily.length, raw.daily.length, k); assert.equal(r.followers.length, raw.followers.length + 2, k);
    if (k !== "all") assert.equal(buildCreator(r, k, T).prev.est, null, k); // 7월의 실제 기록과 크게 어긋남 → 어느 기간에서든 숨김
  }
});
