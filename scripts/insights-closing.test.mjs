// 월 마감 바로잡기 테스트 (요청서 ⑩-A). 인스타 응답·DB·시계는 모두 가짜 — 실제 API와 실제 DB를 쓰지 않음.
// 가장 중요한 것: 마감 기록은 한번 저장하면 바꿀 수 없으므로, 값이 확정되기 전에는 저장하지 않음
import "./_ts-hooks.mjs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = {};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
const { NextRequest } = await import("next/server");
const R = await import("../src/lib/ig/rules.ts");
const { runDaily } = await import("../src/lib/ig/collect.ts");
const { archiveJob, archiveProgress } = await import("../src/lib/ig/archive.ts");
const { buildCreator, compareRow } = await import("../src/lib/insights/calc.ts");
const { buildClosing, closingReady, runClosings } = await import("../src/lib/insights/closing.ts");
const insightsApi = await import("../src/app/api/insights/route.ts"), exportApi = await import("../src/app/api/insights/export/route.ts");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, CC = uid(1), CC2 = uid(2), ADMIN = uid(90);
const span = (a, b) => Array.from({ length: R.diffDays(a, b) + 1 }, (_, i) => R.addDays(a, i));
const settledAt = (date) => `${R.addDays(date, 3)}T04:00:00+09:00`; // 3일 뒤 04시 수집 = 확정된 값

// ── A-1 마감 값 ──
const days = (a, b, o = {}) => span(a, b).map((date) => ({ date, views: 100, follows: 5, unfollows: 2, reach: 9, captured_at: settledAt(date), ...o }));
const raw = (o = {}) => ({ id: CC, code: "CC001", name: "a", handle: null, dormant: false, contractState: "active", contractEndedOn: null, connected: true, followers: [], daily: [], months: [], posts: [], audience: null, engaged: null, ...o });
const DEC = { month: "2026-12", reach: 700, reach_followers: 100, reach_non_followers: 300, views: 2950, accounts_engaged: 60, profile_links_taps: 4, metrics_captured_at: "2027-01-03T04:00:00+09:00" };
const NOV = { ...DEC, month: "2026-11", metrics_captured_at: "2026-12-15T00:00:00+09:00" };
const ended = (day) => ({ contractState: "ended", contractEndedOn: day });
const pick = (c) => c && [c.views, c.views_days, c.reach, c.accounts_engaged, c.reach_days, c.follows, c.unfollows];
const fig = (o, month = "2026-12") => pick(buildClosing(raw(o), month, [], false));
const without = (rows, date) => rows.filter((r) => r.date !== date);
const zero = { views: 0, follows: 0, unfollows: 0, reach: 0 };

