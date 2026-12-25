// 인사이트 열람자·CC 피드백 테스트 (요청서 ⑧). 실제 API 코드를 가짜 DB로 실행 — 실제 DB에는 연결하지 않음.
// 가장 중요한 검사: 열람자에게 가는 응답 전체에 금액·개인정보가 하나도 없음 (칸 이름 + 값 두 가지로 확인)
import "./_ts-hooks.mjs";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = {};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
const { NextRequest } = await import("next/server");
const load = (p) => import(`../src/app/api/${p}/route.ts`);
const [insights, creators, contents, orient, feedback, image] = await Promise.all(["insights", "insight-viewer/creators", "insight-viewer/contents", "insight-viewer/orient", "feedback", "feedback/image"].map(load));

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CC = uid(1), CC2 = uid(2), CC_END = uid(3), M = "2026-12", FOLDER = "https://db.example.com/storage/v1/object/public/attachments/";
const users = { admin: uid(90), viewer: uid(91), ah: uid(92), brand: uid(93), cc: uid(94), offViewer: uid(95), offAdmin: uid(96), waitViewer: uid(97), admin2: uid(98), ghost: uid(99) };
// 보내면 안 되는 값. 숫자는 9870001~, 글자는 CANARY 로 시작
const $ = (n) => 9870000 + n;
const SECRET = { fee: $(1), tax: $(2), secondary_fee: $(3), share_company: $(4), share_creator: $(5), rates: { reels: $(6), secondary: $(7) }, fixed_cost: $(8), base_fee: $(9), monthly_amount: $(10), unit_price: $(11), fixed_amount: $(12), amount: $(13), quota: $(14),
  bank_account: "CANARY-bank", bill_bank: "CANARY-billbank", invoice_url: "CANARY-invoice-url", invoice_file: "CANARY-invoice-file", invoice_reg_no: "CANARY-T", phone: "CANARY-phone", bill_tel: "CANARY-tel", email: "canary-mail@example.com", address: "CANARY-address", address_en: "CANARY-address-en", bill_address: "CANARY-billaddr",
  name_kanji: "CANARY-kanji", name_en: "CANARY-nameen", birthday: "CANARY-birth", token: "CANARY-token", contract_doc_url: "CANARY-doc", slack_channel: "CANARY-slack", share_token: "CANARY-share", brief: "CANARY-brief", note: "CANARY-note", contract_date: "CANARY-cdate" };
const ALLOWED = new Set(`creators id code name handle followers status dormant contractState contractEndedOn
  contents product brandName kind videoStatus plannedDate publishedAt permalink thumbnailUrl caption views reach likes comments saves shares watch
  sheets title description fileUrl doc body attachments url version savedAt savedBy error
  data rows period key start end days base prevStart prevEnd connected basis now prev posts reachMedian saveRate shareRate engRate skipRate followersAt followersFrom change changePct
  date follows unfollows pr month monthPrev monthKey nonFollowerPct engaged linkTaps brand thumb day elapsed own brands audience female unknown ages countries cities regions timeframe summary k pct median best avg stories postedAt insufficient profile_visits tap_forward tap_back tap_exit swipe_forward
  est estHide stored check viewsDays reachDays prevEst
  monthly months state followersEst changeEst top noLink`.split(/\s+/));

