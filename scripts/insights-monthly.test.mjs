// 「월별 이력」 테스트 (요청서 ⑩-B-1). 마감된 달은 마감 기록 그대로, 아직 마감되지 않은 달은 마감과 같은 함수로 계산
import "./_ts-hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fakeDb } from "./_fake-db.mjs";
const { monthly, rowTotal, sortRows } = await import("../src/lib/insights/monthly.ts");
const { buildClosing } = await import("../src/lib/insights/closing.ts");
const { loadRaw, loadClosings } = await import("../src/lib/insights/load.ts");
const { periodRange } = await import("../src/lib/insights/calc.ts");
const { addDays } = await import("../src/lib/ig/rules.ts");
const T = "2026-12-25", day = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };
const cc = (o = {}) => ({ id: "c1", code: "CC001", name: "merumi", handle: "@m", dormant: false, contractState: "active", contractEndedOn: null, connected: true, followers: [], daily: [], months: [], posts: [], audience: null, engaged: null, ...o });
/** 일별 값: 매일 팔로우 12·언팔로우 2(+10), 조회수 100. 실제 팔로워는 realFrom부터 + extra */
function steady({ from = "2026-06-01", to = "2026-12-24", realFrom = "2026-12-15", extra = {}, start = 10000 } = {}) {
  const at = (d) => start + 10 * Math.round((Date.parse(d) - Date.parse(from)) / 864e5) + 10;
  return { at, daily: day(from, to).map((date) => ({ date, follows: 12, unfollows: 2, views: 100, reach: 5 })), followers: [...Object.keys(extra), ...day(realFrom, to)].map((d) => ({ date: d, followers: extra[d] ?? at(d) })) };
}
const post = (id, d, reach = 100, o = {}) => ({ id, kind: "own", brand: null, title: "글 " + id, permalink: `https://www.instagram.com/reel/${id}/`, thumb: null, day: d, m: { captured_at: "2026-12-24T00:00:00Z", reach, views: reach * 2, saved: reach / 10, shares: reach / 20 }, ...o });
/** 저장된 마감 기록 한 줄 */
const stored = (month, o = {}) => ({ creator_id: "c1", month, followers_start: null, followers_start_date: null, followers_start_est: null, followers_end: null, followers_end_date: null, followers_end_est: null, followers_change: null, posts: 7, views: 777, views_days: 30, reach: 70, reach_days: 30, accounts_engaged: 1, follows: null, unfollows: null, save_rate: 1.5, share_rate: 0.5, top_posts: [], female_pct: null, female_date: null, needs_check: false, retro: true, ...o });
const one = (raw, closings = [], today = T) => { const r = monthly([raw], closings, today); return { ...r, cell: (m) => r.rows[0].months.find((x) => x.month === m) }; };

test("열은 2026-06부터 이번 달까지. 상태는 마감·마감 전·진행 중으로 나뉨", () => {
  const { months, day: last, cell } = one(cc(steady()), [stored("2026-06"), stored("2026-07")]);
  assert.deepEqual(months, ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]); assert.equal(last, "2026-12-24");
  assert.deepEqual(months.map((m) => cell(m).state), ["closed", "closed", "open", "open", "open", "open", "running"]);
  assert.deepEqual(one(cc(steady()), [], "2027-01-05").months.slice(-2), ["2026-12", "2027-01"]);
});

test("마감된 달은 마감 기록의 값 그대로 (지금 다시 계산하면 다른 값이 나와도)", () => {
  const top = [{ title: "저장된 글", permalink: "https://x", day: "2026-11-03", pr: true, reach: 9, views: 8 }];
  const { cell } = one(cc({ ...steady(), posts: [post("a", "2026-11-05")] }), [stored("2026-11", { followers_start: 500, followers_start_date: "2026-10-31", followers_end: 640, followers_end_date: "2026-11-30", followers_change: 140, follows: 200, unfollows: 55, top_posts: top })]);
  assert.deepEqual(cell("2026-11"), { month: "2026-11", state: "closed", followers: 640, followersAt: "2026-11-30", change: 140, changePct: 28, follows: 200, unfollows: 55, views: 777, viewsDays: 30, reach: 70, reachDays: 30, posts: 7, saveRate: 1.5, shareRate: 0.5, top });
});

