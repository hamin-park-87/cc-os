// #PR 게시물 판정 테스트 (요청서 ⑩-A-5). DB는 가짜 — 실제 DB에는 연결하지 않음.
// 가장 중요한 것: 인사이트에서만 PR로 계산하고, 평가·이행률·PR 건수·정산은 그대로. 캡션 원문은 화면으로 나가지 않음
import "./_ts-hooks.mjs";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ExcelJS from "exceljs";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = {};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
const { NextRequest } = await import("next/server");
const R = await import("../src/lib/ig/rules.ts");
const { buildCreator, periodRange } = await import("../src/lib/insights/calc.ts");
const { buildClosing } = await import("../src/lib/insights/closing.ts");
const { loadRaw } = await import("../src/lib/insights/load.ts");
const [insightsApi, exportApi, scorecard] = await Promise.all(["insights", "insights/export", "scorecard"].map((p) => import(`../src/app/api/${p}/route.ts`)));

test("판정: #PR·#ad·#광고. 대소문자·전각·띄어쓰기를 같게 봄", () => {
  for (const s of ["#PR", "#pr", "#Pr", "＃ＰＲ", "＃ｐｒ", "# PR", "#　PR", "＃ ＡＤ", "#ad", "#AD", "＃ａｄ", "#광고", "＃광고", "# 광고", "글\n\n#PR", "좋아요#PR #뷰티", "#コスメ#PR", "#PR投稿", "#pr.", "#ad!", "#gifted #PR", "#prada #ad"]) assert.equal(R.isPrCaption(s), true, s);
});
test("판정: 영문자가 이어지는 태그, #gifted만 있는 글, 태그가 아닌 글자는 PR이 아님", () => {
  for (const s of ["#pronut", "#prada", "#addiction", "#adidas", "#gifted", "#PRADA", "＃ｐｒａｄａ", "# prada", "#Adidas", "#ads", "#prémium", "PR", "ad", "광고", "PR #뷰티", "#\nPR", "", null, undefined]) assert.equal(R.isPrCaption(s), false, String(s));
});

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, CC = uid(1), ADMIN = uid(90), VIEWER = uid(91);
const TODAY = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10), day = R.addDays(TODAY, -3);
const CANARY = "캡션둘째줄CANARY", post = (n, kind, tag, o = {}) => ({ id: uid(n), creator_id: CC, brand_id: null, kind, status: "uploaded", product: `글 ${n}`, caption: `글 ${n}\n${CANARY} ${tag}`, permalink: `https://www.instagram.com/reel/P${n}/`, published_at: day, year_month: day.slice(0, 7), client: null, ...o });
let T, db;
function reset(tag = "#PR") {
  T = {
    profiles: [{ id: ADMIN, role: "admin", status: "active" }, { id: VIEWER, role: "ahchannel", status: "active" }], insight_viewers: [{ user_id: VIEWER }], insight_exports: [], clients: [],
    creators: [{ id: CC, code: "CC001", name: "cc-a", status: "active", contract_state: "active", contract_date: "2026-06-01", category: null, monthly_quota: 4 }], brands: [{ id: "b1", name: "Abib", aliases: [], monthly_amount: 1000 }], assignments: [{ brand_id: "b1", creator_id: CC, year_month: day.slice(0, 7), quota: 2 }],
    ig_accounts: [{ creator_id: CC, status: "active" }], creator_account_snapshots: [], creator_daily_metrics: [], audience_snapshots: [], ig_story_metrics: [], creator_month_closings: [], deals: [], creator_follower_snapshots: [], creator_quota_periods: [], creator_reviews: [], creator_gate_events: [], party_contracts: [],
    contents: [post(20, "pr", "#PR", { brand_id: "b1" }), post(21, "own", tag, { product: "Abib 써봄" }), post(22, "own", "#prada"), post(23, "pr", "", { permalink: "https://www.instagram.com/p/P24/" }), post(24, "own", tag)], // 23·24는 같은 게시물
    content_metric_snapshots: [[20, 27238], [21, 22210], [22, 25075]].map(([n, reach]) => ({ id: "s" + n, content_id: uid(n), captured_at: `${R.addDays(TODAY, -1)}T00:00:00Z`, reach, views: reach * 2, saved: 10, likes: 5, comments: 1, shares: 1 })),
  };
  db = fakeDb(T); Object.assign(globalThis.__fakeSupabase, { db, users: { admin: ADMIN, viewer: VIEWER }, uploads: [] });
}
beforeEach(() => reset());
const req = (who, url, body) => new NextRequest("https://x.example.com" + url, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + who }, ...(body ? { body: JSON.stringify(body) } : {}) });
const view = async (who) => { const r = await insightsApi.GET(req(who, `/api/insights?view=creator&period=7d&creatorId=${CC}`)); assert.equal(r.status, 200); return r.json(); };