let T, db, uploads;
function reset(opts = {}) {
  const S = (o) => ({ ...SECRET, ...o });
  T = {
    profiles: [["admin", "admin", "active"], ["admin2", "admin", "active"], ["viewer", "ahchannel", "active"], ["ah", "ahchannel", "active"], ["brand", "brand", "active"], ["cc", "creator", "active"], ["offViewer", "ahchannel", "disabled"], ["offAdmin", "admin", "disabled"], ["waitViewer", "ahchannel", "pending"]].map(([k, role, status]) => S({ id: users[k], role, status, display_name: null })),
    insight_viewers: ["viewer", "offViewer", "waitViewer"].map((k) => ({ user_id: users[k] })),
    creators: [S({ id: CC, code: "CC001", name: "cc-a", handle: "@a", followers: 1200, status: "active", dormant: false, contract_state: "active", contract_ended_on: null, contract_end: "2027-03-31", category: null }),
      S({ id: CC2, code: "CC002", name: "cc-b", handle: "@b", followers: 50, status: "active", dormant: true, contract_state: "active", contract_ended_on: null, category: "데일리" }),
      S({ id: CC_END, code: "CC003", name: "cc-end", handle: "@c", followers: 5, status: "active", dormant: false, contract_state: "ended", contract_ended_on: "2026-11-30", category: null }),
      S({ id: uid(4), name: "ah!channel", status: "active", category: "media" }), S({ id: uid(5), name: "hold", status: "on_hold", category: null })],
    brands: [S({ id: "b1", name: "abib" }), S({ id: "b2", name: "amuse" })],
    ig_accounts: [S({ creator_id: CC, status: "active" })],
    creator_account_snapshots: Array.from({ length: 40 }, (_, i) => S({ creator_id: CC, date: new Date(Date.now() - i * 864e5).toISOString().slice(0, 10), followers: 1200 - i })),
    creator_daily_metrics: [], audience_snapshots: [S({ creator_id: CC, date: "2026-12-01", female_pct: 80, ages: [["18-24", 60]], raw: null })],
    creator_month_closings: [S({ creator_id: CC, month: "2026-11", followers_start: 1000, followers_end: 1100, followers_end_date: "2026-11-30", followers_change: 100, posts: 3, views: 900, views_days: 30, reach: 500, reach_days: 30, follows: 150, unfollows: 50, save_rate: "1.20", share_rate: null, top_posts: [{ title: "마감 글", permalink: "https://www.instagram.com/reel/T/", day: "2026-11-02", pr: false, reach: 40, views: 90, ...SECRET }], needs_check: false, retro: true })],
    ig_story_metrics: [{ creator_id: CC, story_id: "s1", posted_at: "2026-12-20T00:00:00Z", insufficient: false, views: 9 }],
    contents: [S({ id: uid(20), creator_id: CC, brand_id: "b1", kind: "pr", status: "uploaded", product: "게시물", published_at: new Date(Date.now() - 3 * 864e5).toISOString(), permalink: "https://www.instagram.com/reel/A/", caption: "캡션", client: null }),
      S({ id: uid(21), creator_id: CC, brand_id: null, kind: "own", status: "canceled", product: "합쳐진 투고" }), S({ id: uid(22), creator_id: CC2, brand_id: "b2", kind: "pr", status: "uploaded", product: "남의 게시물" })],
    content_metric_snapshots: [S({ id: "m1", content_id: uid(20), captured_at: "2026-12-23T00:00:00Z", views: 100, reach: 80, likes: 5, comments: 1, saved: 2, shares: 1 })],
    assignments: [S({ id: "as1", creator_id: CC, brand_id: "b1" })],
    orient_sheets: [S({ brand_id: "b1", year_month: M, title: "보이는 시트", description: "설명", file_url: FOLDER + "orient/1.xlsx", created_at: "1" }), S({ brand_id: "b2", year_month: M, title: "다른 브랜드 시트", created_at: "2" }), S({ brand_id: "b1", year_month: "2026-11", title: "지난달 시트", created_at: "3" })],
    creator_feedback: [S({ id: "f1", creator_id: CC, year_month: M, body: "기존 글", attachments: [{ url: "https://old.example.com/x.png", name: "x.png", ...SECRET }], updated_at: "2026-12-10T00:00:00+00:00", updated_by: users.admin })],
    deals: [S({ id: "d1", creator_id: CC })], party_contracts: [S({ id: "p1" })], contracts: [S({ id: "c1" })],
  };
  db = fakeDb(T, { unique: { creator_feedback: ["creator_id", "year_month"] }, ...opts }); uploads = [];
  Object.assign(globalThis.__fakeSupabase, { db, users: Object.fromEntries(Object.entries(users).map(([k, v]) => ["tok-" + k, v])), uploads });
}
beforeEach(() => reset());