test("마감 전인 달은 마감과 같은 함수로 계산한 값", () => {
  const raw = cc({ ...steady(), posts: [post("a", "2026-11-05"), post("b", "2026-11-30", 300), post("c", "2026-12-01")], months: [{ month: "2026-11", reach: 4000, views: 9999 }] });
  const { cell } = one(raw), c = cell("2026-11"), b = buildClosing(raw, "2026-11", [], false);
  assert.equal(c.state, "open");
  assert.deepEqual([c.views, c.viewsDays, c.reach, c.reachDays, c.follows, c.unfollows, c.posts, c.saveRate, c.shareRate, c.top, c.followers], [b.views, b.views_days, b.reach, b.reach_days, b.follows, b.unfollows, b.posts, b.save_rate, b.share_rate, b.top_posts, b.followers_end_est]);
  assert.deepEqual([c.views, c.viewsDays, c.reach, c.posts, c.top.map((p) => p.title)], [3000, 30, 4000, 2, ["글 b", "글 a"]]);
});

test("팔로워 증감 ①: 월초와 월말이 모두 실제 기록이면 그 차이", () => {
  const { cell } = one(cc(steady({ extra: { "2026-10-31": 12000, "2026-11-30": 12900 } }))), c = cell("2026-11");
  assert.deepEqual([c.followers, c.followersAt, c.change, c.changePct, "changeEst" in c, "followersEst" in c], [12900, "2026-11-30", 900, 7.5, false, false]);
});
test("팔로워 증감 ②: 한쪽이라도 추정이면 화면에 보이는 월말 값끼리의 차이 + 추정", () => {
  const s = steady(), { cell } = one(cc(s), [stored("2026-10", { followers_end_est: s.at("2026-10-31") - 40 })]), n = cell("2026-11"), d = cell("2026-12");
  assert.deepEqual([cell("2026-10").followers, cell("2026-10").followersEst, cell("2026-10").followersAt], [s.at("2026-10-31") - 40, true, null]);
  assert.deepEqual([n.followers, n.followersEst, n.change, n.changeEst], [s.at("2026-11-30"), true, 340, true]); // 저장된 10월 값과의 차이. 다시 계산한 월초 값(+300)이 아님
  assert.deepEqual([d.followers, "followersEst" in d, d.change, d.changeEst], [s.at("2026-12-24"), false, 240, true]); // 끝은 실제, 시작은 추정
  assert.equal(n.change + d.change, d.followers - cell("2026-10").followers); // 더하면 화면의 월말 값끼리의 차이와 같음
});
test("팔로워 증감 ②: 첫 달(6월)은 앞 달이 표에 없으므로 그 달 시작 값과 비교", () => {
  const s = steady({ from: "2026-05-28" }), { cell } = one(cc(s)); assert.deepEqual([cell("2026-06").change, cell("2026-06").changeEst], [300, true]);
  const c = one(cc(), [stored("2026-06", { followers_start_est: 1000, followers_end_est: 1250 })]).cell("2026-06"); assert.deepEqual([c.change, c.changePct, c.changeEst], [250, 25, true]);
});
test("팔로워 증감 ③: 월말 값이 없으면 팔로우 − 언팔로우 + 추정. 비교할 날이 부족해 숨긴 CC도 쓸 수 있음", () => {
  const { cell } = one(cc(steady({ realFrom: "2026-12-22" }))), c = cell("2026-11");
  assert.deepEqual([c.followers, c.follows, c.unfollows, c.change, c.changeEst, c.changePct], [null, 360, 60, 300, true, null]);
  const x = one(cc(), [stored("2026-11", { follows: 90, unfollows: 100 })]).cell("2026-11"); assert.deepEqual([x.change, x.changeEst], [-10, true]);
});
test("팔로워 증감 ③: 오차·뒤바뀜 의심으로 추정을 숨긴 CC는 팔로우 − 언팔로우도 쓰지 않음 → 값 없음", () => {
  const s = steady(), bad = cc({ ...s, followers: s.followers.map((f, i) => ({ ...f, followers: f.followers + i * 400 })) });
  const swapped = cc({ ...s, followers: s.followers.map((f) => ({ ...f, followers: f.followers + 100000 })), daily: s.daily.map((d) => ({ ...d, follows: d.unfollows, unfollows: d.follows })) });
  for (const raw of [bad, swapped]) for (const closings of [[], [stored("2026-11", { follows: 360, unfollows: 60 })]]) { const c = one(raw, closings).cell("2026-11"); assert.deepEqual([c.followers, c.change, c.changePct, "changeEst" in c], [null, null, null, false]); assert.ok(c.follows != null && c.unfollows != null); }
});

