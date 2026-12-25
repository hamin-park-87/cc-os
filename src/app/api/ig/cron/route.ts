import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { runDaily } from "@/lib/ig/collect";

// Vercel Cron (매일 1회, 04:00 JST): 그날 할 일만 수집 — 자세한 규칙은 src/lib/ig/collect.ts
//  중복 합치기 · D+7/D+30 · 최근 14일 게시물 · 계정 일별 지표 · 월간(1일, 확정되는 3일 이후 한 번 더) · 정기(1일·16일) · 과거분 · 스크린샷 요청
// 시간이 모자라면 남은 일은 다음 날 이어서 함. CRON_SECRET 설정 시 Bearer 검증.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let admin;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "service role 미설정" }, { status: 500 }); }
  const log = await runDaily(admin, Date.now() + 270_000); // 300초 제한 전에 마무리
  return NextResponse.json(log);
}