const req = (who, url, body) => new NextRequest("https://os.example.com" + url, { method: body === undefined ? "GET" : "POST", headers: who ? { authorization: "Bearer tok-" + who } : {}, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const form = (bytes = PNG, name = "a.png", type = "image/png") => { const f = new FormData(); f.append("file", new File([bytes], name, { type })); return f; };
const sv = (o = {}) => ({ creatorId: CC, month: M, body: "새 글", attachments: [], version: "2026-12-10T00:00:00+00:00", ...o });
const fbUrl = (id = CC, m = M) => `/api/feedback?creatorId=${id}&month=${m}`;
const CALLS = {
  "인사이트 CC별": (w) => insights.GET(req(w, `/api/insights?view=creator&creatorId=${CC}&period=7d`)), "인사이트 전체 비교": (w) => insights.GET(req(w, "/api/insights?view=compare&period=30d")),
  "인사이트 전체 기간": (w) => insights.GET(req(w, `/api/insights?view=creator&creatorId=${CC}&period=all`)), "인사이트 전체 기간 비교": (w) => insights.GET(req(w, "/api/insights?view=compare&period=all")),
  "인사이트 월별 이력": (w) => insights.GET(req(w, "/api/insights?view=monthly")),
  "CC 목록": (w) => creators.GET(req(w, "/api/insight-viewer/creators")), "게시물": (w) => contents.GET(req(w, `/api/insight-viewer/contents?creatorId=${CC}`)),
  "오리엔시트": (w) => orient.GET(req(w, `/api/insight-viewer/orient?creatorId=${CC}&month=${M}`)), "피드백 읽기": (w) => feedback.GET(req(w, fbUrl())),
  "이미지 업로드": (w) => image.POST(req(w, "/api/feedback/image", form())), "피드백 저장": (w) => feedback.POST(req(w, "/api/feedback", sv())), "피드백 충돌": (w) => feedback.POST(req(w, "/api/feedback", sv({ version: null }))),
};
const all = async (who) => { const out = {}; for (const [k, f] of Object.entries(CALLS)) { const r = await f(who); out[k] = { status: r.status, json: await r.json() }; } return out; };
const keysOf = (v, out = new Set()) => { if (Array.isArray(v)) v.forEach((x) => keysOf(x, out)); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); } return out; };
/** 허용 목록에 없는 칸이나 보내면 안 되는 값이 있으면 실패 */
function assertClean(name, json) {
  const text = JSON.stringify(json);
  assert.doesNotMatch(text, /canary|98700\d\d/i, `${name}: 보내면 안 되는 값이 들어 있음`);
  assert.deepEqual([...keysOf(json)].filter((k) => !ALLOWED.has(k)), [], `${name}: 허용 목록에 없는 칸`);
}