test("값이 없으면 0이 아니라 빈 값. 기록이 하나도 없는 달도 같음", () => {
  const c = one(cc()).cell("2026-08"), keys = ["followers", "followersAt", "change", "changePct", "follows", "unfollows", "views", "viewsDays", "reach", "reachDays", "posts", "saveRate", "shareRate"];
  assert.equal(c.state, "open"); for (const k of keys) assert.equal(c[k], null, k); assert.deepEqual(c.top, []);
  const s = steady(), gap = cc({ ...s, daily: s.daily.filter((d) => d.date !== "2026-09-10") }), x = one(gap).cell("2026-09"); assert.deepEqual([x.views, x.follows, x.change], [null, null, null]);
});

test("진행 중인 달: 어제까지의 값. 도달은 아직 없음", () => {
  const s = steady(), raw = cc({ ...s, posts: [post("a", "2026-12-02"), post("b", "2026-12-25")] }), c = one(raw).cell("2026-12");
  assert.deepEqual([c.state, c.followers, c.followersAt, c.views, c.viewsDays, c.follows, c.reach, c.reachDays, c.posts], ["running", s.at("2026-12-24"), "2026-12-24", 2400, 24, 288, null, null, 1]); // 오늘 올린 게시물은 아직
});
test("진행 중인 달: 어제 값이 아직 안 왔으면 이틀 전까지만 거슬러 감. 더 오래됐으면 비움", () => {
  const s = steady(), upTo = (d) => one(cc({ ...s, daily: s.daily.filter((x) => x.date <= d) })).cell("2026-12");
  assert.deepEqual([upTo("2026-12-22").views, upTo("2026-12-22").viewsDays], [2200, 22]); assert.deepEqual([upTo("2026-12-21").views, upTo("2026-12-21").follows], [null, null]);
  const late = cc({ ...s, daily: s.daily.map((d) => (d.date === "2026-12-24" ? { ...d, follows: null, unfollows: null } : d)) }), c = one(late).cell("2026-12");
  assert.deepEqual([c.views, c.viewsDays, c.follows, c.unfollows], [2400, 24, 276, 46]); // 팔로우 수만 늦게 오는 날
});
test("진행 중인 달: 1일에는 아직 아무 값도 없음. 지난달 팔로워를 이번 달 값으로 쓰지 않음", () => {
  const s = steady({ to: "2026-12-31" }), c = one(cc(s), [], "2027-01-01").cell("2027-01"); assert.deepEqual([c.state, c.followers, c.change, c.posts], ["running", null, null, null]);
  const x = one(cc(s), [], "2027-01-02").cell("2027-01"); assert.deepEqual([x.followers, x.change], [null, null]); // 1/1 기록이 아직 없음
});

