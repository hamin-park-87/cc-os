// 인스타 API 버전 테스트 (요청서 ⑨-5)
import "./_ts-hooks.mjs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const { igApiVersion } = await import("../src/lib/ig/version.ts"), { igGet } = await import("../src/lib/ingest/meta.ts");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; delete process.env.IG_API_VERSION; });

test("버전: 기본 v26.0, 환경변수로 되돌릴 수 있고 잘못된 값은 무시", async () => {
  assert.equal(igApiVersion(), "v26.0");
  for (const v of ["", "21", "v21", "v21.0/../x", "latest"]) { process.env.IG_API_VERSION = v; assert.equal(igApiVersion(), "v26.0", v); }
  const urls = []; globalThis.fetch = async (u) => { urls.push(new URL(String(u)).pathname); return { ok: true, json: async () => ({}) }; };
  process.env.IG_API_VERSION = "v25.0"; await igGet("me", {}); delete process.env.IG_API_VERSION; await igGet("me", {});
  assert.deepEqual(urls, ["/v25.0/me", "/v26.0/me"]);
});
test("버전: 숫자를 적은 곳은 version.ts 한 곳뿐", () => {
  const hits = fs.readdirSync(new URL("../src/", import.meta.url), { recursive: true }).map((f) => String(f).replaceAll("\\", "/")).filter((f) => /\.tsx?$/.test(f) && /["'`/]v\d{2}\.\d\b/.test(fs.readFileSync(new URL("../src/" + f, import.meta.url), "utf8")));
  assert.deepEqual(hits, ["lib/ig/version.ts"]);
});