test("금액·개인정보: 열람자가 받는 모든 API 응답에 하나도 없음", async () => {
  const r = await all("viewer");
  for (const [k, { status, json }] of Object.entries(r)) { assert.equal(status, k === "피드백 충돌" ? 409 : 200, k); assertClean(k, json); }
  // 빈 응답이라서 통과한 것이 아님을 확인
  assert.equal(r["CC 목록"].json.creators.length, 3); assert.equal(r["게시물"].json.contents[0].reach, 80); assert.equal(r["인사이트 CC별"].json.data.posts.length, 1); assert.ok(r["인사이트 전체 비교"].json.rows.length); assert.equal(r["피드백 읽기"].json.doc.body, "기존 글");
});
test("추정 정확도 표와 계약 시작일은 운영진에게만", async () => {
  const get = async (w, q) => { const r = await insights.GET(req(w, "/api/insights?" + q)); return { status: r.status, json: await r.json() }; };
  assert.equal((await get("viewer", "view=accuracy")).status, 403); assert.equal((await get("ah", "view=accuracy")).status, 403);
  const a = await get("admin", "view=accuracy"); assert.equal(a.status, 200); assert.deepEqual(a.json.accuracy.map((x) => x.id).sort(), [CC, CC2, CC_END, uid(4)]); // 활성 상태인 계정 전부 (화면에서 CC만 골라 보여 줌)
  const one = "view=creator&period=all&creatorId=" + CC;
  assert.ok((await get("admin", one)).json.data.contractStart); assert.equal("contractStart" in (await get("viewer", one)).json.data, false);
});
test("월별 이력: 운영진과 열람자에게 같은 표. 계약 시작일은 아무에게도 보내지 않고 읽지도 않음. 권한이 없으면 403", async () => {
  const get = async (w) => { const r = await insights.GET(req(w, "/api/insights?view=monthly")); return { status: r.status, json: await r.json() }; };
  for (const who of ["cc", "brand", "ah", "offViewer", "offAdmin"]) assert.equal((await get(who)).status, 403, who);
  db.calls.length = 0; const v = await get("viewer"), reads = db.calls.map((c) => c.cols).join(" "), a = await get("admin");
  assert.equal(v.status, 200); assert.deepEqual(v.json, a.json); assertClean("월별 이력", v.json); assert.doesNotMatch(JSON.stringify(v.json), /contractStart|contract_date|CANARY/); assert.doesNotMatch(reads, /contract_date/);
  const { months, rows } = v.json.monthly, row = rows.find((r) => r.id === CC), nov = row.months.find((m) => m.month === "2026-11");
  assert.equal(months[0], "2026-06"); assert.deepEqual([nov.state, nov.change, nov.changePct, nov.views, nov.saveRate, nov.top], ["closed", 100, 10, 900, 1.2, [{ title: "마감 글", permalink: "https://www.instagram.com/reel/T/", day: "2026-11-02", pr: false, reach: 40, views: 90 }]]);
  assert.equal(rows.find((r) => r.id === CC_END).months.at(-1).state, "ended"); assert.deepEqual([row.noLink, rows.find((r) => r.id === CC2).noLink], [undefined, true]);
  reset({ missingTables: ["creator_month_closings"] }); const b = await get("viewer"); assert.equal(b.status, 200); assert.equal(b.json.monthly.rows[0].months.find((m) => m.month === "2026-11").state, "open"); // SQL 실행 전에도 열림
  reset({ fail: { "creator_month_closings.select": "canary timeout" } }); const f = await get("viewer"); assert.equal(f.status, 500); assert.deepEqual(Object.keys(f.json), ["error"]); assertClean("월별 이력 오류", f.json); // 잠깐 못 읽은 것이면 마감된 달을 「마감 전」으로 보여 주지 않고 오류로 알림
});
test("금액·개인정보: 검사 자체가 동작함 (일부러 넣으면 걸림)", () => {
  assert.throws(() => assertClean("x", { creators: [{ id: "1", fee: 0 }] }), /허용 목록/);
  assert.throws(() => assertClean("x", { creators: [{ name: SECRET.phone }] }), /보내면 안 되는 값/);
});
test("금액·개인정보: DB에서도 안건·계약·정산 표를 읽지 않고, 금액·연락처 칸을 요청하지 않음", async () => {
  await all("viewer");
  const reads = db.calls.filter((c) => c.op === "select");
  assert.deepEqual([...new Set(reads.map((c) => c.t))].filter((t) => /deal|contract|billing|alloc|payment|secondary|client/.test(t)), []);
  for (const c of reads.filter((c) => c.t !== "audience_snapshots" && c.t !== "profiles")) assert.doesNotMatch(c.cols, /\*|fee|amount|rates|cost|bank|phone|email|address|kanji|invoice|token/, `${c.t}: ${c.cols}`);
});
test("권한: 열람 권한이 없는 ah!channel·브랜드·CC는 모든 API 403, 아무것도 저장되지 않음", async () => {
  const before = JSON.stringify(T.creator_feedback);
  for (const who of ["ah", "brand", "cc", "offViewer", "offAdmin", "waitViewer", "ghost"]) for (const [k, r] of Object.entries(await all(who))) { assert.equal(r.status, 403, `${who} ${k}`); assert.deepEqual(Object.keys(r.json), ["error"]); }
  for (const who of [null, "unknown"]) for (const [k, r] of Object.entries(await all(who))) assert.equal(r.status, 401, `로그인 안 함 ${k}`);
  assert.equal(JSON.stringify(T.creator_feedback), before); assert.equal(uploads.length, 0);
});
test("권한: SQL 실행 전(표·칸 없음)에도 운영진은 그대로, 열람자는 403", async () => {
  reset({ missingTables: ["insight_viewers"], missing: { creator_feedback: ["updated_by"] } });
  for (const [k, r] of Object.entries(await all("viewer"))) assert.equal(r.status, 403, k);
  for (const [k, r] of Object.entries(await all("admin"))) assert.equal(r.status, k === "피드백 충돌" ? 409 : 200, k);
  assert.equal(T.creator_feedback[0].body, "새 글");
});

