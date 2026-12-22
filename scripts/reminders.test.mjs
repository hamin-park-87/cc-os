// 마감 리마인드 규칙 테스트 (예시 데이터). 실행: node --test scripts/reminders.test.mjs
// 실제 DB·Slack·메일은 건드리지 않음.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPlan, readAll, dayDiff, jstDate, captionMatches, renderCalendar, renderDeals, renderCleanup, renderCreatorChannel, ccItems,
} from "../src/lib/reminders.ts";

const TODAY = "2026-12-22";
const creators = [
  { id: "c1", name: "koharu", email: "k@example.com", contract_state: "active", dormant: false },
  { id: "c2", name: "nanako", email: "n@example.com", contract_state: "ended", dormant: false },
  { id: "c3", name: "rua", email: "r@example.com", contract_state: "active", dormant: true },
  { id: "c4", name: "momoco", email: null, contract_state: "active", dormant: false },
  { id: "ah", name: "ah!channel", email: null, contract_state: "active", dormant: false },
];
const brands = [{ id: "b1", name: "Ameli", aliases: [] }, { id: "b2", name: "23yearsold", aliases: ["23 years old"] }];
const asg = (creator_id, brand_id, year_month = "2026-12") => ({ creator_id, brand_id, year_month, quota: 1 });
const card = (id, creator_id, brand_id, upload, extra = {}) => ({ id, product: `${brands.find((b) => b.id === brand_id)?.name} 콘텐츠`, creator_id, brand_id, year_month: upload.slice(0, 7), sched: { upload }, sample_status: null, ...extra });
const base = (over = {}) => ({ today: TODAY, creators, brands, contents: [], deals: [], assignments: [], ownPosts: [], ...over });

test("일본 날짜끼리 뺀다 (오후 수동 실행해도 어긋나지 않음)", () => {
  assert.equal(jstDate(new Date("2026-12-22T14:59:00Z")), "2026-12-22"); // 23:59 JST
  assert.equal(jstDate(new Date("2026-12-22T15:00:00Z")), "2026-12-23"); // 00:00 JST
  assert.equal(dayDiff("2026-12-24", "2026-12-22"), 2);
  assert.equal(dayDiff("2026-12-08", "2026-12-22"), -14);
});

test("기간: 6일 뒤까지 + 14일 지연까지. 15일 이상 지연은 정리 필요에만", () => {
  const p = buildPlan(base({
    contents: [card("x1", "c1", "b1", "2026-12-28"), card("x2", "c1", "b1", "2026-12-31"), card("x3", "c1", "b1", "2026-12-08"), card("x4", "c1", "b1", "2026-12-07")],
    assignments: [asg("c1", "b1")],
  }));
  assert.deepEqual(p.cards.map((c) => c.contentId).sort(), ["x1", "x3"]);
  assert.deepEqual(p.cleanup.map((c) => c.du), [-15]);
  assert.ok(!renderCreatorChannel(p, new Map([["c1", "koharu"]])).includes("12-07"));
  // 기준일을 12/28로 바꾸면 12/31도 나온다
  const p2 = buildPlan(base({ today: "2026-12-28", contents: [card("x2", "c1", "b1", "2026-12-31")], assignments: [asg("c1", "b1")] }));
  assert.equal(p2.cards.length, 1);
});

test("계약 종료·휴면 CC 카드는 📅·#05_cc·메일 어디에도 없음 (정리 필요에만)", () => {
  const p = buildPlan(base({
    contents: [card("e1", "c2", "b1", "2026-12-20"), card("d1", "c3", "b1", "2026-12-24")],
    deals: [{ title: "外部PR", client: "X社", creator_id: "c2", due_date: "2026-12-23", step: 1, manager: "mai", type: "creator" }],
    assignments: [asg("c2", "b1"), asg("c3", "b1")],
  }));
  assert.equal(p.cards.length, 0);
  assert.equal(p.deals.length, 0);
  assert.equal(renderCalendar(p), null);
  assert.equal(renderDeals(p), null);
  assert.equal(renderCreatorChannel(p, new Map()), null);
  assert.equal(ccItems(p).size, 0); // 메일 대상 없음
  assert.deepEqual(p.cleanup.map((c) => c.reason).sort(), ["계약 종료 CC", "계약 종료 CC", "휴면 CC"]);
});

test("배정 없는 카드는 정리 필요에만", () => {
  const p = buildPlan(base({ contents: [card("m1", "c1", "b2", "2026-10-10")], assignments: [asg("c1", "b1", "2026-10")] }));
  assert.equal(p.cards.length, 0);
  assert.equal(p.cleanup.length, 1);
  assert.match(p.cleanup[0].reason, /2026-10 배정 없음/);
});

