// 링크가 같은 PR 카드 여러 장 테스트 (요청서 ⑩-A-9): 영상 하나로 두세 브랜드를 소개하면 인사이트에서는 투고 1건. DB는 가짜 — 실제 DB에는 연결하지 않음.
// 가장 중요한 것: 브랜드별 비교에는 각 브랜드에 1건씩 남고, PR 투고 건수·이행률·평가·정산은 카드 수 그대로
import "./_ts-hooks.mjs";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ExcelJS from "exceljs";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = {};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
const { NextRequest } = await import("next/server");
const { buildCreator, compareRow, periodRange } = await import("../src/lib/insights/calc.ts");
const { buildClosing } = await import("../src/lib/insights/closingRow.ts");
const { monthly } = await import("../src/lib/insights/monthly.ts");
const { loadRaw } = await import("../src/lib/insights/load.ts");
const [exportApi, scorecard] = await Promise.all(["insights/export", "scorecard"].map((p) => import(`../src/app/api/${p}/route.ts`)));

const TODAY = "2026-12-25", url = (c) => `https://www.instagram.com/reel/${c}/`; // 최근 7일은 12/18~12/24, 이전 기간은 12/11~12/17
const M = (reach, o = {}) => ({ captured_at: "2026-12-24T00:00:00Z", reach, views: reach * 2, saved: reach / 10, shares: reach / 100, likes: 5, comments: 1, ...o });
const card = (id, brand, o = {}) => ({ id, kind: "pr", brand, title: `${brand} 글`, permalink: url("ABC"), thumb: null, day: "2026-12-20", m: {}, ...o });
const own = (id, o = {}) => ({ ...card(id, null), kind: "own", title: `일상 ${id}`, permalink: url(id), linked: true, ...o });
const cc = (posts, o = {}) => ({ id: "c1", code: "CC001", name: "merumi", handle: "@m", dormant: false, contractState: "active", contractEndedOn: null, connected: true, followers: [], daily: [], months: [], posts, audience: null, engaged: null, ...o });
const week = (posts, staff) => buildCreator(cc(posts), "7d", TODAY, staff);
const names = (p) => p.brand?.split(", ").sort() ?? [];

test("링크가 같은 PR 카드 2~3장은 투고 1건. 브랜드별 비교에는 각 브랜드에 1건씩", () => {
  const same = [card("a", "abib"), card("b", "amuse", { linked: true, m: M(1000) }), card("c", "naming", { permalink: "https://instagram.com/p/ABC/?x=1" })];
  const rest = [card("d", "abib", { permalink: url("XYZ"), linked: true, m: M(3000) }), own("e", { m: M(400) })];
  for (const n of [2, 3]) {
    const posts = [...same.slice(0, n), ...rest], v = week(posts), p = v.posts.find((x) => x.id === "b");
    assert.deepEqual([v.now.posts, v.pr.posts, v.own.posts, v.posts.length, compareRow(cc(posts), "7d", TODAY).posts], [3, 2, 1, 3, 3]);
    assert.deepEqual([v.now.reachMedian, v.pr.reachMedian, v.now.saveRate, v.now.shareRate], [1000, 2000, 10, 1]);
    assert.deepEqual(v.brands.map((b) => [b.brand, b.posts, b.reachMedian]), [["abib", 2, 2000], ["amuse", 1, 1000], ["naming", 1, 1000]].slice(0, n)); // 브랜드마다 같은 게시물의 지표
    assert.equal(v.days.find((d) => d.date === "2026-12-20").posts.length, 3); // 그래프의 게시일 점
    assert.deepEqual([names(p), p.reach, p.pr], [["abib", "amuse", "naming"].slice(0, n), 1000, true]); // 화면의 PR 표시에는 브랜드를 모두
  }
});