// 기존 API: 새 확인 함수가 다른 곳으로 번지지 않았는지 + 열람자가 실제로 호출하면 거절되는지
const API = new URL("../src/app/api/", import.meta.url);
const routes = fs.readdirSync(API, { recursive: true }).map((f) => String(f).replaceAll("\\", "/")).filter((f) => f.endsWith("/route.ts"));
test("권한: 새 확인 함수는 인사이트·피드백 API에서만 씀. requireActiveAdmin은 그대로", () => {
  const uses = routes.filter((f) => /requireInsightViewer|insightViewer\/route/.test(fs.readFileSync(new URL(f, API), "utf8"))).sort();
  assert.deepEqual(uses, ["content-thumbs/route.ts", "feedback/image/route.ts", "feedback/route.ts", "insight-viewer/contents/route.ts", "insight-viewer/creators/route.ts", "insight-viewer/orient/route.ts", "insights/route.ts"]);
  const src = fs.readFileSync(new URL("../src/lib/auth/requireAdminApi.ts", import.meta.url), "utf8");
  assert.match(src, /caller\?\.role !== "admin"/); assert.doesNotMatch(src, /insight/i);
});
test("권한: 열람자가 기존 관리자 API를 호출하면 거절되고 DB가 바뀌지 않음", async () => {
  const TARGETS = ["account/brands", "account/delete", "account/list", "account/password", "account/status", "account/username", "contents/bulk-ship", "contracts/create", "contracts/event", "contracts/list", "contracts/summary", "contracts/update", "deals/export", "ig/insight-shot", "ig/status", "invite", "pr-inbox/admin", "scorecard", "scorecard/gate", "scorecard/review", "reminders/todo"];
  let n = 0;
  for (const p of TARGETS) {
    const m = await load(p);
    for (const method of ["GET", "POST", "PATCH"]) if (m[method]) {
      const body = method === "GET" ? undefined : JSON.stringify({ id: users.ah, ids: [users.ah], email: "x", role: "admin", password: "12345678", newPassword: "12345678", newId: "x", contentId: uid(20), creatorId: CC, status: "active", month: M, action: "enter", brandIds: [], rows: [{ contentId: uid(20), courier: "x" }] });
      const r = await m[method](new NextRequest(`https://os.example.com/api/${p}?creatorId=${CC}&month=${M}`, { method, body, headers: { authorization: "Bearer tok-viewer", "content-type": "application/json" } }));
      assert.ok([401, 403].includes(r.status), `${method} ${p} → ${r.status}`); assert.doesNotMatch(await r.text(), /canary|98700\d\d/i, p); n++;
    }
  }
  assert.ok(n >= TARGETS.length); assert.deepEqual(db.calls.filter((c) => c.op !== "select"), []);
});

test("CC 목록: 미디어·보류 계정 제외, 진행 중인 계약의 만료일은 보내지 않음", async () => {
  const { creators: cs } = await (await CALLS["CC 목록"]("viewer")).json();
  assert.deepEqual(cs.map((c) => [c.name, c.dormant, c.contractState, c.contractEndedOn]), [["cc-a", false, "active", null], ["cc-b", true, "active", null], ["cc-end", false, "ended", "2026-11-30"]]);
});
test("게시물·오리엔시트: 그 CC 것만. 다른 브랜드·다른 달·합쳐진 투고는 없음", async () => {
  assert.deepEqual((await (await CALLS["게시물"]("viewer")).json()).contents.map((c) => [c.product, c.brandName]), [["게시물", "abib"]]);
  assert.deepEqual((await (await CALLS["오리엔시트"]("viewer")).json()).sheets.map((s) => s.title), ["보이는 시트"]);
});

