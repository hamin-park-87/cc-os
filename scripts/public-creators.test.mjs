// 공개 크리에이터 페이지(/creators) 테스트 (요청서 ⑪-A). 실제 API 코드를 가짜 DB로 실행 — 실제 DB에는 연결하지 않음.
// 가짜 DB도 실제 DB처럼 범위를 정하지 않고 읽으면 1,000줄까지만 돌려줌. 실행: node --test scripts/public-creators.test.mjs
import "./_ts-hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "./_fake-db.mjs";
globalThis.__fakeSupabase = { users: {}, uploads: [] };
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
const { NextRequest } = await import("next/server");
const [creators, portfolio] = await Promise.all(["creators", "portfolio"].map((p) => import(`../src/app/api/public/${p}/route.ts`)));

const KEYS = ["views", "reach", "likes", "comments", "saved", "shares"];
const cc = (id, o = {}) => ({ id, code: null, name: id, handle: "@" + id, followers: 100, status: "active", contract_state: "active", ...o });
const post = (id, o = {}) => ({ id, creator_id: "a", kind: "own", status: "uploaded", product: id, published_at: "2026-12-01T00:00:00+00:00", brand_id: null, ...o });
const snap = (content_id, o = {}) => ({ id: `${content_id}-${o.captured_at ?? 0}`, content_id, captured_at: "2026-12-10T00:00:00+00:00", ...Object.fromEntries(KEYS.map((k) => [k, null])), ...o });
/** 항목마다 값이 있는 가장 최근 값 */
const latestOf = (rows) => { const s = [...rows].sort((a, b) => (a.captured_at < b.captured_at ? 1 : -1)); return Object.fromEntries(KEYS.map((k) => [k, s.find((r) => r[k] != null)?.[k] ?? null])); };
/** 운영 DB에 있는 함수 ccos_latest_metrics 흉내 (값이 없는 항목은 null, 한 번에 1,000줄까지) */
const rpc = (T) => ({ ccos_latest_metrics: ({ p_ids }) => p_ids.map((id) => [id, T.content_metric_snapshots.filter((s) => s.content_id === id)]).filter(([, r]) => r.length).map(([id, r]) => ({ content_id: id, captured_at: "2026-12-20T00:00:00+00:00", ...latestOf(r) })).slice(0, 1000) });
const open = (T, opts = {}) => { globalThis.__fakeSupabase.db = fakeDb({ brands: [], contents: [], content_metric_snapshots: [], ...T }, opts); };
const list = async () => { const r = await creators.GET(); return { status: r.status, cache: r.headers.get("cache-control"), body: await r.json() }; };
const works = async (name) => (await (await portfolio.GET(new NextRequest("https://os.example.com/api/public/portfolio?name=" + encodeURIComponent(name)))).json()).items;
/** 실제 DB처럼 넣은 순서와 상관없이 뒤섞음 */
const mix = (rows) => rows.map((r, i) => [(i * 7919) % 10007, r]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

test("투고 수·참여율: 게시물 2,000건, 지표 8,000줄이 넘어도 끝까지 셈 (DB 함수로 읽을 때와 지표 표를 직접 읽을 때 모두)", async () => {
  const contents = [], snaps = [];
  for (const [creator_id, n] of [["a", 1400], ["b", 700], ["c", 60]]) for (let i = 0; i < n; i++) {
    const id = `${creator_id}${i}`;
    contents.push(post(id, { creator_id, kind: i % 10 === 0 ? "deal" : i % 3 ? "own" : "pr", status: i % 17 === 0 ? "canceled" : i % 23 === 0 ? "planned" : "uploaded" }));
    for (let d = 1; d <= 4; d++) snaps.push(snap(id, { captured_at: `2026-12-${10 + d}T00:00:00+00:00`, views: d === 4 && i % 5 === 0 ? null : 1000 * d + i, likes: 10 * d + (i % 40), comments: d === 4 ? null : d, saved: i % 7 ? d * 2 : null, shares: d }));
  }
  const T = { creators: ["a", "b", "c"].map((id) => cc(id)), contents: mix(contents), content_metric_snapshots: mix(snaps) };
  const want = T.creators.map(({ id }) => {
    const mine = contents.filter((c) => c.creator_id === id && c.status === "uploaded" && c.kind !== "deal"), m = mine.map((c) => latestOf(snaps.filter((s) => s.content_id === c.id)));
    return [id, mine.length, m.reduce((s, x) => s + x.views, 0), +(m.reduce((s, x) => s + (x.likes + x.comments + (x.saved ?? 0) + x.shares) / x.views * 100, 0) / m.length).toFixed(1)];
  });
  assert.ok(want[0][1] > 1000);
  for (const opts of [{ rpc: rpc(T) }, {}]) {
    open(T, opts); const r = await list();
    assert.deepEqual(r.body.creators.map((c) => [c.name, c.uploads, c.totalViews, c.avgEng]), want);
    assert.deepEqual([r.status, r.cache], [200, "public, s-maxage=300, stale-while-revalidate=600"]);
  }
});

test("참여율: 값이 없는 항목은 0으로 더함. 조회수가 없거나 0인 게시물은 투고 수에만 들어가고 평균에서는 빠짐", async () => {
  const T = {
    creators: [cc("a"), cc("b")], contents: [...["p1", "p2", "p3", "p4", "p5"].map((id) => post(id)), post("q1", { creator_id: "b" })],
    content_metric_snapshots: [snap("p1", { views: 1000, likes: 50 }), snap("p2", { views: 200, comments: 3, saved: 3, shares: 8 }), snap("p3", { likes: 9 }), snap("p4", { views: 0, likes: 9 }), snap("q1", { likes: 3 })],
  };
  for (const opts of [{ rpc: rpc(T) }, {}]) {
    open(T, opts);
    assert.deepEqual((await list()).body.creators.map((c) => [c.name, c.uploads, c.totalViews, c.avgEng]), [["a", 5, 1200, 6], ["b", 1, 0, null]]); // (5% + 7%) ÷ 2
  }
});

test("목록: 계약이 끝난 CC는 빠지고, 계약 상태가 비어 있으면 나옴. 응답에 담는 항목은 그대로", async () => {
  open({ creators: [cc("go", { code: "CC002" }), cc("end", { code: "CC001", contract_state: "ended" }), cc("blank", { code: "CC003", contract_state: null }), cc("hold", { status: "on_hold" })], contents: [post("p1", { creator_id: "end" }), post("p2", { creator_id: "go" })] });
  const { body } = await list();
  assert.deepEqual(body.creators.map((c) => [c.name, c.uploads]), [["go", 1], ["blank", 0]]);
  assert.deepEqual(Object.keys(body.creators[0]).sort(), ["avgEng", "category", "code", "followers", "handle", "intro", "name", "nameEn", "photoUrl", "sns", "tone", "totalViews", "uploads"]);
});

test("목록: 읽기에 실패하면 0건이 아니라 500. 그 답은 캐시하지 않고, 오류 원문도 내보내지 않음", async (t) => {
  t.mock.method(console, "error", () => {});
  const T = { creators: [cc("a")], contents: Array.from({ length: 1500 }, (_, i) => post("p" + i)), content_metric_snapshots: [snap("p1", { views: 10, likes: 1 })] };
  let page = 0; const second = { get "contents.select"() { return page++ ? "canary-boom" : undefined; } }; // 첫 1,000줄은 읽고 그다음에서 실패
  for (const fail of [{ "creators.select": "canary-boom" }, { "contents.select": "canary-boom" }, { "content_metric_snapshots.select": "canary-boom" }, second]) {
    open(T, { fail }); const r = await list();
    assert.deepEqual([r.status, r.cache, r.body.creators], [500, "no-store", undefined]); assert.doesNotMatch(JSON.stringify(r.body), /canary/);
  }
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.SUPABASE_SERVICE_ROLE_KEY; // 서버에 DB 키가 없을 때도 읽지 못한 것
  try { const r = await list(); assert.deepEqual([r.status, r.cache, r.body.creators], [500, "no-store", undefined]); } finally { process.env.SUPABASE_SERVICE_ROLE_KEY = key; }
});

test("포트폴리오: 투고가 300건이 넘어도 가장 최근 것부터 300건. 투고일이 빈 게시물이 최근 게시물 자리를 차지하지 않음", async () => {
  const day = (i) => new Date(Date.UTC(2026, 11, 25) - i * 864e5).toISOString().slice(0, 10), dated = Array.from({ length: 380 }, (_, i) => post("p" + i, { published_at: day(i) + "T03:00:00+00:00" }));
  open({ creators: [cc("a")], contents: mix([...dated, ...Array.from({ length: 6 }, (_, i) => post("n" + i, { published_at: null })), post("deal", { kind: "deal", published_at: "2026-12-31T00:00:00+00:00" })]) });
  assert.deepEqual((await works("a")).map((x) => x.publishedAt), Array.from({ length: 300 }, (_, i) => day(i)));
});

test("포트폴리오: 계약이 끝난 CC는 이름을 직접 넣어도 빈 목록. 계약 상태가 비어 있으면 나옴", async () => {
  open({ creators: [cc("go"), cc("end", { contract_state: "ended" }), cc("blank", { contract_state: null })], contents: ["go", "end", "blank"].map((id) => post("p-" + id, { creator_id: id })) });
  assert.deepEqual([(await works("go")).length, (await works("end")).length, (await works("blank")).length], [1, 0, 1]);
});