test("마감 값: 31일인 달에 일별 값이 모두 있으면 조회수는 31일 합계(31일치), 도달은 월간 값(30일치)", () => {
  assert.deepEqual(fig({ daily: days("2026-12-01", "2026-12-31"), months: [DEC] }), [3100, 31, 700, 60, 30, 155, 62]);
  assert.deepEqual(fig({ daily: days("2026-11-01", "2026-11-30"), months: [NOV] }, "2026-11"), [3000, 30, 700, 60, 30, 150, 60]); // 30일인 달
});
test("마감 값: 하루가 빠지면 조회수는 월간 값(30일치), 팔로우·언팔로우는 비움 (0이 아님)", () => {
  assert.deepEqual(fig({ daily: without(days("2026-12-01", "2026-12-31"), "2026-12-31"), months: [DEC] }), [2950, 30, 700, 60, 30, null, null]);
  assert.deepEqual(fig({ daily: without(days("2026-12-01", "2026-12-31"), "2026-12-09"), months: [DEC] }), [2950, 30, 700, 60, 30, null, null]);
  const noViews = days("2026-12-01", "2026-12-31").map((d) => (d.date === "2026-12-09" ? { ...d, views: null } : d)); // 조회수만 하루 비어 있음
  assert.deepEqual(fig({ daily: noViews, months: [DEC] }), [2950, 30, 700, 60, 30, 155, 62]);
  assert.deepEqual(fig({ daily: noViews }), [null, null, null, null, null, 155, 62]); // 월간 값도 없으면 비움
  assert.equal(fig({}), null); // 저장할 것이 없음
});
test("마감 값: 「확인 필요」 구간(모두 0인 날 7일 이상)이 걸친 달은 일별 합계를 쓰지 않음", () => {
  const mark = (a, b) => days("2026-11-01", "2027-01-05").map((d) => (d.date >= a && d.date <= b ? { ...d, ...zero } : d));
  const c = buildClosing(raw({ daily: mark("2026-12-10", "2026-12-16"), months: [DEC] }), "2026-12", [], false);
  assert.deepEqual(pick(c), [2950, 30, 700, 60, 30, null, null]); assert.equal(c.needs_check, true);
  assert.deepEqual(fig({ daily: mark("2026-11-27", "2026-12-03"), months: [DEC] }), [2950, 30, 700, 60, 30, null, null]); // 전달에서 이어진 구간
  assert.deepEqual(fig({ daily: mark("2026-12-28", "2027-01-03"), months: [DEC] }), [2950, 30, 700, 60, 30, null, null]); // 다음 달로 이어진 구간
  assert.deepEqual(fig({ daily: mark("2026-12-10", "2026-12-15"), months: [DEC] }), [2500, 31, 700, 60, 30, 125, 50]); // 6일이면 실제 0으로 봄
});
test("마감 값: 계약이 달 중간에 끝난 CC는 종료일까지만. 종료일 뒤가 섞인 월간 값은 쓰지 않음", () => {
  const daily = days("2026-12-01", "2026-12-31");
  assert.deepEqual(fig({ ...ended("2026-12-20"), daily, months: [{ ...DEC, until: "2026-12-20" }] }), [2000, 20, 700, 60, 20, 100, 40]);
  assert.deepEqual(fig({ ...ended("2026-12-20"), daily, months: [DEC] }), [2000, 20, null, null, null, 100, 40]);
  assert.deepEqual(fig({ ...ended("2026-12-20"), daily: without(daily, "2026-12-02"), months: [{ ...DEC, until: "2026-12-20" }] }), [2950, 20, 700, 60, 20, null, null]);
  assert.deepEqual(fig({ ...ended("2026-12-30"), daily, months: [DEC] }), [3000, 30, 700, 60, 30, 150, 60]); // 월간 값도 30일까지라 그대로 맞음
  assert.deepEqual(fig({ ...ended("2026-12-31"), daily, months: [DEC] }), [3100, 31, 700, 60, 30, 155, 62]);
  assert.equal(fig({ ...ended("2026-11-30"), daily, months: [DEC] }), null);
});

// ── A-3 「계정 성과 (월간)」 카드 ──
test("카드: 지난달과 전월 모두 마감과 같은 숫자. 31일인 달은 며칠치인지 함께 보냄", () => {
  const nov = days("2026-11-01", "2026-11-30"), dec = days("2026-12-01", "2026-12-31"), card = (m) => m && [m.views, m.viewsDays, m.reach, m.engaged, m.reachDays];
  const cases = [{ daily: [...nov, ...dec], months: [NOV, DEC] }, { daily: [...nov.slice(1), ...dec.slice(1)], months: [NOV, DEC] }, { ...ended("2026-12-20"), daily: [...nov, ...dec], months: [NOV, DEC] }, { daily: dec }, { months: [DEC] }];
  for (const o of cases) for (const [today, k, month] of [["2027-01-05", "month", "2026-12"], ["2027-02-05", "monthPrev", "2026-12"], ["2027-01-05", "monthPrev", "2026-11"]])
    assert.deepEqual(card(buildCreator(raw(o), "7d", today)[k]), fig(o, month)?.slice(0, 5) ?? null, `${month} ${k} ${JSON.stringify(o).slice(0, 80)}`);
  const m = buildCreator(raw(cases[0]), "7d", "2027-01-05").month; assert.deepEqual([m.month, m.nonFollowerPct, m.linkTaps], ["2026-12", 75, 4]);
  const cut = buildCreator(raw(cases[2]), "7d", "2027-01-05").month; assert.deepEqual([cut.nonFollowerPct, cut.linkTaps], [null, null]); // 종료일 뒤가 섞인 값
});
test("카드: 마감된 달은 마감 기록의 숫자를 그대로 씀 (나중에 월간·일별 값이 바뀌어도)", () => {
  const closed = [{ month: "2026-12", views: 3100, views_days: 31, reach: 700, reach_days: 30, accounts_engaged: 60 }];
  const m = buildCreator(raw({ closed, daily: days("2026-12-01", "2026-12-30", { views: 999 }), months: [{ ...DEC, reach: 1, views: 1, accounts_engaged: 1 }] }), "7d", "2027-01-05").month;
  assert.deepEqual([m.views, m.viewsDays, m.reach, m.reachDays, m.engaged, m.nonFollowerPct], [3100, 31, 700, 30, 60, 75]);
  assert.equal(compareRow(raw({ closed, months: [DEC] }), "7d", "2027-01-05").nonFollowerPct, 75);
});

