// 월초·월말 팔로워를 고르는 순서(요청서 ⑩-A-7)와 추정을 숨기는 기준(⑩-A-8) 테스트. 요청서에 적힌 숫자가 나오는 자료를 만들어 씀 — 실제 DB에는 연결하지 않음
// 가장 중요한 것: 마감 기록은 한번 저장하면 바꿀 수 없으므로, 다른 날의 기록을 그 날짜의 값으로 저장하지 않음
import "./_ts-hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const { buildCreator, compareRow } = await import("../src/lib/insights/calc.ts");
const { buildClosing } = await import("../src/lib/insights/closingRow.ts");
const { monthly } = await import("../src/lib/insights/monthly.ts");
const { accuracy } = await import("../src/lib/insights/estimate.ts");
const { addDays, diffDays } = await import("../src/lib/ig/rules.ts");
const { TX } = await import("../src/lib/i18n.ts");
const T = "2026-12-25", LAST = "2026-12-24", MONTHS = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
const span = (a, b) => Array.from({ length: diffDays(a, b) + 1 }, (_, i) => addDays(a, i));
/** 구간의 순증가 합계를 하루씩 나눔 */
const spread = (from, to, total) => Object.fromEntries(span(from, to).map((d, i, all) => [d, Math.trunc(total / all.length) + (i ? 0 : total % all.length)]));
/** net: 날짜별 팔로우 − 언팔로우 (없는 날은 일별 값이 빠진 날). real: 실제 팔로워 기록 */
const make = (net, real) => ({ id: "c1", code: "CC001", name: "a", handle: null, dormant: false, contractState: "active", contractEndedOn: null, connected: true, months: [], posts: [], audience: null, engaged: null,
  daily: Object.entries(net).map(([date, n]) => ({ date, follows: 3000 + n, unfollows: 3000, views: 100, reach: 5 })), followers: Object.entries(real).map(([date, followers]) => ({ date, followers })) });
/** to의 값에서 거꾸로 더해 가며 만든 날짜별 팔로워 */
const walk = (net, to, value) => { const out = { [to]: value }; for (let d = to; net[d] != null; d = addDays(d, -1)) out[addDays(d, -1)] = out[d] - net[d]; return out; };
const pickDays = (c, from, to) => Object.fromEntries(span(from, to).map((d) => [d, c[d]]));
const side = (c, k) => ["", "_date", "_est"].map((x) => c?.[`followers_${k}${x}`] ?? null); // 저장할 것이 하나도 없는 달은 c가 null
const start = (raw, m) => side(buildClosing(raw, m, [], false), "start"), end = (raw, m) => side(buildClosing(raw, m, [], false), "end");
const cell = (raw, m) => { const c = monthly([raw], [], T).rows[0].months.find((x) => x.month === m); return [c.followers, c.followersAt, !!c.followersEst, c.change, !!c.changeEst]; };

// 매일 +10, 실제 기록은 12/15부터
const TEN = spread("2026-06-01", LAST, 2070), ten = walk(TEN, LAST, 12070), base = pickDays(ten, "2026-12-15", LAST);

test("고르는 순서: 그날의 실제 기록 → 그날의 추정 → 2일 이내의 실제 기록 → 없음", () => {
  const near = { ...base, "2026-10-29": 500, "2026-11-28": 900 }, gap = Object.fromEntries(Object.entries(TEN).filter(([d]) => d !== "2026-12-05" && d !== "2026-11-20")); // 11/30과 10/31을 추정할 수 없게
  const exact = make(TEN, { ...near, "2026-10-31": 777, "2026-11-30": 999 });
  assert.deepEqual([start(exact, "2026-11"), end(exact, "2026-11")], [[777, "2026-10-31", null], [999, "2026-11-30", null]]);
  assert.equal(buildClosing(exact, "2026-11", [], false).followers_change, 222); // 둘 다 실제 기록일 때만 증감을 저장
  const est = make(TEN, { ...base, "2026-10-29": ten["2026-10-29"], "2026-11-28": ten["2026-11-28"] });
  assert.deepEqual([start(est, "2026-11"), end(est, "2026-11")], [[null, null, ten["2026-10-31"]], [null, null, ten["2026-11-30"]]]);
  assert.equal(buildClosing(est, "2026-11", [], false).followers_change, null);
  const old = make(gap, { ...near, "2026-12-14": 1 }); // 추정도 없으면 지금처럼 2일 이내의 실제 기록
  assert.deepEqual([start(old, "2026-11"), end(old, "2026-11")], [[500, "2026-10-29", null], [900, "2026-11-28", null]]);
  assert.equal(buildClosing(old, "2026-11", [], false).followers_change, 400);
  const none = make(gap, { ...base, "2026-10-28": 500, "2026-11-27": 900 }); // 3일 전 기록은 쓰지 않음
  assert.deepEqual([start(none, "2026-11"), end(none, "2026-11")], [[null, null, null], [null, null, null]]);
});

