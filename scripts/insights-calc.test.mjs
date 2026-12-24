// 인사이트 화면 계산 테스트 (요청서 ⑦-3). 화면과 분리된 계산 파일만 확인
import "./_ts-hooks.mjs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
const { periodRange, buildCreator, compareRow, median } = await import("../src/lib/insights/calc.ts");
const T = "2026-12-24";
const post = (o) => ({ id: "p" + Math.random(), kind: "own", brand: null, title: "t", permalink: null, thumb: null, day: "2026-12-20", ...o, m: { captured_at: "2026-12-23T00:00:00Z", ...o.m } });
const cc = (o = {}) => ({ id: "c1", code: "CC001", name: "merumi", handle: "@m", dormant: false, contractState: "active", contractEndedOn: null, connected: true, followers: [], daily: [], months: [], posts: [], audience: null, engaged: null, ...o });

test("기간: 7일은 어제까지 7일, 비교 기준은 시작 전날", () => {
  assert.deepEqual(periodRange("7d", T), { key: "7d", start: "2026-12-17", end: "2026-12-23", days: 7, base: "2026-12-16", prevStart: "2026-12-10", prevEnd: "2026-12-16" });
  assert.deepEqual([periodRange("30d", T).start, periodRange("30d", T).prevEnd], ["2026-11-24", "2026-11-23"]);
  assert.deepEqual([periodRange("this_month", T).start, periodRange("this_month", T).days], ["2026-12-01", 23]);
  assert.deepEqual([periodRange("this_month", "2027-01-01").start, periodRange("this_month", "2027-01-01").end], ["2027-01-01", "2027-01-01"]);
  const lm = periodRange("last_month", "2027-01-05"); assert.deepEqual([lm.start, lm.end, lm.base, lm.days], ["2026-12-01", "2026-12-31", "2026-11-30", 31]);
});

test("팔로워 증감은 기간 시작 전날과 비교. 0명·빈 값 행은 무시. 기록이 없으면 null", () => {
  const f = [{ date: "2026-12-16", followers: 1000 }, { date: "2026-12-18", followers: null }, { date: "2026-12-20", followers: 0 }, { date: "2026-12-23", followers: 1111 }];
  const v = buildCreator(cc({ followers: f }), "7d", T);
  assert.deepEqual([v.now.followers, v.now.change, v.now.changePct, v.now.followersFrom, v.now.followersAt], [1111, 111, 11.1, "2026-12-16", "2026-12-23"]);
  const short = buildCreator(cc({ followers: [f[3]] }), "7d", T);
  assert.deepEqual([short.now.followers, short.now.change], [1111, null]);
  assert.deepEqual(buildCreator(cc(), "7d", T).now.followers, null);
});

test("증감 막대: 하루 차이가 나는 날만. 팔로우·언팔로우는 데이터 있는 날만", () => {
  const v = buildCreator(cc({ followers: [["2026-12-16", 100], ["2026-12-17", 110], ["2026-12-20", 140], ["2026-12-21", 135]].map(([date, followers]) => ({ date, followers })),
    daily: [{ date: "2026-12-17", follows: 12, unfollows: 2 }], posts: [post({ day: "2026-12-17", title: "릴스" })] }), "7d", T);
  assert.equal(v.days.length, 7);
  const d = Object.fromEntries(v.days.map((x) => [x.date, x]));
  assert.deepEqual([d["2026-12-17"].change, d["2026-12-17"].follows, d["2026-12-17"].posts.length], [10, 12, 1]);
  assert.equal(d["2026-12-20"].change, null); assert.equal(d["2026-12-21"].change, -5); assert.equal(d["2026-12-21"].follows, null);
});

test("도달은 중앙값, 비율은 합계÷합계, 도달 없는 게시물 제외, 없는 지표는 0이 아니라 null", () => {
  assert.equal(median([5, 1, 100]), 5); assert.equal(median([1, 3]), 2); assert.equal(median([]), null);
  const v = buildCreator(cc({ posts: [
    post({ m: { reach: 100, saved: 10, shares: 1, likes: 5, comments: 0, views: 100, avg_watch_time: 10, skip_rate: 20 } }),
    post({ m: { reach: 900, saved: 0, shares: 9, likes: 5, comments: 0, views: 300, avg_watch_time: 2, skip_rate: 60 } }),
    post({ m: { likes: 999, saved: 50 } }), post({ m: { reach: 0, saved: 3 } }),
  ] }), "7d", T);
  assert.deepEqual([v.now.posts, v.now.reachMedian, v.now.saveRate, v.now.shareRate, v.now.engRate], [4, 500, 1, 1, 3]);
  assert.deepEqual([v.now.watch, v.now.skipRate], [4, 50]); // 조회수로 가중
  const none = buildCreator(cc(), "7d", T);
  assert.deepEqual([none.now.posts, none.now.reachMedian, none.now.saveRate, none.now.watch, none.now.skipRate], [0, null, null, null, null]);
});