test("이미 올렸지만 연결 안 된 카드 → 「투고 연결 필요」에만 (링크 포함)", () => {
  const p = buildPlan(base({
    contents: [card("u1", "c4", "b2", "2026-12-19"), card("u2", "c1", "b1", "2026-12-18")],
    assignments: [asg("c4", "b2"), asg("c1", "b1")],
    ownPosts: [
      { creator_id: "c4", caption: "新作です #PR #23yearsold", permalink: "https://instagram.com/p/AAA", published_at: "2026-12-19T03:00:00Z" },
      { creator_id: "c1", caption: "Ameli 可愛い #present", permalink: "https://instagram.com/p/BBB", published_at: "2026-12-18T03:00:00Z" }, // #pr 아님
    ],
  }));
  assert.deepEqual(p.cards.map((c) => c.contentId), ["u2"]);
  assert.equal(p.cleanup.length, 1);
  assert.match(p.cleanup[0].reason, /투고 연결 필요/);
  assert.deepEqual(p.cleanup[0].links, ["https://instagram.com/p/AAA"]);
  assert.ok(renderCleanup(p).body.includes("https://instagram.com/p/AAA"));
  assert.ok(!renderCreatorChannel(p, new Map([["c1", "koharu"], ["c4", "momoco"]])).includes("momoco"));
});

test("캡션 판정: 브랜드명 + #pr (대소문자 무관), ±7일 밖은 제외", () => {
  assert.equal(captionMatches("AMELI #Pr", brands[0]), true);
  assert.equal(captionMatches("Ameli #promo", brands[0]), false);
  assert.equal(captionMatches("#pr only", brands[0]), false);
  const p = buildPlan(base({
    contents: [card("u3", "c1", "b1", "2026-12-10")], assignments: [asg("c1", "b1")],
    ownPosts: [{ creator_id: "c1", caption: "Ameli #pr", permalink: "x", published_at: "2026-12-18T01:00:00Z" }], // 8일 뒤
  }));
  assert.deepEqual(p.cards.map((c) => c.contentId), ["u3"]);
});

test("PR 안건은 📣에만, 콘텐츠는 📅에만. ah!channel 안건은 #05_cc 제외", () => {
  const p = buildPlan(base({
    contents: [card("k1", "c1", "b1", "2026-12-24")], assignments: [asg("c1", "b1")],
    deals: [
      { title: "外部PR", client: "X社", creator_id: "c1", due_date: "2026-12-23", step: 1, manager: "mai", type: "creator" },
      { title: "Meltmoa", client: "Y社", creator_id: null, due_date: "2026-12-22", step: 0, manager: null, type: "ahchannel" },
      { title: "RAY BEAMS", client: "Z", creator_id: "ah", due_date: "2026-11-01", step: 4, manager: "yuta", type: "ahchannel" },
      { title: "完了", client: "W", creator_id: "c1", due_date: "2026-12-22", step: 5, manager: "mai", type: "creator" },
    ],
  }));
  const cal = renderCalendar(p), pr = renderDeals(p), cc = renderCreatorChannel(p, new Map([["c1", "koharu"]]));
  assert.ok(cal.body.includes("Ameli") && !cal.body.includes("外部PR"));
  assert.ok(pr.body.includes("外部PR") && pr.body.includes("Meltmoa") && !pr.body.includes("Ameli") && !pr.body.includes("完了"));
  assert.ok(cc.includes("外部PR") && !cc.includes("Meltmoa") && !cc.includes("RAY BEAMS"));
  assert.ok(renderCleanup(p).body.includes("RAY BEAMS")); // 옛날 납기 ah!channel → 정리 필요
});

test("보낼 내용이 없는 날 → 글을 만들지 않음", () => {
  const p = buildPlan(base());
  assert.equal(renderCalendar(p), null);
  assert.equal(renderDeals(p), null);
  assert.equal(renderCleanup(p), null);
  assert.equal(renderCreatorChannel(p, new Map()), null);
});

// 가짜 조회: 한 번에 최대 1,000건만 돌려주는 Supabase 흉내
const fakeTable = (rows, failAt = -1) => () => ({
  order: () => ({ range: async (a, b) => (a === failAt ? { data: null, error: { message: "timeout" } } : { data: rows.slice(a, Math.min(b + 1, a + 1000)), error: null }) }),
});

test("contents 가 1,000건을 넘어도 빠지는 건이 없다", async () => {
  const rows = Array.from({ length: 2698 }, (_, i) => card(`id${String(i).padStart(5, "0")}`, "c1", "b1", "2026-12-24"));
  rows[1173] = card("late-one", "c1", "b2", "2026-10-10"); // 1,174번째 (배정 없음)
  const all = await readAll("contents", fakeTable(rows));
  assert.equal(all.length, 2698);
  const p = buildPlan(base({ contents: all, assignments: [asg("c1", "b1")] }));
  assert.ok(p.cleanup.some((c) => c.title.startsWith("23yearsold") && /배정 없음/.test(c.reason)));
  assert.equal(p.cards.length, 2697);
});

test("조회 오류가 나면 빈 결과가 아니라 오류로 끝난다", async () => {
  await assert.rejects(readAll("contents", fakeTable(Array.from({ length: 1500 }, (_, i) => ({ id: i })), 1000)), /contents 조회 실패/);
});

test("샘플 미도착 표시", () => {
  const p = buildPlan(base({ contents: [card("s1", "c1", "b1", "2026-12-26", { sample_status: "waiting" })], assignments: [asg("c1", "b1")] }));
  assert.ok(renderCalendar(p).body.includes("📦 샘플 미도착"));
  assert.ok(renderCreatorChannel(p, new Map([["c1", "koharu"]])).includes("サンプル未着"));
});