test("추정을 숨긴 CC는 지금처럼 2일 이내의 실제 기록", () => {
  const few = make(TEN, { "2026-10-29": 500, "2026-11-28": 900 }); // 비교할 날이 부족함
  assert.deepEqual([start(few, "2026-11"), end(few, "2026-11")], [[500, "2026-10-29", null], [900, "2026-11-28", null]]);
});

// 요청서의 hina: 실제 기록은 10/29(146,882명)와 12/15부터. 10/31은 148,779명, 11/30은 152,541명으로 계산됨
const HINA = { ...spread("2026-06-01", "2026-09-30", 20000), ...spread("2026-10-01", "2026-10-29", 2897), ...spread("2026-10-30", "2026-10-31", 1897), ...spread("2026-11-01", "2026-11-30", 3762), ...spread("2026-12-01", LAST, 2400) };
const hina = make(HINA, { "2026-10-29": 146882, ...pickDays(walk(HINA, LAST, 152541 + 2400), "2026-12-15", LAST) });
test("요청서의 hina: 10/31 자리에 10/29 기록을 쓰지 않음. 증가는 10월 +4,794, 11월 +3,762", () => {
  assert.deepEqual([start(hina, "2026-10"), end(hina, "2026-10")], [[null, null, 143985], [null, null, 148779]]);
  assert.deepEqual([start(hina, "2026-11"), end(hina, "2026-11")], [[null, null, 148779], [null, null, 152541]]);
  assert.deepEqual([cell(hina, "2026-10"), cell(hina, "2026-11")], [[148779, null, true, 4794, true], [152541, null, true, 3762, true]]);
});
test("요청서의 hina: 「지난달」 증감도 같은 순서로 골라 +3,762. 팔로워 칸은 실제 기록만", () => {
  const v = buildCreator(hina, "last_month", T), r = compareRow(hina, "last_month", T);
  assert.deepEqual([v.now.change, v.now.est], [null, { followers: 152541, change: 3762, changePct: 2.53 }]); assert.deepEqual(r.est, v.now.est);
  assert.deepEqual([v.prev.followers, v.prev.followersAt, v.prev.change, v.prev.est.followers], [146882, "2026-10-29", null, null]);
  assert.equal(v.prev.est.change, 148779 - walk(HINA, "2026-10-29", 146882)["2026-10-01"]); // 끝날도 2일 전 기록보다 그날의 추정이 먼저
  assert.deepEqual(v.summary.find((s) => s.k === "followers"), { k: "followers", change: 3762, pct: 2.53, prev: v.prev.est.change, est: true, prevEst: true });
});
test("요청서의 merumi: 30일의 이전 기간 증감이 +2,767 (하루 전 기록과 비교한 +2,845가 아님)", () => {
  const net = { ...spread("2026-06-01", "2026-10-24", 9000), "2026-10-25": 78, ...spread("2026-10-26", "2026-11-24", 2767), ...spread("2026-11-25", LAST, 3000) }, c = walk(net, LAST, 60000);
  const v = buildCreator(make(net, { "2026-10-24": c["2026-10-24"], ...pickDays(c, "2026-12-15", LAST) }), "30d", T);
  assert.deepEqual([v.period.prevStart, v.period.prevEnd, v.prev.change, v.prev.est.change], ["2026-10-26", "2026-11-24", null, 2767]);
});

