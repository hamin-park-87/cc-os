// 로그인 후 첫 화면의 게시물 지표 읽기 테스트 (요청서 ⑪-B). 화면 코드(supabaseProvider)를 가짜 DB로 실행 — 실제 DB에는 연결하지 않음.
// DB 보기(content_latest_metrics) 자체와 권한은 first-screen-sql.test.mjs 에서 확인. 실행: node --test scripts/first-screen.test.mjs
import "./_ts-hooks.mjs";
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { fakeDb } from "./_fake-db.mjs";
let db, asked = []; // 화면 코드는 DB 연결을 한 번만 만들어 계속 쓰므로, 안쪽의 가짜 DB만 바꿔 끼움. asked: 어느 표에 요청을 보냈는지(실패한 요청 포함)
globalThis.__fakeSupabase = { users: {}, db: { from: (t) => { asked.push(t); return db.from(t); } } };
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x" });
const { supabaseProvider } = await import("../src/lib/data/supabase.ts");
mock.method(console, "warn", () => {});

const VIEW = "content_latest_metrics", SNAPS = "content_metric_snapshots", N = 2116; // 2026-12-25 기준 지표가 있는 게시물 수
const id = (i) => `c${String(i).padStart(5, "0")}`, day = (d) => `2026-12-${10 + d}T00:00:00+00:00`;
const contents = Array.from({ length: N + 1 }, (_, i) => ({ id: id(i), creator_id: "a", kind: "own", status: "uploaded", published_at: day(0) })); // 마지막 1건은 지표가 없음
// 1일째는 직접 입력(도달까지), 2일째는 일부 항목만, 3일째는 공개 데이터(도달·저장이 비어 있음)
const snaps = contents.slice(0, N).flatMap((c, i) => [
  { content_id: c.id, captured_at: day(1), views: 10 + i, reach: 5 + i, likes: 1, comments: 1, saved: 7, shares: 3, avg_watch_time: 4.5, source: "manual" },
  { content_id: c.id, captured_at: day(2), views: 20 + i, reach: null, likes: 2, comments: null, saved: null, shares: null, avg_watch_time: null, source: null },
  { content_id: c.id, captured_at: day(3), views: null, reach: null, likes: 3, comments: 2, saved: null, shares: null, avg_watch_time: null, source: "discovery" },
]).map((r, i) => ({ id: `s${String(i).padStart(6, "0")}`, ...r }));
const latest = contents.slice(0, N).map((c, i) => ({ id: c.id, content_id: c.id, captured_at: day(3), views: 20 + i, reach: 5 + i, likes: 3, comments: 2, saved: 7, shares: 3, avg_watch_time: 4.5, source: "manual" }));
const load = async (tables, opts) => { db = fakeDb({ creators: [{ id: "a", name: "cc-a" }], contents, ...tables }, opts); asked = []; const b = await supabaseProvider.bundle(); return { times: (t) => asked.filter((x) => x === t).length, list: b.contents }; };
/** 두 목록이 같은지. 목록이 길어서, 다르면 처음으로 다른 한 건만 보여 줌 */
const same = (a, b) => { assert.equal(a.length, b.length); const i = a.findIndex((x, n) => !isDeepStrictEqual(x, b[n])); if (i >= 0) assert.deepEqual(a[i], b[i]); };
const nums = (c) => [c.views, c.reach, c.likes, c.comments, c.saves, c.shares, c.watch, c.manualMetrics];

test("첫 화면: 지표는 게시물마다 한 줄인 보기에서 읽음. 2,116건이면 3번이고, 미리 확인하는 요청이나 지표 표 전체를 읽는 요청은 없음", async () => {
  const r = await load({ [VIEW]: latest, [SNAPS]: snaps });
  assert.deepEqual([r.times(VIEW), r.times(SNAPS)], [3, 0]);
  assert.deepEqual([r.list.length, nums(r.list[0]), nums(r.list[N - 1]), nums(r.list[N])], [N + 1, [20, 5, 3, 2, 7, 3, 4.5, true], [20 + N - 1, 5 + N - 1, 3, 2, 7, 3, 4.5, true], [0, 0, 0, 0, 0, 0, undefined, false]]);
});

test("첫 화면: 보기가 없으면(SQL 실행 전) 지금 방식으로 읽고, 화면에 나오는 값은 같음", async () => {
  const want = (await load({ [VIEW]: latest, [SNAPS]: snaps })).list, r = await load({ [SNAPS]: snaps }, { missingTables: [VIEW] });
  same(r.list, want); assert.equal(r.times(VIEW), 1);
  const old = await load({ [SNAPS]: snaps }, { missingTables: [VIEW], missing: { [SNAPS]: ["source"] } }); // 출처 칸도 없는 DB
  same(old.list.map((c) => c.views), want.map((c) => c.views));
});

test("첫 화면: 지표가 하나도 없는 것은 오류가 아님. 지표 표 전체를 다시 읽지 않음", async () => {
  const r = await load({ [VIEW]: [], [SNAPS]: [] });
  assert.deepEqual([r.times(VIEW), r.times(SNAPS), r.list.length, r.list[0].views], [1, 0, N + 1, 0]);
});

test("첫 화면: 보기를 읽다가 중간에 오류가 나면, 읽은 만큼만 보여 주지 않고 지금 방식으로 모두 읽음", async () => {
  let page = 0; const r = await load({ [VIEW]: latest, [SNAPS]: snaps }, { fail: { get [VIEW + ".select"]() { return page++ ? "timeout" : undefined; } } });
  assert.deepEqual([nums(r.list[0]), nums(r.list[N - 1])], [[20, 5, 3, 2, 7, 3, 4.5, true], [20 + N - 1, 5 + N - 1, 3, 2, 7, 3, 4.5, true]]);
});
