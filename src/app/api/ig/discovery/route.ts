import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, discoveryConfig, discoveryTargets } from "@/lib/ig/discovery";

// 관리자 전용: 공개 데이터 수집 설정 여부 + CC별 마지막 수집 시각·실패 사유.
// 토큰 값은 절대 돌려주지 않는다(설정 여부만).
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { admin } = auth;
  const configured = discoveryConfig().configured;
  const targets = await discoveryTargets(admin);
  const { data, error } = await admin.from("ig_discovery_status")
    .select("creator_id, username, ok, error_code, error_message, last_attempt_at, last_success_at, backfill_done_at");
  return NextResponse.json({
    configured,
    tableReady: !error, // SQL(ig_discovery.sql) 실행 전이면 false
    targets: targets.map((t) => t.id),
    statuses: data ?? [],
  });
}