test("실제 기록만으로 계산되는 기간은 지금 숫자 그대로: 양쪽 다 2일 이내의 실제 기록이 있으면 추정을 쓰지 않음", () => {
  const raw = make(TEN, { ...base, "2026-10-30": ten["2026-10-30"] + 3, "2026-11-28": ten["2026-11-28"] + 8 }), v = buildCreator(raw, "last_month", T);
  assert.deepEqual([v.now.followers, v.now.followersAt, v.now.followersFrom, v.now.change, v.now.est], [ten["2026-11-28"] + 8, "2026-11-28", "2026-10-30", 295, null]);
  assert.deepEqual(v.now, buildCreator({ ...raw, daily: [] }, "last_month", T).now);
});

test("전달의 월말과 이번 달의 월초가 같음 (기록과 빠진 날이 뒤섞여 있어도)", () => {
  let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647, kinds = new Set();
  for (let n = 0; n < 25; n++) {
    const net = Object.fromEntries(Object.keys(TEN).filter(() => rnd() > 0.01).map((d) => [d, Math.round(rnd() * 40) - 10]));
    const c = {}; let cur = 50000; for (const d of span("2026-05-31", LAST)) c[d] = cur += net[d] ?? 5;
    const raw = make(net, Object.fromEntries(span("2026-05-31", LAST).filter((d) => d >= "2026-12-15" || rnd() < 0.15).map((d) => [d, c[d]])));
    const rows = MONTHS.map((m) => buildClosing(raw, m, [], false));
    MONTHS.slice(1).forEach((m, i) => {
      const a = side(rows[i], "end"); assert.deepEqual(side(rows[i + 1], "start"), a, `${n} ${m}`);
      kinds.add(a[2] != null ? "추정" : a[1] == null ? "없음" : a[1] === addDays(m + "-01", -1) ? "그날" : "2일 이내");
    });
  }
  assert.deepEqual([...kinds].sort(), ["2일 이내", "그날", "없음", "추정"]); // 네 경우가 모두 나온 자료로 확인
});

// ── A-8 추정을 숨기는 기준 ──
// 요청서의 koharu: 9/15 하루만 3.12% 어긋나고 다음 날 상쇄됨. 9/14까지 거꾸로 계산하면 0.85%(111명) 차이. 실제 기록은 9/14~9/18, 9/30, 10/31, 12/15부터
const KOHARU = { ...spread("2026-06-01", "2026-06-30", 215), ...spread("2026-07-01", "2026-07-31", 1678), ...spread("2026-08-01", "2026-08-31", 3136), ...spread("2026-09-01", "2026-09-14", 3617), "2026-09-15": 900, "2026-09-16": 830, ...spread("2026-09-17", "2026-09-30", 8000), ...spread("2026-10-01", "2026-10-31", 10241), ...spread("2026-11-01", "2026-11-30", 6419), ...spread("2026-12-01", LAST, 4000) };
const kc = walk(KOHARU, LAST, 39560 + 4000);
const koharu = make(KOHARU, { "2026-09-14": 13059, "2026-09-15": 13644, "2026-09-16": 14880, ...pickDays(kc, "2026-09-17", "2026-09-18"), "2026-09-30": kc["2026-09-30"], "2026-10-31": 32773, ...pickDays(kc, "2026-12-15", LAST) });
test("요청서의 koharu: 하루만 3.12% 어긋나고 다음 날 상쇄되면 추정을 보여 줌", () => {
  const a = accuracy(koharu.followers, koharu.daily);
  assert.deepEqual([a.maxErr, a.avgErr, a.firstErr, a.firstDiff, a.hide], [3.12, 0.33, 0.85, 111, null]);
});
test("요청서의 koharu: 비어 있던 월초·월말 팔로워가 표의 값으로 채워짐. 실제 기록이 있는 달은 그대로", () => {
  const est = (n) => [null, null, n], real = (n, d) => [n, d, null];
  assert.deepEqual(MONTHS.slice(0, 6).map((m) => [m, start(koharu, m), end(koharu, m)]), [
    ["2026-06", est(4413), est(4628)], ["2026-07", est(4628), est(6306)], ["2026-08", est(6306), est(9442)], ["2026-09", est(9442), real(22900, "2026-09-30")],
    ["2026-10", real(22900, "2026-09-30"), real(32773, "2026-10-31")], ["2026-11", real(32773, "2026-10-31"), est(39560)]]);
  assert.deepEqual(cell(koharu, "2026-11"), [39560, null, true, 6787, true]); assert.equal(buildCreator(koharu, "last_month", T).now.est.change, 6787);
});