test("계약이 끝난 뒤의 달은 「종료」. 끝난 달은 종료일까지만", () => {
  const s = steady({ to: "2026-10-20", realFrom: "2026-10-01" }), raw = cc({ ...s, contractState: "ended", contractEndedOn: "2026-10-20", posts: [post("a", "2026-10-20"), post("b", "2026-10-21")] });
  const { cell } = one(raw, [stored("2026-12")]); assert.deepEqual([cell("2026-10").state, cell("2026-11").state, cell("2026-12").state], ["open", "ended", "ended"]);
  assert.deepEqual([cell("2026-10").views, cell("2026-10").viewsDays, cell("2026-10").posts, cell("2026-10").followersAt], [2000, 20, 1, "2026-10-20"]); assert.deepEqual([cell("2026-11").views, cell("2026-12").posts], [null, null]);
  assert.equal(one(cc({ ...s, contractState: "ended" })).cell("2026-11").state, "open"); // 종료일을 모르면 끝난 달로 보지 않음
});
test("인스타를 연동한 적이 없는 CC는 표시를 붙임 (등록된 게시물만 셈)", () => {
  const r = monthly([cc({ noLink: true, posts: [post("a", "2026-11-05")] }), cc({ id: "c2" })], [], T).rows;
  assert.deepEqual([r[0].noLink, r[0].months.find((m) => m.month === "2026-11").posts, "noLink" in r[1]], [true, 1, false]);
});

// 요청서 ⑩의 2026년 11월 대조표: [팔로우−언팔로우, 조회수, 도달, 투고 수]
const NOV = { merumi: [2605, 1655503, 389006, 19], hina: [3762, 7332107, 2389333, 19], rui: [-36, 1153766, 152579, 11], momoco: [2557, 2265676, 210879, 17], "hirota momo": [-500, 1004630, 181170, 26], chihiro: [1414, 6689977, 2328580, 22], noa: [511, 1116727, 220902, 29], momoka: [1948, 3013098, 489672, 36], ryuoong: [759, 1608731, 353959, 19], koharu: [6419, 4094665, 336436, 15], rico: [422, 800688, 85056, 18] };
test("2026년 11월 대조표: 하루씩 받은 값에서 표의 숫자가 그대로 나옴", () => {
  const raws = Object.entries(NOV).map(([name, [net, views, reach, posts]], i) => {
    const s = steady({ start: 30000, realFrom: i === 2 ? "2026-12-22" : "2026-12-15" }), nov = day("2026-11-01", "2026-11-30"), part = (n, j) => Math.trunc(n / 30) + (j ? 0 : n % 30);
    const daily = s.daily.map((d) => { const j = nov.indexOf(d.date); return j < 0 ? d : { ...d, follows: 900 + part(net, j), unfollows: 900, views: part(views, j) }; });
    return cc({ id: name, name, daily, followers: s.followers, months: [{ month: "2026-11", reach, views }], posts: Array.from({ length: posts }, (_, k) => post(`${i}-${k}`, nov[k % 30])) });
  });
  const rico = raws.at(-1); rico.posts[0] = { ...rico.posts[0], kind: "pr", brand: "abib", linked: true }; rico.posts.push({ ...rico.posts[0], id: "rico-2", brand: "amuse", linked: undefined, m: {} }); // 한 게시물에 PR 카드 두 장: 등록된 줄은 19개, 투고는 18건
  for (const r of monthly(raws, [], T).rows) { const c = r.months.find((m) => m.month === "2026-11"); assert.deepEqual([c.change, c.changeEst, c.views, c.viewsDays, c.reach, c.posts], [NOV[r.name][0], true, NOV[r.name][1], 30, NOV[r.name][2], NOV[r.name][3]], r.name); }
  const ryuoong = raws.find((r) => r.name === "ryuoong"), real = { ...ryuoong, followers: [{ date: "2026-10-31", followers: steady({ start: 30000 }).at("2026-11-30") - 786 }, ...ryuoong.followers] }; // 10/31에 실제 기록이 있는 CC(ryuoong +786, koharu +6,787)는 표와 조금 다름
  const c = monthly([real], [], T).rows[0].months.find((m) => m.month === "2026-11"); assert.deepEqual([c.change, c.changeEst, c.follows - c.unfollows], [786, true, 759]);
});

