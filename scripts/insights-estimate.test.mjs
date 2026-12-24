// 과거 팔로워 추정 테스트 (요청서 ⑨-2). 가장 중요한 것: 추정이 실제 기록과 섞이지 않음
import "./_ts-hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const { estimateFollowers, accuracy } = await import("../src/lib/insights/estimate.ts");
const { buildCreator, compareRow, periodRange } = await import("../src/lib/insights/calc.ts");
const { addDays } = await import("../src/lib/ig/rules.ts");
const T = "2026-12-24";
const F = (o) => Object.entries(o).map(([date, followers]) => ({ date, followers }));
const D = (o) => Object.entries(o).map(([date, v]) => ({ date, follows: v?.[0] ?? null, unfollows: v?.[1] ?? null }));
const cc = (o = {}) => ({ id: "c1", code: "CC001", name: "merumi", handle: "@m", dormant: false, contractState: "active", contractEndedOn: null, connected: true, followers: [], daily: [], months: [], posts: [], audience: null, engaged: null, ...o });
/** from부터 n일: 매일 팔로우 12·언팔로우 2 → 하루 +10. 실제 기록은 realFrom부터 */
function steady(from, n, realFrom, drift = 0) {
  const daily = [], followers = [];
  for (let i = 0; i < n; i++) { const date = addDays(from, i); daily.push({ date, follows: 12, unfollows: 2, reach: 5 }); if (date >= realFrom) followers.push({ date, followers: 1000 + i * (10 + drift) }); }
  return { daily, followers };
}

test("역산: 확실한 기록에서 그날의 (팔로우 − 언팔로우)를 빼며 거꾸로 계산", () => {
  assert.deepEqual(estimateFollowers(F({ "2026-08-24": 1000 }), D({ "2026-08-24": [12, 2], "2026-08-23": [3, 8], "2026-08-22": [1, 1] }), "2026-08-21"),
    [{ date: "2026-08-21", followers: 995 }, { date: "2026-08-22", followers: 995 }, { date: "2026-08-23", followers: 990 }]);
});
test("역산: 실제 기록이 있는 날은 추정하지 않고, 그 기록에서 다시 시작", () => {
  assert.deepEqual(estimateFollowers(F({ "2026-08-24": 1000, "2026-08-22": 700 }), D({ "2026-08-24": [10, 0], "2026-08-23": [5, 0], "2026-08-22": [1, 0] }), "2026-08-21"),
    [{ date: "2026-08-21", followers: 699 }, { date: "2026-08-23", followers: 990 }]);
});
test("역산: 일별 지표가 빠진 날·한쪽만 있는 날·확인 필요 구간보다 앞은 추정하지 않음", () => {
  const f = F({ "2026-08-24": 1000 });
  assert.deepEqual(estimateFollowers(f, D({ "2026-08-24": [10, 0], "2026-08-22": [10, 0] }), "2026-08-01"), [{ date: "2026-08-23", followers: 990 }]);
  assert.deepEqual(estimateFollowers(f, D({ "2026-08-24": [10, 0], "2026-08-23": [10, null], "2026-08-22": [10, 0] }), "2026-08-01").map((x) => x.date), ["2026-08-23"]);
  const zeros = Array.from({ length: 7 }, (_, i) => ({ date: addDays("2026-08-17", i), follows: 0, unfollows: 0, reach: 0 }));
  assert.deepEqual(estimateFollowers(f, [...D({ "2026-08-24": [10, 0], "2026-08-16": [1, 0] }), ...zeros], "2026-08-01").map((x) => x.date), ["2026-08-23"]);
  assert.deepEqual(estimateFollowers([], D({ "2026-08-24": [10, 0] }), "2026-08-01"), []);
});

test("정확도: 실제 기록이 있는 구간에서 계산값과 비교. 맞으면 추정을 보여 줌", () => {
  const { daily, followers } = steady("2026-08-20", 60, "2026-08-24"), a = accuracy(followers, daily);
  assert.deepEqual([a.maxErr, a.hide, a.swapped, a.from, a.to], [0, null, false, "2026-08-24", "2026-10-18"]); assert.equal(a.compared, 55);
});
test("정확도: 오차 2% 초과면 숨김, 비교할 날이 5일보다 적으면 숨김", () => {
  const bad = steady("2026-08-20", 60, "2026-08-24", 5), a = accuracy(bad.followers, bad.daily);
  assert.ok(a.maxErr > 2); assert.equal(a.hide, "error");
  const few = steady("2026-12-10", 8, "2026-12-14"); assert.equal(accuracy(few.followers, few.daily).hide, "few");
  assert.equal(accuracy([], []).hide, "few"); assert.equal(accuracy([], []).maxErr, null);
});
test("정확도: 팔로우·언팔로우가 뒤바뀌면 오차가 2% 안이어도 찾아내서 숨김", () => {
  const { daily, followers } = steady("2026-12-01", 20, "2026-12-01"), big = followers.map((x) => ({ ...x, followers: x.followers + 100000 }));
  const a = accuracy(big, daily.map((d) => ({ ...d, follows: d.unfollows, unfollows: d.follows })));
  assert.ok(a.maxErr < 2); assert.equal(a.swapped, true); assert.equal(a.hide, "swapped");
});
test("정확도: 중간에 빠진 날이 있으면 그 앞의 실제 기록에서 다시 시작하고, 빠진 날 수를 셈", () => {
  const { daily, followers } = steady("2026-09-01", 30, "2026-09-01"), a = accuracy(followers, daily.filter((d) => d.date !== "2026-09-15"));
  assert.deepEqual([a.maxErr, a.missing, a.compared], [0, 1, 28]);
});