// ── A-2 마감 시점 (표) ──
test("마감 시점: 지난달 — 모두 확정이면 바로, 빠진 날이 있으면 과거분이 끝나고 8일부터, 끊긴 CC는 20일부터", () => {
  const ok = (day, o) => closingReady("2026-12", `2027-01-${day}`, { linked: true, connected: true, archived: false, complete: false, ...o });
  assert.equal(ok("03", { complete: true }), true);
  assert.deepEqual([ok("07", { archived: true }), ok("08", { archived: true })], [false, true]);
  assert.deepEqual([ok("08", {}), ok("20", {}), ok("31", {})], [false, false, false]); // 연동이 살아 있고 과거분이 진행 중이면 기다림
  assert.deepEqual([ok("08", { connected: false, archived: true }), ok("19", { connected: false }), ok("20", { connected: false })], [false, false, true]);
  assert.equal(ok("03", { connected: false, complete: true }), true); // 끊기기 전에 모두 받았으면 바로
  assert.equal(ok("01", { linked: false, connected: false }), true); // 연동한 적이 없음
});
test("마감 시점: 소급 — 과거분이 끝난 CC부터, 끊긴 CC는 2027-01-31부터, 진행 중이면 계속 기다림", () => {
  const ok = (today, o) => closingReady("2026-10", today, { linked: true, connected: true, archived: false, complete: false, ...o });
  assert.deepEqual([ok("2026-12-26", { archived: true }), ok("2026-12-26", {}), ok("2027-01-31", {}), ok("2027-03-01", {})], [true, false, false, false]);
  assert.deepEqual([ok("2027-01-30", { connected: false }), ok("2027-01-31", { connected: false })], [false, true]);
  assert.equal(ok("2026-12-26", { linked: false, connected: false }), true);
});

