// 데이터 받기 테스트 (요청서 ⑨-4). 가장 중요한 것: 금액·개인정보가 없고, 운영진만 받고, 실제와 추정이 구분됨
import "./_ts-hooks.mjs";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ExcelJS from "exceljs";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = {};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
const { NextRequest } = await import("next/server");
const { POST } = await import("../src/app/api/insights/export/route.ts");
const { maskNames } = await import("../src/lib/insights/exportSheets.ts");
const { addDays } = await import("../src/lib/ig/rules.ts");
const { TX } = await import("../src/lib/i18n.ts");
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, CC = uid(1), END = uid(2);
const users = { admin: uid(90), viewer: uid(91), ah: uid(92), brand: uid(93), cc: uid(94), off: uid(95) };
const SECRET = { fee: 9870001, rates: { reels: 9870002 }, base_fee: 9870003, amount: 9870004, monthly_amount: 9870005, bank_account: "CANARY-bank", phone: "CANARY-phone", email: "canary@example.com", address: "CANARY-addr", name_kanji: "CANARY-kanji", name_en: "CANARY-en", token: "CANARY-token", contact_person: "CANARY-person", contract_date: "2026-08-01" };
const yesterday = addDays(new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10), -1);
let T, db;
function reset(opts) {
  const s = (o) => ({ ...SECRET, ...o }), daily = [], snaps = [];
  for (let d = "2026-06-01", i = 0; d <= yesterday; d = addDays(d, 1), i++) { daily.push(s({ creator_id: CC, date: d, follows: 6, unfollows: 2, reach: 9 })); if (d >= "2026-08-24") snaps.push(s({ creator_id: CC, date: d, followers: 1000 + i * 4 })); }
  T = {
    profiles: [["admin", "admin", "active"], ["viewer", "ahchannel", "active"], ["ah", "ahchannel", "active"], ["brand", "brand", "active"], ["cc", "creator", "active"], ["off", "admin", "disabled"]].map(([k, role, status]) => s({ id: users[k], role, status })),
    insight_viewers: [{ user_id: users.viewer }], insight_exports: [],
    creators: [s({ id: CC, code: "CC001", name: "cc-a", status: "active", contract_state: "active" }), s({ id: END, code: "CC002", name: "cc-end", status: "active", contract_state: "ended", contract_ended_on: "2026-11-30" })],
    brands: [s({ id: "b1", name: "Abib", aliases: ["아비브"] })], clients: [s({ id: "k1", name: "주식회사비밀" })], ig_accounts: [s({ creator_id: CC, status: "active" })],
    creator_account_snapshots: [...snaps, s({ creator_id: END, date: "2026-11-30", followers: 70 }), s({ creator_id: END, date: "2026-12-10", followers: 99 })], creator_daily_metrics: daily, audience_snapshots: [], ig_story_metrics: [],
    contents: [s({ id: uid(20), creator_id: CC, brand_id: "b1", kind: "pr", status: "uploaded", product: "Abib 마스크", published_at: "2026-07-01" }), s({ id: uid(21), creator_id: CC, kind: "deal", status: "uploaded", client: "주식회사비밀", product: "비밀 신제품", published_at: "2026-07-02" }), s({ id: uid(22), creator_id: CC, kind: "own", status: "uploaded", product: "오늘은 ABIB 써봄", published_at: "2026-07-03", client: null })],
    content_metric_snapshots: [s({ id: "1", content_id: uid(20), captured_at: "2026-12-20T06:00:00Z", reach: 200, saved: 20, shares: 2 })],
    creator_month_closings: [s({ creator_id: CC, month: "2026-07", followers_start: null, followers_start_est: 1116, followers_end: null, followers_end_est: 1240, posts: 3, save_rate: "10.00", share_rate: "1", top_posts: [{ title: "Abib 마스크", pr: true, reach: 200, day: "2026-07-01", permalink: null, views: 1 }], retro: true, needs_check: false })],
  };
  db = fakeDb(T, opts); Object.assign(globalThis.__fakeSupabase, { db, uploads: [], users: Object.fromEntries(Object.entries(users).map(([k, v]) => ["tok-" + k, v])) });
}
beforeEach(() => reset());
const post = (who, o = {}) => POST(new NextRequest("https://x.example.com/api/insights/export", { method: "POST", headers: who ? { authorization: "Bearer tok-" + who } : {}, body: JSON.stringify({ creatorIds: [CC, END], from: "2026-06-01", to: yesterday, ...o }) }));
async function read(res) { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await res.arrayBuffer()); return Object.fromEntries(wb.worksheets.map((w) => [w.name, w.getSheetValues().slice(1).map((r) => r.slice(1))])); }