test("전체 기간: 6/1~어제, 이전 기간 비교 없음", () => {
  const p = periodRange("all", T);
  assert.deepEqual([p.start, p.end, p.days], ["2026-06-01", "2026-12-23", 206]); assert.ok(p.prevStart > p.prevEnd);
});
test("섞이지 않음: 추정은 est 칸에만. 실제 팔로워·증감·비교표 숫자는 실제 기록만으로 계산", () => {
  const { daily, followers } = steady("2026-06-01", 206, "2026-08-24"), raw = cc({ daily, followers }), v = buildCreator(raw, "all", T);
  const before = v.days.filter((d) => d.date < "2026-08-24"), after = v.days.filter((d) => d.date >= "2026-08-24");
  assert.ok(before.every((d) => d.followers === null && d.change === null && d.est != null)); assert.ok(after.every((d) => d.followers != null && d.est === null));
  assert.equal(before[0].est, 1000); assert.equal(before[0].date, "2026-06-01");
  assert.deepEqual([v.now.followersFrom, v.now.change], ["2026-08-24", 121 * 10]);
  assert.deepEqual([v.est.from, v.est.followers, v.est.change, v.estHide], ["2026-06-01", 1000, 205 * 10, null]);
  const none = compareRow({ ...raw, daily: [] }, "all", T), r = compareRow(raw, "all", T);
  assert.deepEqual([r.followers, r.change, r.followersFrom], [none.followers, none.change, none.followersFrom]);
  for (const k of ["7d", "30d", "this_month", "last_month"]) { // 다른 기간은 추정이 있어도 숫자가 같음
    const a = buildCreator(raw, k, T); assert.ok(a.days.every((d) => d.est === null)); assert.equal(a.est, null);
    assert.deepEqual(a.now, buildCreator({ ...raw, daily: [] }, k, T).now);
  }
});
test("오차가 큰 CC는 추정을 아예 보내지 않고 이유만 알림", () => {
  const { daily, followers } = steady("2026-06-01", 206, "2026-08-24", 5), v = buildCreator(cc({ daily, followers }), "all", T);
  assert.ok(v.days.every((d) => d.est === null)); assert.equal(v.est, null); assert.equal(v.estHide, "error");
});
test("확인 필요 구간(7일 이상 모두 0)은 표시하고 팔로우 수를 비움", () => {
  const daily = Array.from({ length: 8 }, (_, i) => ({ date: addDays("2026-12-10", i), follows: 0, unfollows: 0, reach: 0 }));
  const v = buildCreator(cc({ daily }), "all", T), d = v.days.find((x) => x.date === "2026-12-12");
  assert.equal(d.check, true); assert.equal(d.follows, null); assert.equal(v.days.find((x) => x.date === "2026-12-20").check, undefined);
});
test("연결이 끊긴 CC도 「전체 기간」에는 받아 둔 기록이 그대로 보임", () => {
  const { daily, followers } = steady("2026-06-01", 100, "2026-08-24");
  const post = { id: "p", kind: "own", brand: null, title: "t", permalink: null, thumb: null, day: "2026-07-01", m: { captured_at: "2026-12-01T00:00:00Z", reach: 50, saved: 5 } };
  const raw = cc({ connected: false, contractState: "ended", contractEndedOn: "2026-09-08", daily, followers, posts: [post] }), v = buildCreator(raw, "all", T);
  assert.equal(v.days.find((d) => d.date === "2026-07-01").follows, 12); assert.equal(v.posts[0].reach, 50); assert.equal(v.now.reachMedian, 50); assert.equal(v.stored, true);
  assert.equal(compareRow(raw, "all", T).reachMedian, 50); assert.equal(buildCreator(raw, "7d", T).stored, false);
});
test("추정값을 DB에 저장하는 코드가 없음", () => {
  const src = fs.readFileSync(new URL("../src/lib/insights/estimate.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /supabase|upsert|insert\(|update\(/i);
  for (const dir of ["ig", "ingest"]) for (const f of fs.readdirSync(new URL(`../src/lib/${dir}/`, import.meta.url))) assert.doesNotMatch(fs.readFileSync(new URL(`../src/lib/${dir}/${f}`, import.meta.url), "utf8"), /insert[^;]*estimateFollowers|insights\/calc/, f);
});