// ── 하루하루 실제 순서대로: 04:00 매일 수집 → 05:20 과거분·마감 → 06:00 팔로워 기록 ──
const dayViews = (d) => 1000 + +d.slice(8, 10), sumViews = (a, b) => span(a, b).reduce((s, d) => s + dayViews(d), 0);
/** 가짜 인스타. 월간 도달은 3일이 지나야 최종 값(700)이 되고, 그 전에는 덜 모인 값(500) */
function ig(over = () => null) {
  const calls = [];
  globalThis.fetch = async (u) => {
    const url = new URL(String(u)), q = url.searchParams, p = url.pathname.replace(/^\/v\d+\.\d+\//, ""), metric = q.get("metric") ?? "", tok = q.get("access_token"), since = Number(q.get("since")), until = Number(q.get("until"));
    const day = since ? R.jstDay(new Date(since * 1000).toISOString()) : null, n = Math.round((until - since) / 86400), today = R.jstDay(new Date().toISOString()), c = { p, metric, tok, day, n, today };
    calls.push(c);
    const total = (name, value, bd) => ({ name, total_value: { value, ...(bd ? { breakdowns: [{ results: Object.entries(bd).map(([k, v]) => ({ dimension_values: [k], value: v })) }] } : {}) } });
    let j = over(c);
    if (!j && p === "me/media") j = { data: [] };
    if (!j && p === "me") j = { followers_count: 5000 };
    if (!j && metric.includes("demographics")) j = { data: [] };
    if (!j && metric === "follows_and_unfollows") j = { data: [total(metric, 7, { FOLLOWER: 5 * n, NON_FOLLOWER: 2 * n })] };
    if (!j && n > 1) j = { data: [total(metric, metric === "reach" ? (today >= R.addDays(day, 33) ? 700 : 500) : metric === "views" ? sumViews(day, R.addDays(day, n - 1)) : 60, metric === "reach" ? { FOLLOWER: 100, NON_FOLLOWER: 300 } : null)] };
    if (!j) j = { data: metric.split(",").map((name) => total(name, name === "views" ? dayViews(day) : 9)) };
    return { ok: !j.error, json: async () => j };
  };
  return calls;
}
const months = (calls, tok = CC) => calls.filter((c) => c.tok === "tok-" + tok && c.metric === "views" && c.n > 1).map((c) => `${c.today} ${c.day.slice(0, 7)} ${c.n}일`);
const acct = (id, o = {}) => ({ creator_id: id, token: "tok-" + id, ig_user_id: "u", status: "active", backfill_done_at: "2026-12-01", daily_backfill_done: true, last_account_month: "2026-11", last_periodic_at: "2026-12-16T00:00:00Z",
  archive_since: "2026-06-01", archive_until: null, archive_done: true, archive_empty: [], archive_posts_at: "2026-12-26T00:00:00Z", ...o });
const cr = (id, o = {}) => ({ id, name: "cc" + id.slice(-1), code: "CC00" + id.slice(-1), status: "active", dormant: false, category: null, contract_state: "active", contract_date: "2026-08-01", contract_end: null, contract_ended_on: null, ...o });
const row = (id, date, o = {}) => ({ creator_id: id, date, views: dayViews(date), follows: 5, unfollows: 2, reach: 9, captured_at: settledAt(date), ...o });
const fol = (id, date) => ({ creator_id: id, date, followers: 5000 + 3 * R.diffDays("2026-12-15", date) }); // 하루 +3 = 팔로우 5 − 언팔로우 2 → 추정이 맞아떨어짐
const month = (id, m, o = {}) => ({ creator_id: id, date: m + "-01", metrics_month: m, reach: 400, views: 1, accounts_engaged: 50, account_raw: {}, metrics_captured_at: m === "2026-11" ? "2026-12-14T15:00:00+00:00" : null, ...o });
const PAST = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
/** 12/30 아침까지 모두 정상으로 받은 상태 */
const start = (accts, creators, o = {}) => ({ ig_accounts: accts, creators, brands: [], contents: [], content_metric_snapshots: [], audience_snapshots: [], ig_story_metrics: [], ig_collect_runs: [], content_insight_requests: [], creator_month_closings: [],
  creator_daily_metrics: accts.flatMap((a) => span("2026-06-01", "2026-12-26").map((d) => row(a.creator_id, d))),
  creator_account_snapshots: accts.flatMap((a) => [...span("2026-12-15", "2026-12-28").map((d) => fol(a.creator_id, d)), ...PAST.map((m) => month(a.creator_id, m))]), ...o });
const at = (day, time) => Date.parse(`${day}T${time}:00+09:00`);
/** from~to를 하루씩 실제 순서대로 돌림. ev[날짜]: 그날 03:10에 일어난 일 (계약 상태 적용) */
async function live(t, db, from, to, ev = {}) {
  const log = {}, soon = () => Date.now() + 60000;
  for (const d of span(from, to)) {
    t.mock.timers.setTime(at(d, "03:10")); ev[d]?.(db.tables);
    t.mock.timers.setTime(at(d, "04:00")); const daily = await runDaily(db, soon());
    t.mock.timers.setTime(at(d, "05:20")); const job = await archiveJob(db, soon());
    t.mock.timers.setTime(at(d, "06:00")); for (const c of db.tables.creators) db.tables.creator_account_snapshots.push(fol(c.id, R.addDays(d, -1)));
    log[d] = { daily, job, saved: db.tables.creator_month_closings.map((r) => `${r.creator_id.slice(-1)} ${r.month}`) };
  }
  return log;
}
const clock = (t, day = "2026-12-30") => t.mock.timers.enable({ apis: ["Date"], now: at(day, "00:00") });
const closed = (db, id, m) => db.tables.creator_month_closings.find((r) => r.creator_id === id && r.month === m);

test("12월분: 1/1·1/2에는 저장하지 않고 1/3 수집 뒤 저장. 월간 값은 3일 이후 한 번만 더 받고 팔로워 구성은 다시 받지 않음", async (t) => {
  clock(t); const calls = ig(), db = fakeDb(start([acct(CC)], [cr(CC)])), log = await live(t, db, "2026-12-30", "2027-01-05");
  const has = (d) => log[d].saved.includes("1 2026-12");
  assert.deepEqual(["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"].map(has), [false, false, false, true]);
  assert.ok(log["2026-12-30"].saved.includes("1 2026-11")); // 다 받은 11월은 바로
  assert.deepEqual(months(calls), ["2027-01-01 2026-12 30일", "2027-01-03 2026-12 30일"]);
  assert.deepEqual([...new Set(calls.filter((c) => /demographics/.test(c.metric)).map((c) => c.today))], ["2027-01-01"]);
  const c = closed(db, CC, "2026-12"); assert.deepEqual(pick(c), [sumViews("2026-12-01", "2026-12-31"), 31, 700, 60, 30, 155, 62]); // 도달은 다시 받은 최종 값
  assert.deepEqual([c.followers_end_date, c.followers_end, c.followers_start, c.followers_start_est, c.retro], ["2026-12-31", 5048, null, 4955, false]);
  const m = db.tables.creator_account_snapshots.find((r) => r.metrics_month === "2026-12"); assert.equal(R.isSettled("2026-12-31", m.metrics_captured_at), true); assert.equal(m.metrics_source ?? null, null);
});

test("12/31에 계약이 끝나는 CC의 12월분도 1/3에 저장 (종료 처리가 1/1 수집 전이든 뒤든)", async (t) => {
  clock(t);
  for (const when of ["2026-12-31", "2027-01-02"]) {
    const calls = ig(), db = fakeDb(start([acct(CC)], [cr(CC, { contract_end: "2026-12-31" })]));
    const log = await live(t, db, "2026-12-30", "2027-01-04", { [when]: (T) => Object.assign(T.creators[0], { contract_state: "ended", contract_ended_on: "2026-12-31" }) });
    assert.deepEqual(["2027-01-01", "2027-01-02", "2027-01-03"].map((d) => log[d].saved.includes("1 2026-12")), [false, false, true], when);
    assert.deepEqual(pick(closed(db, CC, "2026-12")), [sumViews("2026-12-01", "2026-12-31"), 31, 700, 60, 30, 155, 62], when); assert.equal(closed(db, CC, "2026-12").followers_end_date, "2026-12-31");
    assert.equal(months(calls).filter((x) => x.startsWith("2027-01-03")).length, 1); assert.equal(months(calls).filter((x) => x > "2027-01-04").length, 0);
    assert.ok(!calls.some((c) => c.day && c.n === 1 && c.day > "2026-12-31" && c.today > when), "종료일 뒤의 일별 값은 받지 않음");
  }
});

test("12/31에 계약이 끝나는 CC가 마지막 날 밤에 올린 게시물도 도달까지 마감에 들어감. 종료일이 지난 뒤 한 번만 더 확인", async (t) => {
  clock(t); const posted = "2026-12-31T11:00:00+0000", calls = ig((c) => c.p === "me/media" ? { data: Date.now() > Date.parse(posted) ? [{ id: "LAST", permalink: "https://www.instagram.com/reel/LAST/", media_type: "VIDEO", media_product_type: "REELS", caption: "마지막 글", timestamp: posted }] : [] }
    : c.p === "LAST/insights" ? { data: c.metric.split(",").map((name) => ({ name, values: [{ value: name === "reach" ? 300 : 30 }] })) } : null);
  const db = fakeDb(start([acct(CC)], [cr(CC, { contract_end: "2026-12-31" })]));
  await live(t, db, "2026-12-30", "2027-01-04", { "2026-12-31": (T) => Object.assign(T.creators[0], { contract_state: "ended", contract_ended_on: "2026-12-31" }) });
  const c = closed(db, CC, "2026-12"); assert.deepEqual([c.posts, c.top_posts.map((p) => [p.day, p.reach]), c.save_rate], [1, [["2026-12-31", 300]], 10]);
  assert.deepEqual(calls.filter((x) => x.p === "LAST/insights").map((x) => x.today), ["2027-01-01"]); assert.deepEqual(calls.filter((x) => x.p === "me/media" && x.today > "2027-01-02"), []); // 1/2의 목록 조회는 썸네일 찾기
});

test("다시 받은 월간 값에 도달이 빠져 있으면(일시 오류) 확정으로 보지 않고 다음 날 다시 받음", async (t) => {
  clock(t); const calls = ig((c) => (c.today === "2027-01-03" && c.n > 1 && c.metric === "reach" ? { error: { code: 100, message: "metric temporarily unavailable" } } : null));
  const db = fakeDb(start([acct(CC)], [cr(CC)])), log = await live(t, db, "2026-12-30", "2027-01-05");
  assert.deepEqual(["2027-01-03", "2027-01-04"].map((d) => log[d].saved.includes("1 2026-12")), [false, true]);
  assert.deepEqual(months(calls), ["2027-01-01 2026-12 30일", "2027-01-03 2026-12 30일", "2027-01-04 2026-12 30일"]); assert.equal(closed(db, CC, "2026-12").reach, 700);
});

test("12/26 상태(월간 값은 있고 일별 값은 12/22부터만): 11월분을 저장하지 않음. 과거분이 11월까지 채워지면 저장", async (t) => {
  clock(t, "2026-12-26");
  const T = start([acct(CC, { archive_done: false })], [cr(CC)]); T.creator_daily_metrics = T.creator_daily_metrics.filter((r) => r.date >= "2026-12-22" && r.date <= "2026-12-25"); T.creator_account_snapshots = T.creator_account_snapshots.filter((r) => r.metrics_month !== "2026-06" && !(r.date > "2026-12-25"));
  const db = fakeDb(T), r = await runClosings(db, "2026-12-26"); assert.deepEqual([r.ready, r.saved, T.creator_month_closings.length], [true, 0, 0]);
  T.creator_daily_metrics.push(...span("2026-11-01", "2026-12-21").map((d) => row(CC, d))); // 6~10월은 아직 받는 중
  assert.equal((await runClosings(db, "2026-12-27")).saved, 1);
  const c = closed(db, CC, "2026-11"); assert.deepEqual([...pick(c), c.followers_end, c.followers_end_est, c.retro], [sumViews("2026-11-01", "2026-11-30"), 30, 400, 50, 30, 150, 60, null, 4955, true]);
});

test("인스타가 값을 주지 않은 날이 있는 CC: 과거분이 끝났고 8일이 되면 있는 값으로. 아직 묻지 않은 날이 남아 있으면 기다림", async (t) => {
  clock(t, "2027-01-08"); const none = "2026-12-05";
  const T = start([acct(CC, { archive_empty: [none] })], [cr(CC)]); T.creator_daily_metrics.push(...span("2026-12-27", "2027-01-05").map((d) => row(CC, d))); T.creator_daily_metrics = T.creator_daily_metrics.filter((r) => r.date !== none);
  T.creator_account_snapshots.push(month(CC, "2026-12", { reach: 700, views: 2950, metrics_captured_at: "2027-01-03T04:00:00+09:00" }));
  const db = fakeDb(T); await runClosings(db, "2027-01-07"); assert.equal(closed(db, CC, "2026-12"), undefined);
  T.ig_accounts[0].archive_empty = []; await runClosings(db, "2027-01-08"); assert.equal(closed(db, CC, "2026-12"), undefined); // 완료 표시가 예전 것 (12/5를 아직 묻지 않음)
  T.ig_accounts[0].archive_empty = [none]; await runClosings(db, "2027-01-08"); assert.deepEqual(pick(closed(db, CC, "2026-12")), [2950, 30, 700, 50, 30, null, null]);
});

test("연동이 끊긴 CC와 연동한 적 없는 CC: 표대로 저장", async (t) => {
  clock(t, "2027-01-01");
  const T = start([acct(CC, { status: "disconnected" })], [cr(CC), cr(CC2)]); T.creator_daily_metrics = T.creator_daily_metrics.filter((r) => r.date >= "2026-11-10" && r.date <= "2026-12-12"); T.ig_accounts[0].archive_done = false;
  T.contents.push({ id: uid(20), creator_id: CC2, kind: "pr", status: "uploaded", product: "글", published_at: "2026-12-10" }, { id: uid(21), creator_id: CC, kind: "own", status: "uploaded", product: "글", published_at: "2026-12-05" });
  const db = fakeDb(T), months = async (today) => { await runClosings(db, today); return T.creator_month_closings.filter((r) => r.creator_id === CC).map((r) => r.month).sort(); };
  assert.deepEqual(await months("2027-01-01"), []);
  const never = closed(db, CC2, "2026-12"); assert.deepEqual([never.posts, ...pick(never)], [1, null, null, null, null, null, null, null]); // 연동한 적 없음 → 바로, 등록된 게시물 수만
  assert.deepEqual([await months("2027-01-08"), await months("2027-01-19")], [[], []]); assert.deepEqual(await months("2027-01-20"), ["2026-12"]);
  assert.deepEqual(await months("2027-01-30"), ["2026-12"]); assert.deepEqual(await months("2027-01-31"), [...PAST, "2026-12"]);
  assert.deepEqual([closed(db, CC, "2026-12").posts, ...pick(closed(db, CC, "2026-12"))], [1, null, null, null, null, null, null, null]); assert.deepEqual(pick(closed(db, CC, "2026-11")), [1, 30, 400, 50, 30, null, null]); // 있는 값으로
});

test("SQL보다 배포가 먼저: 마감만 건너뛰고 매일 수집·과거분은 그대로. SQL을 실행하면 다음 날 저장", async (t) => {
  clock(t); const calls = ig(), opts = { missing: { creator_month_closings: ["views_days", "reach_days", "follows", "unfollows"], creator_account_snapshots: ["metrics_captured_at"] } };
  const db = fakeDb(start([acct(CC)], [cr(CC)]), opts), log = await live(t, db, "2026-12-30", "2027-01-03");
  for (const d of Object.keys(log)) { assert.deepEqual(log[d].job.closings, { ready: false }, d); assert.deepEqual(log[d].saved, [], d); assert.deepEqual(log[d].daily.errors, [], d); assert.equal(log[d].job.archive.results[0].done, true, d); }
  assert.equal(db.tables.creator_account_snapshots.find((r) => r.metrics_month === "2026-12").reach, 500); assert.equal(db.tables.ig_accounts[0].last_account_month, "2026-12");
  assert.deepEqual(months(calls), ["2027-01-01 2026-12 30일"]); // 받은 시각을 남길 수 없으면 다시 받지 않음 (매일 반복해서 받는 것을 막음)
  opts.missing = {}; const after = await live(t, db, "2027-01-04", "2027-01-05");
  assert.ok(after["2027-01-04"].saved.includes("1 2026-12")); assert.deepEqual(months(calls), ["2027-01-01 2026-12 30일", "2027-01-04 2026-12 30일"]); assert.equal(closed(db, CC, "2026-12").reach, 700);
});

test("과거분: 확정되기 전에 받은 달과 계약 종료일이 바뀐 달만 다시 받음. 매일 수집이 받은 달에 소급 표시를 붙이지 않음", async (t) => {
  clock(t, "2027-01-06"); const calls = ig(), T = start([acct(CC)], [cr(CC, { contract_state: "ended", contract_ended_on: "2026-12-20" })]);
  T.creator_daily_metrics = T.creator_daily_metrics.filter((r) => r.date <= "2026-12-20"); T.creator_account_snapshots.push(month(CC, "2026-12", { reach: 999, accounts_engaged: 999, metrics_captured_at: "2027-01-01T04:00:00+09:00" })); // 종료 처리 전에 한 달 전체로 받음
  const db = fakeDb(T); t.mock.timers.setTime(at("2027-01-06", "05:20")); T.ig_collect_runs.push({ job: "daily", started_at: new Date().toISOString(), finished_at: new Date().toISOString(), log: {} });
  assert.deepEqual((await archiveProgress(db, CC)).monthsLeft, ["2026-12"]);
  await archiveJob(db, Date.now() + 60000);
  assert.deepEqual(months(calls), ["2027-01-06 2026-12 20일"]);
  const m = T.creator_account_snapshots.find((r) => r.metrics_month === "2026-12"); assert.deepEqual([m.reach, m.account_raw.until, m.metrics_source ?? null], [700, "2026-12-20", null]);
  assert.deepEqual(pick(closed(db, CC, "2026-12")), [sumViews("2026-12-01", "2026-12-20"), 20, 700, 60, 20, 100, 40]); assert.deepEqual((await archiveProgress(db, CC)).monthsLeft, []);
});

test("「계정 성과」 카드 = 마감 기록 = 엑셀 「월별」. 나중에 월간 값이 바뀌어도 같음", async (t) => {
  clock(t); ig(); const T = start([acct(CC)], [cr(CC)], { profiles: [{ id: ADMIN, role: "admin", status: "active" }], insight_exports: [], clients: [], insight_viewers: [] }), db = fakeDb(T);
  Object.assign(globalThis.__fakeSupabase, { db, users: { t: ADMIN }, uploads: [] });
  const auth = { authorization: "Bearer t" };
  const card = async () => (await (await insightsApi.GET(new NextRequest(`https://x.example.com/api/insights?view=creator&period=7d&creatorId=${CC}`, { headers: auth }))).json()).data;
  const excel = async () => {
    const res = await exportApi.POST(new NextRequest("https://x.example.com/api/insights/export", { method: "POST", headers: auth, body: JSON.stringify({ creatorIds: [CC], from: "2026-11-01", to: "2027-01-01" }) })); assert.equal(res.status, 200);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await res.arrayBuffer()); const [head, ...rows] = wb.getWorksheet("월별").getSheetValues().slice(1).map((r) => r.slice(1));
    return Object.fromEntries(rows.map((r) => [r[0], ["조회수", "조회수 집계 일수", "도달", "도달 집계 일수", "팔로우", "언팔로우"].map((h) => r[head.indexOf(h)] ?? null)]));
  };
  await live(t, db, "2026-12-30", "2027-01-02"); const before = (await card()).month; // 마감 전에도 같은 함수로 계산 (도달은 아직 덜 모인 값)
  assert.deepEqual([before.views, before.viewsDays, before.reach, before.reachDays], [sumViews("2026-12-01", "2026-12-31"), 31, 500, 30]);
  await live(t, db, "2027-01-03", "2027-01-03");
  for (let i = 0; i < 2; i++) {
    const v = await card(), x = await excel();
    for (const [m, c] of [[v.month, closed(db, CC, "2026-12")], [v.monthPrev, closed(db, CC, "2026-11")]]) {
      assert.deepEqual([m.month, m.views, m.viewsDays, m.reach, m.reachDays, m.engaged], [c.month, c.views, c.views_days, c.reach, c.reach_days, c.accounts_engaged]);
      assert.deepEqual(x[c.month], [c.views, c.views_days, c.reach, c.reach_days, c.follows, c.unfollows]);
    }
    assert.deepEqual([v.month.views, v.month.viewsDays, v.month.reach, v.month.reachDays], [sumViews("2026-12-01", "2026-12-31"), 31, 700, 30]);
    Object.assign(T.creator_account_snapshots.find((r) => r.metrics_month === "2026-12"), { reach: 1, views: 1, accounts_engaged: 1 }); T.creator_daily_metrics.find((r) => r.date === "2026-12-03").views = 7; // 마감 뒤에 바뀜
  }
});
