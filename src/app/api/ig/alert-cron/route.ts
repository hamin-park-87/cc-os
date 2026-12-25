import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { alertJob } from "@/lib/ig/alert";

// Vercel Cron (매일 09:05 JST, 새벽 작업이 모두 끝난 뒤): 연동 끊김 알림 — 규칙은 src/lib/ig/alert.ts
// CRON_SECRET 설정 시 Bearer 검증.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let admin;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "service role 미설정" }, { status: 500 }); }
  const r = await alertJob(admin);
  return NextResponse.json(r, { status: r.error ? 500 : 200 });
}