test("PR 카드와 일반 투고로 두 번 저장된 게시물은 한 번만 셈 (합치기 전에도)", () => {
  const link = "https://www.instagram.com/reel/ABC/";
  const v = buildCreator(cc({ posts: [post({ id: "own", permalink: link, m: { reach: 50 } }), post({ id: "pr", kind: "pr", brand: "B", permalink: "https://instagram.com/p/ABC/?x=1", m: { captured_at: null } })] }), "7d", T);
  assert.equal(v.now.posts, 1); assert.equal(v.posts[0].id, "pr"); assert.equal(v.posts[0].reach, 50);
  assert.equal(v.pr.posts, 1); assert.equal(v.own.posts, 0);
});

test("PR·일반 비교와 브랜드별, 이전 기간", () => {
  const v = buildCreator(cc({ posts: [post({ kind: "pr", brand: "A", m: { reach: 10 } }), post({ kind: "deal", brand: "B", m: { reach: 30 } }), post({ m: { reach: 99 } }), post({ day: "2026-12-12", m: { reach: 7 } }), post({ day: "2026-12-24", m: { reach: 5000 } })] }), "7d", T);
  assert.deepEqual([v.pr.posts, v.pr.reachMedian, v.own.posts, v.prev.posts, v.prev.reachMedian], [2, 20, 1, 1, 7]);
  assert.deepEqual(v.brands.map((b) => [b.brand, b.posts]), [["A", 1], ["B", 1]]);
  assert.equal(v.posts[0].elapsed, 3);
});

test("연결이 끊긴 CC: 공개 데이터(팔로워·투고 수)만, 나머지는 비움", () => {
  const raw = cc({ connected: false, followers: [{ date: "2026-12-16", followers: 10 }, { date: "2026-12-23", followers: 12 }], posts: [post({ m: { reach: 10, saved: 1, likes: 3 } })],
    months: [{ month: "2026-11", reach: 5, reach_followers: 1, reach_non_followers: 4 }], audience: { female: 80, unknown: 50, ages: [["18–24", 50]], countries: [], cities: [], date: "2026-12-01" } });
  const v = buildCreator(raw, "7d", T), r = compareRow(raw, "7d", T);
  assert.deepEqual([v.now.change, v.now.posts, v.now.reachMedian, v.now.saveRate, v.month, v.audience], [2, 1, null, null, null, null]);
  assert.equal(v.posts[0].likes, 3); assert.equal(v.posts[0].reach, null);
  assert.deepEqual([r.followers, r.nonFollowerPct, r.female, r.connected], [12, null, null, false]);
});

test("월간: 지난달과 전월. 비팔로워 비중 = 비팔로워 ÷ (팔로워+비팔로워)", () => {
  const raw = cc({ months: [{ month: "2026-10", reach: 50, reach_followers: 25, reach_non_followers: 25, views: null }, { month: "2026-11", reach: 100, reach_followers: 20, reach_non_followers: 60, views: 500 }] });
  const v = buildCreator(raw, "7d", T);
  assert.deepEqual([v.month.month, v.month.reach, v.month.nonFollowerPct, v.month.views], ["2026-11", 100, 75, 500]);
  assert.deepEqual([v.monthPrev.nonFollowerPct, v.monthPrev.views], [50, null]);
  assert.equal(compareRow(raw, "7d", T).nonFollowerPct, 75);
  assert.equal(buildCreator(cc({ months: [{ month: "2026-10", reach: 50 }] }), "7d", T).month, null);
});

test("자동 요약은 선택한 기간의 값으로만 만듦", () => {
  const v = buildCreator(cc({ followers: [{ date: "2026-12-16", followers: 100 }, { date: "2026-12-23", followers: 90 }], posts: [post({ title: "A", m: { reach: 100, saved: 9 } }), post({ title: "B", kind: "pr", m: { reach: 50, saved: 1 } }), post({ day: "2026-10-01", title: "옛날", m: { reach: 9, saved: 9 } })] }), "7d", T);
  const k = Object.fromEntries(v.summary.map((s) => [s.k, s]));
  assert.equal(k.followers.change, -10); assert.equal(k.best.title, "A");
  assert.ok(!JSON.stringify(v.summary).includes("옛날"));
  assert.deepEqual(buildCreator(cc(), "7d", T).summary, [{ k: "nodata" }]);
});

