import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { runStories } from "@/lib/ig/stories";

// Vercel Cron (6시간마다: 일본 시간 01·07·13·19시): 스토리 숫자 수집 — 규칙은 src/lib/ig/stories.ts
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let admin;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "service role 미설정" }, { status: 500 }); }
  return NextResponse.json(await runStories(admin, Date.now() + 270_000));
}
