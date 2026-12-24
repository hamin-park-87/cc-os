// 인사이트 수집·계산 규칙 테스트 (요청서 ⑦-1). 예시 데이터만 사용. 실행: node --test scripts/*.test.mjs
import "./_ts-hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { jstDay, elapsedDays, milestoneWindow, isOnTime, followerPoints, splitSegments, mergeLatest, scrubTokens } = await import("../src/lib/ig/rules.ts");
const { parseAudience, audienceFromRow, upsertReelsToContents } = await import("../src/lib/ig/sync.ts");
const { scorecardViews } = await import("../src/lib/scorecard.ts");
const { fakeDb } = await import("./_fake-db.mjs");

test("투고일: 일본 시간 08:59 / 09:00 / 월말 심야", () => {
  assert.equal(jstDay("2026-12-09T23:59:00+0000"), "2026-12-10"); // 일본 08:59 (UTC로는 전날)
  assert.equal(jstDay("2026-12-10T00:00:00+0000"), "2026-12-10"); // 일본 09:00
  assert.equal(jstDay("2026-09-30T15:30:00+0000"), "2026-10-01"); // 일본 10/1 00:30
  assert.equal(jstDay("2026-09-30T14:59:00+0000"), "2026-09-30"); // 일본 9/30 23:59
  assert.equal(jstDay("2026-12-31T16:00:00+0000"), "2027-01-01");
  assert.equal(jstDay(""), null);
});

test("D+7은 7~10일, D+30은 30~33일에 잰 것만. 나머지는 늦게 잰 값", () => {
  const at = (n) => milestoneWindow(n);
  assert.deepEqual([6, 7, 10, 11, 29, 30, 33, 34].map(at), [null, "d7", "d7", "late", "late", "d30", "d30", "late"]);
  const posted = "2026-12-01";
  assert.equal(elapsedDays(posted, "2026-12-23T12:00:00Z"), 22);
  assert.equal(isOnTime("d7", posted, "2026-12-23T12:00:00Z"), false);
  assert.equal(isOnTime("d7", posted, "2026-12-08T12:00:00Z"), true);
  assert.equal(isOnTime("d30", posted, "2026-12-31T12:00:00+00:00"), true);
  assert.equal(isOnTime("d7", null, "2026-12-08T12:00:00Z"), false);
});

test("팔로워 추이: 값이 빈 행(월간 성과)은 빼고, 기록 없는 기간은 끊음", () => {
  const rows = [{ date: "2026-10-23", followers: 100 }, { date: "2026-10-24", followers: 101 }, { date: "2026-11-01", followers: null }, { date: "2026-12-01", followers: null },
    { date: "2026-12-15", followers: 120 }, { date: "2026-12-16", followers: 0 }, { date: "2026-12-17", followers: 122 }];
  const pts = followerPoints(rows);
  assert.deepEqual(pts.map((p) => p.followers), [100, 101, 120, 122]);
  assert.deepEqual(splitSegments(pts).map((s) => s.map((p) => p.date)), [["2026-10-23", "2026-10-24"], ["2026-12-15", "2026-12-17"]]);
});

const demo = (list, keys = ["age", "gender"]) => [{ total_value: { breakdowns: [{ dimension_keys: keys, results: list.map(([a, g, v]) => ({ dimension_values: [a, g], value: v })) }] } }];
test("여성 비율 = 여성 ÷ (여성+남성), 미확인은 따로", () => {
  const p = parseAudience(demo([["18-24", "F", 250], ["25-34", "F", 100], ["25-34", "M", 50], ["18-24", "U", 600]]));
  assert.equal(p.female, 88); // 350/400
  assert.equal(p.unknown, 60);
  assert.equal(p.ages.reduce((s, a) => s + a[1], 0), 100);
  assert.equal(parseAudience(demo([["18-24", "U", 100]])).female, null); // 확인된 사람이 없으면 0%가 아니라 없음
  assert.equal(parseAudience(demo([])), null);
});
test("구성: 원본이 있으면 원본으로 다시 계산 (데이터 정리 SQL 전에도 맞는 값)", () => {
  const raw = demo([["18-24", "F", 88], ["18-24", "M", 12], ["18-24", "U", 150]]);
  assert.deepEqual([audienceFromRow({ female_pct: 35, raw }).female, audienceFromRow({ female_pct: 35, raw }).unknown], [88, 60]);
  assert.equal(audienceFromRow({ female_pct: 70, gender_unknown_pct: 10, raw: null }).female, 70);
  assert.equal(audienceFromRow(null).female, null);
});

test("지표 합치기: 항목마다 값이 있는 가장 최근 값, 없으면 0이 아니라 빈 값", () => {
  const m = mergeLatest([{ content_id: "a", captured_at: "2026-12-02", views: 20, reach: null }, { content_id: "a", captured_at: "2026-12-01", views: 10, reach: 7 }]).get("a");
  assert.equal(m.views, 20); assert.equal(m.reach, 7); assert.equal(m.saved ?? null, null);
});

test("오류 문구에서 토큰 제거", () => {
  assert.equal(scrubTokens("bad IGAAabcdefghijklmnopqrstuvwxyz0123 x"), "bad *** x");
  assert.equal(scrubTokens("url?access_token=abc123&x=1"), "url?access_token=***&x=1");
});