test("권한: 인사이트 열람자·ah!channel·브랜드·CC·정지된 운영진은 403, 로그인 안 하면 401. 기록도 남지 않음", async () => {
  for (const who of ["viewer", "ah", "brand", "cc", "off"]) { const r = await post(who); assert.equal(r.status, 403, who); assert.deepEqual(Object.keys(await r.json()), ["error"]); }
  assert.equal((await post(null)).status, 401); assert.equal(T.insight_exports.length, 0);
});
test("파일: 시트 5개, 실제/추정 구분, 계약 종료 표시, 종료일 뒤 기록은 없음", async () => {
  const r = await post("admin"); assert.equal(r.status, 200); const f = await read(r);
  assert.deepEqual(Object.keys(f), ["요약", "팔로워 추이", "월별", "게시물", "기준"]);
  const mine = f["팔로워 추이"].filter((x) => x[1] === "CC001 cc-a");
  assert.ok(mine.filter((x) => x[0] < "2026-08-24").every((x) => x[3] === "추정")); assert.ok(mine.filter((x) => x[0] >= "2026-08-24").every((x) => x[3] === "실제")); assert.equal(mine[0][2], 1000);
  assert.deepEqual(f["팔로워 추이"].filter((x) => x[1] === "CC002 cc-end (종료)"), [["2026-11-30", "CC002 cc-end (종료)", 70, "실제"]]);
  const s = f["요약"].find((x) => x[0] === "CC001 cc-a"); assert.equal(s[5], "2026-08-24"); // 증감은 실제 기록끼리
  const h = f["월별"][0], m = f["월별"][1]; assert.equal(m[h.indexOf("시작 팔로워 (실제)")] ?? null, null); assert.equal(m[h.indexOf("시작 팔로워 (추정)")], 1116); assert.equal(m[h.indexOf("소급")], "소급");
  const p = f["게시물"]; assert.equal(p[1][p[0].indexOf("지표를 잰 날")], "2026-12-20"); assert.equal(p[2][p[0].indexOf("도달")] ?? null, null); // 없는 값은 0이 아니라 빈칸
});
test("월별: 조회수·도달이 며칠치인지와 팔로우·언팔로우를 넣고 기준 시트에 설명. SQL 실행 전이면 그 칸만 비고 파일은 그대로 받음", async () => {
  const names = ["도달", "도달 집계 일수", "조회수", "조회수 집계 일수", "반응한 계정 수", "팔로우", "언팔로우"], row = async () => { const f = await read(await post("admin")), [h, m] = f["월별"]; return { v: names.map((k) => m[h.indexOf(k)] ?? null), notes: JSON.stringify(f["기준"]) }; };
  Object.assign(T.creator_month_closings[0], { views: 3100, views_days: 31, reach: 500, reach_days: 30, accounts_engaged: 40, follows: 186, unfollows: 62 });
  const a = await row(); assert.deepEqual(a.v, [500, 30, 3100, 31, 40, 186, 62]); for (const s of ["31일인 달", "하루라도 값이 없으면", "#PR"]) assert.ok(a.notes.includes(s), s);
  reset({ missing: { creator_month_closings: ["views_days", "reach_days", "follows", "unfollows"] } }); Object.assign(T.creator_month_closings[0], { views: 3100, reach: 500 });
  assert.deepEqual((await row()).v, [500, null, 3100, null, null, null, null]);
});
test("금액·개인정보: 파일 전체에 하나도 없음 (의뢰사 이름을 넣어도)", async () => {
  for (const includeClients of [false, true]) { const text = JSON.stringify(await read(await post("admin", { includeClients }))); assert.doesNotMatch(text, /canary|98700\d\d/i); assert.doesNotMatch(text, /보수|계약 금액|계좌|연락처|본명/); }
  const reads = db.calls.filter((c) => c.op === "select" && !["profiles", "audience_snapshots"].includes(c.t));
  for (const c of reads) assert.doesNotMatch(c.cols, /\*|fee|amount|rates|cost|bank|phone|email|address|kanji|invoice|token|contact/, `${c.t}: ${c.cols}`);
});
test("의뢰사 이름: 기본은 제목까지 가리고, 골랐을 때만 들어감", async () => {
  const off = JSON.stringify(await read(await post("admin"))); assert.doesNotMatch(off, /abib|아비브|비밀/i);
  const on = await read(await post("admin", { includeClients: true })), i = on["게시물"][0].indexOf("의뢰사");
  assert.deepEqual(on["게시물"].slice(1).map((x) => x[i] ?? null), ["Abib", "주식회사비밀", null]); assert.equal(on["게시물"][1][2], "Abib 마스크");
  assert.equal(maskNames("ＡＢＩＢとabib+", ["Abib", "", "a"]), "○○と○○+");
});
test("기록: 누가 언제 누구의 데이터를 받았는지 남김. 남기지 못하면 파일을 주지 않음", async () => {
  await post("admin", { creatorIds: [CC], to: "2026-07-31" });
  assert.deepEqual(T.insight_exports.map(({ id, ...x }) => x), [{ user_id: users.admin, creator_ids: [CC], creator_names: ["cc-a"], date_from: "2026-06-01", date_to: "2026-07-31", include_clients: false }]);
  reset({ fail: { "insight_exports.insert": 'relation "insight_exports" does not exist' } }); const r = await post("admin"); assert.equal(r.status, 503); assert.match((await r.json()).error, /DB 준비 필요/);
});
test("잘못된 요청은 400: CC 없음, 6/1 이전, 오늘 이후, 거꾸로 된 기간", async () => {
  for (const o of [{ creatorIds: [] }, { creatorIds: ["x"] }, { creatorIds: [uid(77)] }, { from: "2026-05-31" }, { to: addDays(yesterday, 1) }, { from: "2026-07-02", to: "2026-07-01" }]) assert.equal((await post("admin", o)).status, 400, JSON.stringify(o));
});
test("일본어로 받으면 시트 이름·제목·설명에 한국어가 남지 않음", async () => {
  const f = await read(await post("admin", { lang: "ja" })); assert.deepEqual(Object.keys(f)[0], "サマリー");
  const head = [...Object.keys(f), ...Object.values(f).flatMap((r) => r[0]), ...f[TX["기준"]].flat()];
  assert.deepEqual(head.filter((x) => /[가-힣]/.test(x)), []);
});
test("기준 시트: 추정 정확도는 평균 오차와 첫 기록까지 오차. 하루만 크게 어긋난 CC는 추정이 들어 있고, 과거로 갈수록 벌어진 CC는 숨긴 이유를 적음 (요청서 ⑩-A-8)", async () => {
  const get = async (o) => { const f = await read(await post("admin", o)), k = (s) => (o?.lang ? TX[s] : s); return { all: f[k("기준")].flat(), cc: f[k("기준")].filter((r) => r[0] === "CC001 cc-a").map((r) => r[1]), est: f[k("팔로워 추이")].filter((r) => r[3] === k("추정")).length }; };
  const cut = (ok) => { for (const x of T.creator_account_snapshots) if (x.creator_id === CC && ok(x.date)) x.followers *= 0.9; };
  cut((d) => d === "2026-10-15"); const a = await get(); // 하루만 11% 어긋남
  assert.ok(a.cc.some((s) => /^추정 정확도: 평균 오차 0\.\d+% \/ 첫 기록까지 오차 0% \(2026-08-24~/.test(s)), JSON.stringify(a.cc)); assert.ok(a.est > 0); assert.ok(!a.cc.some((s) => s.includes("숨김")));
  assert.ok(a.all.some((s) => /평균 오차나 첫 기록까지 오차가 2%를 넘는 CC는 추정하지 않아요/.test(s)));
  cut((d) => d < "2026-09-01"); const b = await get(); // 평균은 2% 안이지만 첫 기록에서 11%
  assert.equal(b.est, 0); assert.ok(b.cc.includes("평균 오차나 첫 기록까지 오차 2% 초과 → 추정 숨김"), JSON.stringify(b.cc));
  assert.deepEqual((await get({ lang: "ja" })).all.filter((s) => /[가-힣]/.test(s)), []);
});
test("화면: 버튼은 운영진에게만 보이고 동의 안내가 있음", () => {
  const read = (f) => fs.readFileSync(new URL(`../src/components/${f}`, import.meta.url), "utf8");
  assert.match(read("Insights.tsx"), /\{!viewer && <ExportButton/); assert.match(read("InsightExport.tsx"), /CC 본인의 외부 사용 동의를 받은 데이터만 회사 밖으로 보내 주세요/);
});