const post = async (who, o) => { const r = await feedback.POST(req(who, "/api/feedback", sv(o))); return { status: r.status, ...(await r.json()) }; };
const open = async (who, id = CC) => (await (await feedback.GET(req(who, fbUrl(id)))).json()).doc;
test("피드백: 두 명이 같은 칸을 열고 차례로 저장하면 두 번째는 막히고, 먼저 저장된 내용을 돌려줌", async () => {
  const a = await open("admin"), b = await open("viewer"); assert.equal(a.version, b.version);
  const first = await post("viewer", { body: "열람자 글", version: b.version }); assert.equal(first.status, 200);
  assert.equal(T.creator_feedback[0].updated_by, users.viewer);
  const second = await post("admin", { body: "운영진 글", version: a.version });
  assert.equal(second.status, 409); assert.match(second.error, /먼저 저장/); assert.equal(second.doc.body, "열람자 글"); assert.equal(second.doc.savedBy, "canary-mail"); // 운영진에게는 아이디
  assert.equal(T.creator_feedback[0].body, "열람자 글");
  assert.equal((await post("admin", { body: "운영진 글", version: second.doc.version })).status, 200); // 확인한 뒤에는 저장됨
  assert.equal(T.creator_feedback[0].body, "운영진 글"); assert.equal(T.creator_feedback.length, 1);
  assert.equal((await open("viewer")).savedBy, "운영진"); // 열람자에게는 아이디도 보내지 않음
  T.profiles[0].display_name = "표시이름"; assert.equal((await open("viewer")).savedBy, "표시이름");
});
test("피드백: 처음 쓰는 칸도 두 번째가 막힘. 같은 사람이 이어서 저장하는 것은 됨", async () => {
  const x = await open("viewer", CC2); assert.equal(x.version, null);
  const one = await post("viewer", { creatorId: CC2, version: null }); assert.equal(one.status, 200);
  assert.equal((await post("admin", { creatorId: CC2, version: null })).status, 409);
  assert.equal((await post("viewer", { creatorId: CC2, body: "이어서", version: one.doc.version })).status, 200);
  assert.equal(T.creator_feedback.length, 2);
});
test("피드백: 저장 직전에 다른 사람이 바꾼 경우도 덮어쓰지 않음", async () => {
  reset({ beforeUpdate: (t) => { if (t === "creator_feedback") Object.assign(T.creator_feedback[0], { body: "끼어든 글", updated_at: "2026-12-24T01:00:00+00:00" }); } });
  const r = await post("viewer", {}); assert.equal(r.status, 409); assert.equal(T.creator_feedback[0].body, "끼어든 글");
});
test("피드백: 기존 첨부는 그대로 저장되고, 인보이스 등 다른 주소는 끼워 넣을 수 없음", async () => {
  const old = { url: "https://old.example.com/x.png", name: "x.png" }, up = { url: FOLDER + "feedback/1_a.png", name: "a.png" };
  for (const url of ["javascript:alert(1)", FOLDER + "invoice/1.pdf", FOLDER + "feedback/../invoice/1.pdf", "https://evil.example.com/a.png"]) assert.equal((await post("viewer", { attachments: [{ url, name: "x" }] })).status, 400, url);
  assert.equal(T.creator_feedback[0].body, "기존 글");
  assert.equal((await post("viewer", { attachments: [old, up] })).status, 200); assert.deepEqual(T.creator_feedback[0].attachments, [old, up]);
  for (const o of [{ creatorId: "x" }, { month: "2026-13" }, { body: 1 }, { body: "가".repeat(20001) }, { attachments: "x" }, { version: undefined }]) assert.equal((await post("viewer", o)).status, 400);
});
test("이미지: 실제 내용으로 형식 확인(이름만 png인 파일·SVG 거절), 4MB 초과 거절, 피드백 폴더에 새 이름으로 저장", async () => {
  const st = async (...a) => (await image.POST(req("viewer", "/api/feedback/image", form(...a)))).status;
  assert.equal(await st(new TextEncoder().encode("<script>1</script>")), 415); assert.equal(await st(new TextEncoder().encode("<svg/>"), "a.svg", "image/svg+xml"), 415); assert.equal(await st(new Uint8Array(0)), 400);
  const big = new Uint8Array(4 * 1024 * 1024 + 1); big.set(PNG); assert.equal(await st(big), 413); assert.equal(uploads.length, 0);
  assert.equal(await st(PNG, "../../invoice/x.html", "text/html"), 200);
  assert.match(uploads[0].path, /^feedback\/\d+_[0-9a-f-]+\.png$/); assert.equal(uploads[0].contentType, "image/png"); assert.ok(!uploads[0].upsert);
});
test("코드·SQL·테스트에 실제 회사 메일 주소가 없음", () => {
  for (const f of ["supabase/insight_viewers.sql", "scripts/insight-viewer.test.mjs", "scripts/insight-viewer-sql.test.mjs", "src/lib/auth/requireInsightViewer.ts"]) assert.doesNotMatch(fs.readFileSync(path.join(import.meta.dirname, "..", f), "utf8"), new RegExp("@81" + "degree|@ah" + "channel", "i"), f);
});