test("지표와 투고일은 인스타와 연결된 카드의 값. 그 카드에 없는 항목만 다른 카드에서 채움", () => {
  const posts = [card("a", "abib", { day: "2026-12-12", m: M(5, { views: 7, skip_rate: 30 }) }), card("b", "amuse", { linked: true, m: M(1000) })];
  for (const list of [posts, [...posts].reverse()]) {
    const v = week(list), [p] = v.posts;
    assert.deepEqual([p.id, p.title, p.day, p.reach, p.views, p.saveRate, p.skipRate], ["b", "amuse 글", "2026-12-20", 1000, 2000, 10, 30]);
    assert.deepEqual([v.now.posts, v.prev.posts], [1, 0]); // 연결되지 않은 카드에 적힌 12/12에는 세지 않음
  }
  assert.deepEqual([posts[0].m.reach, posts[1].m.skip_rate], [5, undefined]); // 받은 원본은 바꾸지 않음
});

test("연결된 카드가 없으면(연동한 적 없는 CC) 가장 이른 투고일로 1건", () => {
  const v = week([card("a", "abib", { day: "2026-12-21" }), card("b", "amuse", { day: null }), card("c", "naming", { day: "2026-12-19", m: M(50) })]);
  assert.deepEqual([v.now.posts, v.posts[0].day, v.posts[0].reach, names(v.posts[0])], [1, "2026-12-19", 50, ["abib", "amuse", "naming"]]);
  assert.equal(week([card("a", "abib", { day: null }), card("b", "amuse", { day: null })]).now.posts, 0); // 투고일을 모르면 지금처럼 세지 않음
});

test("일반 투고로 먼저 저장된 게시물에 PR 카드가 여러 장(DB에서는 합치지 않는 경우): PR 1건. 지표와 투고일은 인스타와 연결된 쪽", () => {
  const v = week([own("o", { permalink: url("ABC"), m: M(700), tagged: true }), card("a", "abib", { day: "2026-12-12" }), card("b", "amuse", { day: "2026-12-21" })], true), [p] = v.posts;
  assert.deepEqual([v.now.posts, v.prev.posts, v.pr.posts, v.own.posts], [1, 0, 1, 0]);
  assert.deepEqual([p.day, p.reach, p.pr, "noCard" in p, names(p)], ["2026-12-20", 700, true, false, ["abib", "amuse"]]);
  assert.deepEqual(v.brands.map((b) => [b.brand, b.posts, b.reachMedian, "noCard" in b]), [["abib", 1, 700, false], ["amuse", 1, 700, false]]);
});

test("PR 카드가 1장이면 지금과 같음: 카드에 적힌 투고일 그대로, 없는 지표만 일반 투고에서", () => {
  const v = week([own("o", { permalink: url("ABC"), m: M(700) }), card("a", "abib", { day: "2026-12-19", m: { likes: 9 } })]), [p] = v.posts;
  assert.deepEqual([v.now.posts, p.id, p.day, p.reach, p.likes, p.brand], [1, "a", "2026-12-19", 700, 9, "abib"]);
});

test("링크가 다르거나 없거나 게시물 주소가 아니면 합치지 않음", () => {
  const profile = "https://www.instagram.com/merumi/", v = week([[null, null], [profile, profile], [url("E1"), url("E2")]].flatMap((pair, i) => pair.map((permalink, j) => card(`${i}${j}`, j ? "amuse" : "abib", { permalink }))));
  assert.deepEqual([v.now.posts, v.brands.map((b) => b.posts)], [6, [3, 3]]);
});

test("같은 브랜드의 카드가 두 장이면 그 브랜드에도 1건, 이름은 한 번만. 브랜드를 모르는 카드는 「—」에 1건", () => {
  const v = week([card("a", "abib", { linked: true, m: M(100) }), card("b", "abib"), card("c", null, { kind: "deal" }), card("d", null, { kind: "deal" })]);
  assert.deepEqual(v.brands.map((b) => [b.brand, b.posts]).sort(), [["abib", 1], ["—", 1]].sort()); assert.equal(v.posts[0].brand, "abib");
});