test("합계: 더할 수 있는 항목에만. 추정이 섞이면 추정 표시, 값이 없는 달은 몇 달치인지", () => {
  const raw = cc({ ...steady({ from: "2026-08-01", extra: {} }), posts: [post("a", "2026-09-05"), post("b", "2026-11-05")] }), r = monthly([raw], [], T).rows[0];
  const sum = r.months.reduce((s, c) => s + (c.change ?? 0), 0); assert.deepEqual(rowTotal(r, "change"), { value: sum, est: true, n: 5, of: 7 });
  assert.deepEqual(rowTotal(r, "views"), { value: 100 * (31 + 30 + 31 + 30 + 24), est: false, n: 5, of: 7 }); assert.equal(rowTotal(r, "posts").value, 2);
  for (const k of ["followers", "reach", "saveRate"]) assert.equal(rowTotal(r, k), null, k); // 더할 수 없음
  assert.deepEqual(rowTotal(monthly([cc()], [], T).rows[0], "views"), { value: null, est: false, n: 0, of: 7 });
  const ended = monthly([cc({ ...steady({ to: "2026-10-20" }), contractState: "ended", contractEndedOn: "2026-10-20" })], [], T).rows[0]; assert.deepEqual([rowTotal(ended, "views").n, rowTotal(ended, "views").of], [5, 5]); // 「종료」인 달은 세지 않음
});
test("정렬: 월 머리글은 그 달 값으로, 값이 없는 CC는 오름차순·내림차순 모두 아래. 기본은 CC 번호순", () => {
  const mk = (id, views) => monthly([cc({ id })], views == null ? [] : [stored("2026-11", { creator_id: id, views })], T).rows[0], rows = [mk("a", 5), mk("b", null), mk("c", 9), mk("d", 1)], order = new Map([["d", 0], ["c", 1], ["b", 2], ["a", 3]]);
  const ids = (k, asc) => sortRows(rows, order, "views", k, asc).map((r) => r.id).join("");
  assert.equal(ids("2026-11", false), "cadb"); assert.equal(ids("2026-11", true), "dacb"); assert.equal(ids("cc", true), "dcba"); assert.equal(ids("cc", false), "abcd"); assert.equal(ids("sum", false), "cadb");
});

test("서버에서 모으기: 연동한 적이 없는 CC 표시, 마감 기록은 6월부터 모두. 비율은 숫자로, 칸이 없으면(SQL 실행 전) 마감 기록 없이", async () => {
  const tables = () => ({ creators: [{ id: "c1", name: "a", status: "active" }, { id: "c2", name: "b", status: "active" }], ig_accounts: [{ creator_id: "c1", status: "disconnected" }], brands: [], contents: [], audience_snapshots: [], creator_account_snapshots: [], creator_daily_metrics: [],
    creator_month_closings: [stored("2026-06", { save_rate: "1.25", share_rate: null }), stored("2026-11")] });
  const raws = await loadRaw(fakeDb(tables()), periodRange("all", T)); assert.deepEqual(raws.map((r) => r.noLink), [undefined, true]);
  const { rows } = await loadClosings(fakeDb(tables())); assert.deepEqual(rows.map((r) => [r.month, r.save_rate, r.share_rate]), [["2026-06", 1.25, null], ["2026-11", 1.5, 0.5]]);
  const old = await loadClosings(fakeDb(tables(), { missingTables: ["creator_month_closings"] })); assert.deepEqual(old.rows, []); assert.ok(old.error);
});
test("화면에서도 쓰는 계산이므로 서버 전용 코드를 불러오지 않음", () => {
  for (const f of ["monthly", "closingRow", "calc", "estimate"]) assert.doesNotMatch(fs.readFileSync(new URL(`../src/lib/insights/${f}.ts`, import.meta.url), "utf8"), /supabase|@\/lib\/ig\/(?!rules)|\.\/load|\.\/closing"/, f);
});
