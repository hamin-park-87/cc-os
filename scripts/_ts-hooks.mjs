// 테스트용: node가 src의 TypeScript를 바로 불러오게 함 ("@/…" 주소와 확장자 생략 주소를 실제 파일로 연결)
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
registerHooks({
  resolve(spec, ctx, next) {
    let base = null;
    if (spec === "@supabase/supabase-js" && globalThis.__fakeSupabase) return next(new URL("./_fake-supabase.mjs", import.meta.url).href, ctx); // API 테스트: 실제 DB 대신 가짜 DB
    if (spec === "next/server") return next("next/server.js", ctx);
    if (spec.startsWith("@/")) base = path.join(src, spec.slice(2));
    else if (spec.startsWith(".") && ctx.parentURL?.startsWith("file:") && !/\.\w+$/.test(spec)) base = path.join(path.dirname(fileURLToPath(ctx.parentURL)), spec);
    if (base) for (const f of [base, base + ".ts", path.join(base, "index.ts")]) if (/\.\w+$/.test(f) && existsSync(f)) return next(pathToFileURL(f).href, ctx);
    return next(spec, ctx);
  },
});