test("월 마감과 「월별 이력」: 투고 수·저장률·상위 게시물도 1건으로", () => {
  const raw = cc([card("a", "abib", { day: "2026-11-05", m: M(1000) }), card("b", "amuse", { day: "2026-11-05", linked: true, m: M(1000) }), own("e", { day: "2026-11-06", m: M(3000, { saved: 30 }) })]);
  const c = buildClosing(raw, "2026-11", [], false), nov = monthly([raw], [], TODAY).rows[0].months.find((m) => m.month === "2026-11");
  assert.deepEqual([c.posts, c.save_rate, c.top_posts.map((p) => [p.title, p.pr, p.reach])], [2, 3.25, [["일상 e", false, 3000], ["amuse 글", true, 1000]]]);
  assert.deepEqual([nov.posts, nov.saveRate, nov.top.length], [2, 3.25, 2]);
});

// ── 서버에서 모으기 · 엑셀 · 평가 ──
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, CC = uid(1), ADMIN = uid(90);
const row = (n, kind, link, day, o = {}) => ({ id: uid(n), creator_id: CC, brand_id: null, kind, status: "uploaded", product: `글 ${n}`, caption: "", permalink: url(link), ig_media_id: null, published_at: day, posted_at: null, year_month: day.slice(0, 7), client: null, ...o });
let T, db;
beforeEach(() => {
  T = {
    profiles: [{ id: ADMIN, role: "admin", status: "active" }], insight_viewers: [], insight_exports: [], clients: [{ id: "k1", name: "주식회사비밀" }],
    creators: [{ id: CC, code: "CC001", name: "cc-a", status: "active", contract_state: "active", contract_date: "2026-06-01", category: null, monthly_quota: 4 }], brands: [{ id: "b1", name: "Abib", aliases: [] }, { id: "b2", name: "Amuse", aliases: [] }],
    assignments: [{ brand_id: "b1", creator_id: CC, year_month: "2026-11", quota: 1 }, { brand_id: "b2", creator_id: CC, year_month: "2026-11", quota: 1 }],
    ig_accounts: [{ creator_id: CC, status: "active" }], creator_account_snapshots: [], creator_daily_metrics: [], audience_snapshots: [], ig_story_metrics: [], creator_month_closings: [], deals: [], creator_follower_snapshots: [], creator_quota_periods: [], creator_reviews: [], creator_gate_events: [], party_contracts: [],
    // 20~22는 같은 게시물. 21만 인스타와 연결됨(11/30 투고). 20에는 다음 달, 22에는 이틀 전으로 적혀 있음
    contents: [row(20, "pr", "SAME", "2026-12-02", { brand_id: "b1", product: "Abib 세럼", year_month: "2026-11" }), row(21, "pr", "SAME", "2026-11-30", { brand_id: "b2", product: "Amuse 틴트", ig_media_id: "CANARYmedia21", posted_at: "2026-11-30T03:00:00Z" }), row(22, "deal", "SAME", "2026-11-28", { client: "주식회사비밀", product: "비밀 신제품" }), row(23, "own", "OTHER", "2026-12-10", { ig_media_id: "CANARYmedia23" })],
    content_metric_snapshots: [[21, 5000], [23, 800]].map(([n, reach]) => ({ id: "s" + n, content_id: uid(n), captured_at: "2026-12-24T00:00:00Z", reach, views: reach * 2, saved: 10, likes: 5, comments: 1, shares: 1 })),
  };
  db = fakeDb(T); Object.assign(globalThis.__fakeSupabase, { db, users: { admin: ADMIN }, uploads: [] });
});
const clock = (t) => t.mock.timers.enable({ apis: ["Date"], now: Date.parse(`${TODAY}T12:00:00+09:00`) });

test("서버에서 모으기: 카드마다 투고일이 달라도 어느 기간에서든 연결된 카드의 날짜로 한 번만 셈. 인스타 게시물 번호는 담지 않음", async (t) => {
  clock(t);
  for (const [key, posts, brands] of [["last_month", 1, ["Abib", "Amuse"]], ["this_month", 1, null], ["all", 2, ["Abib", "Amuse"]]]) {
    const [raw] = await loadRaw(db, periodRange(key, TODAY), CC), v = buildCreator(raw, key, TODAY);
    assert.equal(v.now.posts, posts, key); assert.doesNotMatch(JSON.stringify(raw), /CANARY|ig_media_id/, key);
    const p = v.posts.find((x) => x.pr); assert.deepEqual(p ? [names(p), p.day, p.reach] : null, brands && [brands, "2026-11-30", 5000], key);
  }
  const [raw] = await loadRaw(db, periodRange("all", TODAY), CC), by = Object.fromEntries(monthly([raw], [], TODAY).rows[0].months.map((m) => [m.month, m.posts]));
  assert.deepEqual([by["2026-11"], by["2026-12"]], [1, 1]);
});