// ── 권한: CC·브랜드 계정으로 직접 불러도 다른 CC 데이터가 나오지 않음 ──
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
test("운영진·열람자가 아니면 새 API는 403, 로그인하지 않으면 401 (데이터를 읽지 않음)", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake.local"; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon"; process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";
  const { GET } = await import("../src/app/api/insights/route.ts");
  const req = (auth) => ({ url: "http://x/api/insights?view=creator&creatorId=c1&period=7d", headers: new Headers(auth ? { authorization: "Bearer t" } : {}) });
  for (const [role, status, want] of [["creator", "active", 403], ["brand", "active", 403], ["ahchannel", "active", 403], ["admin", "disabled", 403]]) {
    const urls = [];
    globalThis.fetch = async (u) => { urls.push(String(u)); return new Response(JSON.stringify(String(u).includes("/auth/") ? { id: "u1", aud: "authenticated", email: "x" } : { role, status }), { status: 200, headers: { "content-type": "application/json" } }); };
    const res = await GET(req(true)); const body = await res.json();
    assert.equal(res.status, want, role); assert.deepEqual(Object.keys(body), ["error"]);
    assert.ok(urls.every((u) => u.includes("/auth/") || u.includes("/profiles") || u.includes("/insight_viewers")), "다른 표를 읽음: " + urls);
  }
  assert.equal((await GET(req(false))).status, 401);
});

test("서버에서 모으기: 필요한 표가 없어도(SQL 실행 전) 동작하고, 합쳐진 일반 투고는 빠짐. 원본 응답은 결과에 없음", async () => {
  const { fakeDb } = await import("./_fake-db.mjs");
  const { loadRaw } = await import("../src/lib/insights/load.ts");
  const tables = () => ({
    creators: [{ id: "c1", name: "merumi", status: "active", contract_state: "active" }, { id: "c2", name: "x", status: "on_hold" }], ig_accounts: [{ creator_id: "c1", status: "active", token: "SECRET" }], brands: [{ id: "b1", name: "A" }],
    creator_account_snapshots: [{ creator_id: "c1", date: "2026-12-16", followers: 10 }, { creator_id: "c1", date: "2026-12-23", followers: 15 }],
    contents: [{ id: "p1", creator_id: "c1", kind: "pr", status: "uploaded", brand_id: "b1", published_at: "2026-12-20", posted_at: null, permalink: null }, { id: "old", creator_id: "c1", kind: "own", status: "uploaded", published_at: "2026-01-01", posted_at: null },
      { id: "m", creator_id: "c1", kind: "own", status: "canceled", published_at: "2026-12-20", posted_at: null }],
    content_metric_snapshots: [{ id: 1, content_id: "p1", captured_at: "2026-12-23T00:00:00Z", reach: 40, saved: 4 }],
    creator_daily_metrics: [{ creator_id: "c1", date: "2026-12-23", follows: 9, unfollows: 1 }],
    audience_snapshots: [{ creator_id: "c1", date: "2026-12-01", raw: [{ total_value: { breakdowns: [{ dimension_keys: ["age", "gender"], results: [{ dimension_values: ["18-24", "F"], value: 80 }, { dimension_values: ["18-24", "M"], value: 20 }] }] } }] }], ig_story_metrics: [],
  });
  const p = periodRange("7d", T);
  const [raw] = await loadRaw(fakeDb(tables()), p, "c1"), v = buildCreator(raw, "7d", T);
  assert.deepEqual([v.now.change, v.now.posts, v.pr.posts, v.now.saveRate, v.brands[0].brand, v.audience.female, v.days.at(-1).follows], [5, 1, 1, 10, "A", 80, 9]);
  assert.ok(!/SECRET|dimension_values/.test(JSON.stringify(v)));
  const before = await loadRaw(fakeDb(tables(), { missingTables: ["creator_daily_metrics", "ig_story_metrics"], missing: { contents: ["posted_at"] } }), p);
  assert.deepEqual(before.map((r) => r.id), ["c1"]); assert.equal(buildCreator(before[0], "7d", T).now.posts, 1);
});
