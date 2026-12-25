// 보관 테스트 (요청서 ⑨-3): 지표를 지우지 않음, 썸네일 보관, 월 마감. 인스타·저장소·DB는 모두 가짜
import "./_ts-hooks.mjs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import sharp from "sharp";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = {};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
const { NextRequest } = await import("next/server");
const { runThumbs, saveThumb } = await import("../src/lib/ig/thumbs.ts");
const { isIgImage, thumbExpired } = await import("../src/lib/ig/thumbUrl.ts");
const { buildClosing, closingReady, runClosings, monthEnd } = await import("../src/lib/insights/closing.ts");
const { addDays } = await import("../src/lib/ig/rules.ts");
const thumbsApi = await import("../src/app/api/content-thumbs/route.ts");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, CC = uid(1), CC2 = uid(2);
const hex = (ms) => Math.floor(ms / 1000).toString(16).padStart(8, "0");
const live = (n) => `https://scontent-nrt1.cdninstagram.com/${n}.jpg?oe=${hex(Date.now() + 864e5)}`, dead = (n) => `https://scontent-nrt1.cdninstagram.com/${n}.jpg?oe=${hex(Date.now() - 864e5)}`;
const big = await sharp({ create: { width: 1080, height: 1920, channels: 3, background: "#c33" } }).jpeg().toBuffer();
const image = (buf = big, type = "image/jpeg") => ({ ok: true, status: 200, headers: new Headers({ "content-type": type }), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });
function withStorage(db) { db.up = []; db.storage = { from: (b) => ({ upload: async (path, buf, o) => { db.up.push({ b, path, buf, ...o }); return { error: null }; } }) }; return db; }
const post = (n, o = {}) => ({ id: uid(n), creator_id: CC, kind: "own", status: "uploaded", ig_media_id: "m" + n, permalink: `https://www.instagram.com/reel/C${n}/`, thumbnail_url: live(n), published_at: "2026-07-01", ...o });
const soon = () => Date.now() + 20000;

test("썸네일: 6/1 이후 게시물만 비공개 보관함에 긴 변 640px로 저장. 게시물의 다른 칸은 그대로", async () => {
  globalThis.fetch = async () => image();
  const before = [post(1), post(2, { published_at: "2026-05-31" }), post(3, { kind: "pr", status: "planned" })], db = withStorage(fakeDb({ contents: structuredClone(before), ig_accounts: [] }));
  const r = await runThumbs(db, soon(), true);
  assert.deepEqual([r.saved, r.left, db.up.length], [1, 0, 1]); assert.equal(db.up[0].b, "insight-thumbs");
  const meta = await sharp(db.up[0].buf).metadata(); assert.deepEqual([meta.width, meta.height, meta.format], [360, 640, "jpeg"]);
  assert.deepEqual(db.tables.contents, [{ ...before[0], thumb_path: `${CC}/${uid(1)}.jpg` }, before[1], before[2]]);
  await runThumbs(db, soon(), true); assert.equal(db.up.length, 1); // 다시 저장하지 않음
});
test("썸네일: 주소가 만료됐으면 게시물 목록을 다시 받아 새 주소로 저장. 못 찾으면 7일 동안 다시 찾지 않음", async () => {
  let lists = 0;
  globalThis.fetch = async (u) => { if (!String(u).includes("graph.instagram.com")) return image(); lists++; return { ok: true, json: async () => ({ data: [{ id: "m1", permalink: "https://www.instagram.com/reel/C1/", media_type: "VIDEO", thumbnail_url: live("new"), timestamp: "2026-07-01T03:00:00+0000" }] }) }; };
  const db = withStorage(fakeDb({ contents: [post(1, { thumbnail_url: dead(1) }), post(2, { thumbnail_url: dead(2) })], ig_accounts: [{ creator_id: CC, token: "t", status: "active" }] }));
  assert.equal((await runThumbs(db, soon(), false)).saved, 0); assert.equal(lists, 0); // 호출 한도에 걸린 날
  const r = await runThumbs(db, soon(), true); assert.deepEqual([r.saved, r.left, lists], [1, 1, 1]);
  await runThumbs(db, soon(), true); assert.equal(lists, 1);
});
test("썸네일: 영상·다른 사이트 주소·내부 주소는 받지 않음", async () => {
  let n = 0; globalThis.fetch = async () => { n++; return image(big, "video/mp4"); };
  const db = withStorage(fakeDb({ contents: [post(1)] }));
  for (const u of ["http://scontent.cdninstagram.com/a.jpg", "https://evil.com/a.jpg", "https://cdninstagram.com.evil.com/a", "https://169.254.169.254/x", "file:///etc/passwd", ""]) assert.equal(isIgImage(u), false, u);
  assert.match(await saveThumb(db, post(1), "https://evil.com/a.jpg"), /허용되지 않은/); assert.equal(n, 0);
  assert.match(await saveThumb(db, post(1), live(1)), /이미지가 아니/); assert.equal(db.up.length, 0);
  assert.equal(thumbExpired(dead(1)), true); assert.equal(thumbExpired(live(1)), false);
});
test("썸네일: SQL 실행 전이면 아무것도 하지 않음", async () => {
  assert.deepEqual(await runThumbs(withStorage(fakeDb({ contents: [post(1)] }, { missing: { contents: ["thumb_path", "thumb_checked_at"] } })), soon(), true), { ready: false });
});
test("썸네일 주소: 로그인 안 하면 401, CC·브랜드는 본인에게 보이는 게시물만, 정지된 계정은 403", async () => {
  const users = { admin: uid(90), viewer: uid(91), cc: uid(94), off: uid(95) };
  const contents = [post(1, { thumb_path: "a/1.jpg" }), post(2, { creator_id: CC2, thumb_path: "b/2.jpg" }), post(3)];
  const db = fakeDb({ contents, insight_viewers: [{ user_id: users.viewer }], creators: [{ id: CC, status: "active" }, { id: CC2, status: "on_hold" }],
    profiles: [["admin", "admin", "active"], ["viewer", "ahchannel", "active"], ["cc", "creator", "active"], ["off", "creator", "disabled"]].map(([k, role, status]) => ({ id: users[k], role, status })) });
  Object.assign(globalThis.__fakeSupabase, { db, uploads: [], users: Object.fromEntries(Object.entries(users).map(([k, v]) => ["tok-" + k, v])), rls: () => fakeDb({ contents: contents.filter((c) => c.creator_id === CC) }) });
  const get = async (who, ids = [1, 2, 3]) => { const r = await thumbsApi.GET(new NextRequest(`https://x.example.com/api/content-thumbs?ids=${ids.map((n) => (typeof n === "number" ? uid(n) : n)).join(",")}`, { headers: who ? { authorization: "Bearer tok-" + who } : {} })); return { status: r.status, ids: Object.keys((await r.json()).urls ?? {}) }; };
  assert.equal((await get(null)).status, 401); assert.equal((await get("nobody")).status, 401); assert.equal((await get("off")).status, 403);
  assert.deepEqual((await get("admin")).ids, [uid(1), uid(2)]); assert.deepEqual((await get("viewer")).ids, [uid(1)]); assert.deepEqual((await get("cc")).ids, [uid(1)]);
  assert.equal((await get("admin", ["x"])).status, 400);
});