test("평가: 기간을 벗어난 D+7은 D+7로 치지 않음 → 최신값", () => {
  const snaps = [
    { content_id: "a", captured_at: "2026-12-08T12:00:00Z", views: 100, milestone: "d7" }, { content_id: "a", captured_at: "2026-12-20T00:00:00Z", views: 300, milestone: "periodic" },
    { content_id: "b", captured_at: "2026-12-20T12:00:00Z", views: 100, milestone: "d7" }, { content_id: "b", captured_at: "2026-12-22T00:00:00Z", views: 400, milestone: null }];
  const v = scorecardViews(snaps, new Map([["a", "2026-12-01"], ["b", "2026-12-01"]]));
  assert.deepEqual(v.a, { views: 100, d7: true, elapsed: 7 });
  assert.deepEqual(v.b, { views: 400, d7: false, elapsed: 21 });
});

// ── 게시물 저장 ──
const reel = (o) => ({ igMediaId: "m1", permalink: "https://www.instagram.com/reel/AAA/", caption: "새 글", thumbnailUrl: "t", publishedAt: "2026-10-01", timestamp: "2026-09-30T15:30:00+0000", ...o });
test("기존 투고일(published_at)은 덮어쓰지 않고 posted_at만 채움", async () => {
  const db = fakeDb({ contents: [
    { id: "own1", creator_id: "c", ig_media_id: "m1", permalink: reel().permalink, kind: "own", status: "uploaded", published_at: "2026-09-30", posted_at: null },
    { id: "pr1", creator_id: "c", ig_media_id: "m2", permalink: "https://www.instagram.com/reel/BBB/", kind: "pr", status: "uploaded", published_at: "2026-09-30", posted_at: null },
    { id: "pr2", creator_id: "c", ig_media_id: null, permalink: "https://www.instagram.com/p/CCC/", kind: "pr", status: "planned", published_at: null, posted_at: null, product: "브랜드" }] });
  const map = await upsertReelsToContents(db, "c", [reel(), reel({ igMediaId: "m2", permalink: "https://www.instagram.com/reel/BBB/" }), reel({ igMediaId: "m3", permalink: "https://www.instagram.com/reel/CCC/" }), reel({ igMediaId: "m4", permalink: "https://www.instagram.com/reel/DDD/" })]);
  const by = Object.fromEntries(db.tables.contents.map((r) => [r.ig_media_id, r]));
  assert.equal(by.m1.published_at, "2026-09-30"); assert.equal(by.m1.posted_at, "2026-09-30T15:30:00.000Z");
  assert.equal(by.m2.published_at, "2026-09-30"); assert.equal(by.m2.posted_at, "2026-09-30T15:30:00.000Z");
  assert.equal(by.m3.id, "pr2"); assert.equal(by.m3.published_at, "2026-10-01"); assert.equal(by.m3.product, "브랜드");
  assert.equal(by.m4.kind, "own"); assert.equal(by.m4.published_at, "2026-10-01");
  assert.equal(map.size, 4);
});
test("일반 투고가 먼저 가져간 게시물: PR 카드 연결을 억지로 시도하지 않고 기록", async () => {
  const db = fakeDb({ contents: [
    { id: "own1", creator_id: "c", ig_media_id: "m1", permalink: reel().permalink, kind: "own", status: "uploaded", published_at: "2026-10-01" },
    { id: "pr1", creator_id: "c", ig_media_id: null, permalink: reel().permalink, kind: "pr", status: "uploaded", published_at: "2026-10-01" }] });
  const errors = [];
  const map = await upsertReelsToContents(db, "c", [reel()], errors);
  assert.equal(map.get("m1"), "own1");
  assert.equal(db.tables.contents.length, 2);
  assert.match(errors.join(), /pr1/);
});
test("DB 오류는 삼키지 않고 기록 / posted_at 칸이 없어도(SQL 전) 저장됨", async () => {
  const errors = [];
  const db = fakeDb({ contents: [] }, { missing: { contents: ["posted_at"] } });
  const map = await upsertReelsToContents(db, "c", [reel()], errors);
  assert.equal(map.size, 1); assert.deepEqual(errors, []);
  const bad = fakeDb({ contents: [] }, { fail: { "contents.upsert": "boom" } });
  await upsertReelsToContents(bad, "c", [reel()], errors);
  assert.match(errors.join(), /boom/);
});

const { milestoneDue } = await import("../src/lib/ig/collect.ts");
test("수집할 D+7/D+30/늦음 판정: 이미 있는 것은 다시 재지 않음", () => {
  const at = "2026-12-23T12:00:00Z", r = (d) => ({ id: "x", published_at: d });
  assert.equal(milestoneDue(r("2026-12-16"), [], at, true), "d7");
  assert.equal(milestoneDue(r("2026-12-17"), [], at, true), null);  // 6일째
  assert.equal(milestoneDue(r("2026-12-10"), [], at, true), "late"); // 13일째
  assert.equal(milestoneDue(r("2026-12-10"), [], at, false), null);  // SQL 전에는 늦은 값을 저장하지 않음
  assert.equal(milestoneDue(r("2026-12-01"), [{ content_id: "x", milestone: "d7", captured_at: "2026-12-20T12:00:00Z" }], at, true), null);
  assert.equal(milestoneDue(r("2026-12-01"), [{ content_id: "x", milestone: null, is_late: true, captured_at: "2026-12-20T12:00:00Z" }], at, true), null);
  assert.equal(milestoneDue(r("2026-11-23"), [{ content_id: "x", milestone: null, is_late: true, captured_at: "2026-12-05T12:00:00Z" }], at, true), "d30");
  assert.equal(milestoneDue({ id: "x", published_at: "2026-12-15", posted_at: "2026-12-15T15:30:00Z" }, [], at, true), "d7"); // 일본 12/16 = 7일째
});
