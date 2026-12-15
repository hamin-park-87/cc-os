import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { maintainAccount } from "@/lib/ig/health";

// Vercel Cron (매일 1회): IG 연결 유지
//  ① 만료 20일 이내 토큰 자동 연장(expires_at 갱신)
//  ② 토큰 상태 확인 → active / expiring / disconnected / error 갱신, 일시 오류는 연속 일수 기록
// CRON_SECRET 설정 시 Authorization: Bearer <CRON_SECRET> 검증.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let admin;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "service role 미설정" }, { status: 500 }); }

  // 새 칸이 없으면(SQL 실행 전) 기본 칸만 조회
  let rows: Record<string, unknown>[] = [];
  const full = await admin.from("ig_accounts").select("creator_id, token, status, expires_at, linked_at, fail_count, last_error_at");
  if (full.error) {
    const basic = await admin.from("ig_accounts").select("creator_id, token, status, expires_at, linked_at");
    if (basic.error) return NextResponse.json({ error: basic.error.message }, { status: 500 });
    rows = basic.data ?? [];
  } else rows = full.data ?? [];

  // 끊김(disconnected)·해제(revoked)는 재연결 전까지 다시 시도하지 않음. 옛 'expired'는 한 번 확인해서 disconnected로 정리.
  const targets = rows.filter((r) => r.token && r.status !== "disconnected" && r.status !== "revoked");
  const results = [];
  for (const r of targets) {
    results.push(await maintainAccount(admin, r as Parameters<typeof maintainAccount>[1]));
  }
  return NextResponse.json({
    ran: results.length,
    refreshed: results.filter((r) => r.refreshed).length,
    disconnected: results.filter((r) => r.status === "disconnected").length,
    error: results.filter((r) => r.status === "error").length,
    results,
  });
}
