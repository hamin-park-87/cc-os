import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { archiveJob } from "@/lib/ig/archive";

// Vercel Cron (매일 05:20 JST, 매일 수집 04:00이 끝난 뒤): 과거 데이터 채우기 — 규칙은 src/lib/ig/archive.ts
// 매일 수집과 따로 돌므로 오래 걸려도 그날의 매일 수집에는 영향이 없음. CRON_SECRET 설정 시 Bearer 검증.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let admin;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "service role 미설정" }, { status: 500 }); }
  return NextResponse.json(await archiveJob(admin, Date.now() + 270_000));
}