test("PR 카드가 1장인 게시물은 지금과 같은 줄만 읽음. 다른 CC의 카드와 링크가 같아도(함께 올린 게시물) 묶지 않음", async (t) => {
  clock(t); const B = uid(2); T.creators.push({ ...T.creators[0], id: B, code: "CC002", name: "cc-b" });
  T.contents = [row(30, "own", "ONE", "2026-12-20", { ig_media_id: "CANARYmedia30" }), row(31, "pr", "ONE", "2026-10-05", { brand_id: "b1" }), row(32, "pr", "ONE", "2026-12-20", { creator_id: B, brand_id: "b2" })];
  for (const [key, ...expected] of [["7d", [1, 0, 30], [1, 1, 32]], ["all", [1, 1, 31], [1, 1, 32]]]) { // [투고 수, PR, 화면에 나오는 줄]
    const list = (await loadRaw(db, periodRange(key, TODAY))).map((r) => buildCreator(r, key, TODAY));
    assert.deepEqual(list.map((v) => [v.now.posts, v.pr.posts, +v.posts[0].id.slice(-2)]), expected, key);
  }
});

test("엑셀 「게시물」: 한 줄로 나오고 의뢰사 칸에는 모두 적음. 의뢰사를 빼면 이름이 없음", async (t) => {
  clock(t);
  const get = async (includeClients) => {
    const res = await exportApi.POST(new NextRequest("https://x.example.com/api/insights/export", { method: "POST", headers: { authorization: "Bearer admin" }, body: JSON.stringify({ creatorIds: [CC], from: "2026-11-01", to: "2026-12-24", includeClients }) })); assert.equal(res.status, 200);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await res.arrayBuffer()); return Object.fromEntries(wb.worksheets.map((w) => [w.name, w.getSheetValues().slice(1).map((r) => r.slice(1))]));
  };
  const f = await get(true), [h, ...rows] = f["게시물"], [s, me] = f["요약"], at = (r, k) => r[h.indexOf(k)] ?? null;
  assert.deepEqual(rows.map((r) => [at(r, "투고일"), at(r, "종류"), at(r, "도달"), at(r, "의뢰사")?.split(", ").sort() ?? null]), [["2026-11-30", "PR", 5000, ["Abib", "Amuse", "주식회사비밀"]], ["2026-12-10", "일반", 800, null]]);
  assert.equal(me[s.indexOf("투고 수")], 2);
  assert.doesNotMatch(JSON.stringify(await get(false)), /abib|amuse|비밀/i);
});

test("바뀌지 않는 것: PR 투고 건수·이행률·평가는 카드 수 그대로. contents도 그대로", async (t) => {
  clock(t); const before = JSON.stringify(T.contents);
  const res = await scorecard.GET(new NextRequest("https://x.example.com/api/scorecard?to=2026-12", { headers: { authorization: "Bearer admin" } })); assert.equal(res.status, 200);
  const j = await res.json(); assert.deepEqual(j.rows[0].quota.posts.map((p) => p.kind).sort(), ["deal", "own", "pr", "pr"]);
  await loadRaw(db, periodRange("all", TODAY), CC); assert.equal(JSON.stringify(T.contents), before); assert.deepEqual(db.calls.filter((c) => c.op !== "select"), []);
  const files = fs.readdirSync(new URL("../src/", import.meta.url), { recursive: true }).map((f) => String(f).replaceAll("\\", "/")).filter((f) => /\.tsx?$/.test(f));
  assert.deepEqual(files.filter((f) => /dedupePosts/.test(fs.readFileSync(new URL("../src/" + f, import.meta.url), "utf8"))).sort(), ["lib/insights/calc.ts", "lib/insights/closingRow.ts", "lib/insights/exportSheets.ts"]); // 합치는 계산은 인사이트에서만
});