// ── 월 마감 ──
const raw = (o = {}) => ({ id: CC, code: "CC001", name: "a", handle: null, dormant: false, contractState: "active", contractEndedOn: null, connected: true, followers: [], daily: [], months: [], posts: [], audience: null, engaged: null, ...o });
const p = (day, reach, o = {}) => ({ id: "p" + day + reach, kind: "own", brand: null, title: "t" + reach, permalink: null, thumb: null, day, m: { reach, saved: reach / 10, shares: reach / 100 }, ...o });
test("월 마감: 실제 팔로워와 추정은 다른 칸. 추정이 있어도 증감은 실제 기록끼리만", () => {
  const daily = [], followers = [];
  for (let d = "2026-07-20", i = 0; d <= "2026-10-31"; d = addDays(d, 1), i++) { daily.push({ date: d, follows: 5, unfollows: 1, reach: 3 }); if (d >= "2026-08-24") followers.push({ date: d, followers: 1000 + i * 4 }); }
  const r = raw({ daily, followers }), aug = buildClosing(r, "2026-08", [], true), sep = buildClosing(r, "2026-09", [], true);
  assert.deepEqual([aug.followers_start, aug.followers_start_est, aug.followers_change], [null, 1000 + 11 * 4, null]); assert.equal(aug.followers_end_est, null); assert.equal(aug.followers_end_date, "2026-08-31");
  assert.deepEqual([sep.followers_start_est, sep.followers_end_est, sep.followers_change], [null, null, 120]);
});
test("월 마감: 투고·저장률·상위 3개·월간 성과·여성 비율(그 달에 잰 값만)", () => {
  const r = raw({ posts: [p("2026-11-01", 100), p("2026-11-30", 400), p("2026-11-10", 300, { kind: "pr" }), p("2026-11-11", 200), p("2026-12-01", 999)], months: [{ month: "2026-11", reach: 7, views: 8, accounts_engaged: 9 }] });
  const c = buildClosing(r, "2026-11", [{ date: "2026-10-16", female: 50 }, { date: "2026-12-01", female: 80 }], false);
  assert.deepEqual([c.posts, c.save_rate, c.share_rate, c.reach, c.views, c.accounts_engaged, c.female_pct, c.female_date], [4, 10, 1, 7, 8, 9, 80, "2026-12-01"]);
  assert.deepEqual(c.top_posts.map((x) => x.reach), [400, 300, 200]);
  assert.equal(buildClosing(r, "2026-10", [{ date: "2026-12-01", female: 80 }], true), null);
});
test("월 마감: 계약 종료일 뒤의 게시물·팔로워는 넣지 않음", () => {
  const c = buildClosing(raw({ contractState: "ended", contractEndedOn: "2026-11-15", posts: [p("2026-11-15", 1), p("2026-11-16", 2)], followers: [{ date: "2026-11-15", followers: 10 }, { date: "2026-11-30", followers: 99 }] }), "2026-11", [], true);
  assert.deepEqual([c.posts, c.followers_end], [1, 10]);
});
// 시점 규칙은 요청서 ⑩-A-2에서 바뀜 (월간 값만 있으면 바로 → 모든 값이 확정된 뒤). 자세한 표는 insights-closing.test.mjs
test("월 마감 시점: 지난달은 값이 모두 확정된 뒤, 소급은 과거분을 다 받은 뒤. 끊긴 CC는 기다렸다가 있는 값으로", () => {
  const c = (o) => ({ linked: true, connected: true, archived: false, complete: false, ...o });
  assert.equal(monthEnd("2026-12"), "2026-12-31");
  assert.equal(closingReady("2026-12", "2027-01-03", c({ complete: true })), true); assert.equal(closingReady("2026-12", "2027-01-03", c()), false); assert.equal(closingReady("2026-12", "2027-01-20", c({ connected: false })), true);
  assert.equal(closingReady("2026-07", "2027-01-05", c({ complete: true })), false); assert.equal(closingReady("2026-07", "2027-01-05", c({ archived: true })), true); assert.equal(closingReady("2026-07", "2027-01-31", c({ connected: false })), true);
});
test("월 마감: 다시 실행해도 처음 저장한 값 그대로 (지표가 바뀌어도)", async () => {
  const contents = [{ id: uid(5), creator_id: CC, kind: "own", status: "uploaded", product: "글", published_at: "2026-11-05" }];
  const db = fakeDb({ creators: [{ id: CC, name: "a", status: "active", contract_state: "active" }], ig_accounts: [{ creator_id: CC, status: "active", archive_done: true, archive_empty: Array.from({ length: 30 }, (_, i) => addDays("2026-11-01", i)) }], brands: [], contents, content_metric_snapshots: [{ id: "1", content_id: uid(5), captured_at: "2026-12-01T00:00:00Z", reach: 100, saved: 10 }],
    creator_account_snapshots: [], creator_daily_metrics: [], audience_snapshots: [], ig_story_metrics: [], creator_month_closings: [] });
  const r = await runClosings(db, "2026-12-24"); assert.equal(r.saved, 1); // 6~10월은 저장할 내용이 없음
  const first = structuredClone(db.tables.creator_month_closings); assert.deepEqual([first[0].month, first[0].posts, first[0].save_rate, first[0].retro], ["2026-11", 1, 10, true]);
  db.tables.content_metric_snapshots[0].saved = 99; db.tables.contents.push({ ...contents[0], id: uid(6) });
  await runClosings(db, "2026-12-25"); assert.deepEqual(db.tables.creator_month_closings, first);
  assert.deepEqual(await runClosings(fakeDb({}, { missingTables: ["creator_month_closings"] }), "2026-12-24"), { ready: false });
});

test("지표 보존: 지표가 든 표를 지우는 코드가 하나도 없고, CC 삭제는 확인을 거침", () => {
  const files = fs.readdirSync(new URL("../src/", import.meta.url), { recursive: true }).map((f) => String(f).replaceAll("\\", "/")).filter((f) => /\.tsx?$/.test(f));
  const KEEP = /from\(\s*["'`](content_metric_snapshots|creator_account_snapshots|creator_follower_snapshots|creator_daily_metrics|audience_snapshots|ig_story_metrics|creator_month_closings)["'`]\s*\)\s*\.delete\(/;
  const src = Object.fromEntries(files.map((f) => [f, fs.readFileSync(new URL("../src/" + f, import.meta.url), "utf8")]));
  for (const [f, s] of Object.entries(src)) assert.doesNotMatch(s, KEEP, f);
  assert.deepEqual(Object.keys(src).filter((f) => /from\(["'`](creators|ig_accounts)["'`]\)\s*\.delete\(/.test(src[f])), ["lib/data/writes.ts"]);
  assert.match(src["lib/data/writes.ts"], /deleteCreator[\s\S]{0,120}creatorHasRecords\(id\)\) throw/);
});