test("인사이트: 캡션에 #PR이 있는 일반 투고는 PR로 계산 (비교·자동 요약·게시일 점·순위)", async () => {
  const d = (await view("admin")).data, by = Object.fromEntries(d.posts.map((p) => [p.id, p]));
  assert.deepEqual([d.pr.posts, d.own.posts], [3, 1]); assert.deepEqual([d.pr.reachMedian, d.own.reachMedian], [24724, 25075]); // 나눠서 계산하면 순서가 바뀜
  assert.deepEqual(d.summary.find((s) => s.k === "prown"), { k: "prown", pr: 24724, own: 25075 });
  assert.deepEqual([by[uid(20)].pr, by[uid(21)].pr, by[uid(22)].pr], [true, true, false]);
  assert.deepEqual(d.days.find((x) => x.date === day).posts.map((p) => p.pr), [true, true, true, false]);
  reset("#gifted"); const g = (await view("admin")).data; assert.deepEqual([g.pr.posts, g.own.posts], [2, 2]);
});
test("표시: 운영진에게는 「카드 없음」, 열람자에게는 PR로만. PR 카드가 있는 게시물에는 붙지 않음", async () => {
  const a = (await view("admin")).data, v = (await view("viewer")).data;
  assert.deepEqual(a.posts.filter((p) => p.noCard).map((p) => p.id), [uid(21)]); assert.equal(a.days.flatMap((x) => x.posts).filter((p) => p.noCard).length, 1);
  assert.deepEqual(a.brands.map((b) => [b.brand, !!b.noCard, b.posts]).sort(), [["Abib", false, 1], ["—", false, 1], ["—", true, 1]].sort());
  assert.doesNotMatch(JSON.stringify(v), /noCard/); assert.equal(v.posts.find((p) => p.id === uid(21)).pr, true); assert.deepEqual([v.pr, v.own], [a.pr, a.own]);
  const src = fs.readFileSync(new URL("../src/components/Insights.tsx", import.meta.url), "utf8"); assert.match(src, /noCard[^\n]*T\("카드 없음"\)/);
});
test("캡션 원문은 응답에 없음 (운영진·열람자·엑셀 모두 판정 결과만)", async () => {
  for (const who of ["admin", "viewer"]) assert.doesNotMatch(JSON.stringify(await view(who)), /CANARY|"caption"/);
  const [raw] = await loadRaw(db, periodRange("7d", TODAY), CC); assert.doesNotMatch(JSON.stringify(raw), /CANARY|"caption"/);
});
test("월 마감의 상위 게시물과 엑셀: 종류는 PR, 의뢰사를 뺄 때 제목도 가림", async () => {
  const [raw] = await loadRaw(db, periodRange("all", TODAY), CC), c = buildClosing(raw, day.slice(0, 7), [], false);
  assert.deepEqual(c.top_posts.map((p) => [p.reach, p.pr]), [[27238, true], [25075, false], [22210, true]]);
  const sheet = async (includeClients) => {
    const res = await exportApi.POST(req("admin", "/api/insights/export", { creatorIds: [CC], from: day, to: day, includeClients })); assert.equal(res.status, 200);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await res.arrayBuffer()); const [h, ...rows] = wb.getWorksheet("게시물").getSheetValues().slice(1).map((r) => r.slice(1));
    assert.doesNotMatch(JSON.stringify(wb.worksheets.map((w) => w.getSheetValues())), /CANARY/);
    return rows.map((r) => [r[h.indexOf("도달")] ?? null, r[h.indexOf("종류")], r[h.indexOf("제목")]]).filter((r) => r[0]).sort((x, y) => y[0] - x[0]);
  };
  assert.deepEqual(await sheet(false), [[27238, "PR", "PR 게시물"], [25075, "일반", "글 22"], [22210, "PR", "PR 게시물"]]);
  assert.deepEqual((await sheet(true))[2], [22210, "PR", "Abib 써봄"]);
});
test("바뀌지 않는 것: 평가 점수·PR 건수·이행률은 캡션과 상관없이 같고, contents.kind도 그대로", async () => {
  const score = async () => { const r = await scorecard.GET(req("admin", `/api/scorecard?to=${day.slice(0, 7)}`)); assert.equal(r.status, 200); return r.json(); };
  reset(""); const before = await score(); reset("#PR"); const kinds = JSON.stringify(T.contents);
  assert.deepEqual(await score(), before); assert.deepEqual(before.rows[0].quota.posts.map((p) => p.kind).sort(), ["own", "own", "own", "pr", "pr"]); // PR은 카드가 있는 2건만
  await view("admin"); assert.equal(JSON.stringify(T.contents), kinds);
  const files = fs.readdirSync(new URL("../src/", import.meta.url), { recursive: true }).map((f) => String(f).replaceAll("\\", "/")).filter((f) => /\.tsx?$/.test(f));
  assert.deepEqual(files.filter((f) => /isPrCaption/.test(fs.readFileSync(new URL("../src/" + f, import.meta.url), "utf8"))).sort(), ["lib/ig/rules.ts", "lib/insights/load.ts"]); // 판정은 인사이트를 모을 때만
});