/** 순증가가 0이라 계산값은 항상 to의 값(10,200명). real: 9/15부터의 실제 기록 */
const flat = (real, gaps = []) => { const ds = span("2026-09-15", LAST); return accuracy(ds.map((date, i) => ({ date, followers: i === ds.length - 1 ? 10200 : real(i, date) })), ds.filter((d) => !gaps.includes(d)).map((date) => ({ date, follows: 5, unfollows: 5 }))); };
const off = (percent) => 10200 / (1 + percent / 100);
test("추정을 숨기는 기준: 계속 벌어져 첫 기록에서 2%를 넘으면 평균이 2% 안이어도 숨김. 줄어든 쪽으로 벌어져도 같음", () => {
  for (const s of [1, -1]) { const a = flat((i) => off(s * 3 * (1 - i / 100))); assert.ok(a.avgErr < 2 && a.firstErr === 3, JSON.stringify(a)); assert.equal(Math.sign(a.firstDiff), s); assert.equal(a.hide, "error"); }
});
test("추정을 숨기는 기준: 첫 기록에서 다시 맞아도 평균 오차가 2%를 넘으면 숨김", () => {
  const a = flat((i) => (i ? off(3) : 10200)); assert.deepEqual([a.firstErr, a.hide], [0, "error"]); assert.ok(a.avgErr > 2);
});
test("추정을 숨기는 기준: 2%까지는 보여 주고, 넘으면 숨김. 하루 최대 오차는 판정에 쓰지 않음", () => {
  assert.deepEqual([flat((i) => (i ? 10200 : 10000)).firstErr, flat((i) => (i ? 10200 : 10000)).hide], [2, null]); assert.equal(flat((i) => (i ? 10200 : 9999)).hide, "error");
  const spike = flat((i) => (i === 40 ? off(30) : 10200)); assert.deepEqual([spike.maxErr, spike.firstErr, spike.hide], [30, 0, null]);
});
test("추정을 숨기는 기준: 일별 값이 빠져 끊긴 곳이 있으면 이어진 구간마다 그 구간의 첫 기록까지 보고, 그중 가장 큰 오차로 판단", () => {
  const a = flat((_, d) => (d >= "2026-11-01" ? off(3 * (diffDays(d, LAST) / 53)) : 10200), ["2026-11-01"]); // 11/1까지 3%로 벌어진 뒤 끊기고, 그 앞은 딱 맞음
  assert.deepEqual([a.missing, a.firstErr, a.hide], [1, 3, "error"]); assert.ok(a.avgErr < 2);
});
test("화면 문구: 숨기는 이유가 새 기준과 같고, 표의 제목과 판정 문구에 모두 일본어가 있음", () => {
  const src = (f) => fs.readFileSync(new URL("../src/components/" + f, import.meta.url), "utf8"), card = src("Insights.tsx").split("function AccuracyCard")[1], hide = src("insightShared.tsx").match(/const HIDE.*/)[0];
  const texts = [...(card.match(/const verdict.*/)[0] + card.match(/\{\[("CC".*?)\]\.map/)[1] + hide).matchAll(/"([^"]*[가-힣][^"]*)"/g)].map((m) => m[1]);
  assert.ok(texts.length >= 13, String(texts.length)); for (const s of texts) assert.ok(TX[s], s);
  assert.ok(texts.includes("첫 기록까지 오차")); for (const s of texts.filter((x) => x.includes("2%"))) assert.match(s, /평균.*첫/);
});
