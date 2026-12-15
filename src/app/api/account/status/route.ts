import { NextRequest, NextResponse } from "next/server";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";
import { isMaster } from "@/lib/roles";

// 계정 비활성화 / 다시 활성화 (관리자 전용). 완전 삭제가 아니라 로그인만 막고 과거 기록은 그대로 둠.
// body: { id, active: boolean, dormantCreator?: boolean }
//  - 비활성화: profiles.status='disabled' + Supabase 로그인 차단(ban) + (선택) 연결된 CC를 휴면 처리
//  - 다시 활성화: profiles.status='active' + 로그인 차단 해제 (CC 휴면은 자동으로 되돌리지 않음 — 크리에이터 관리에서 직접)
const BAN_FOREVER = "876000h"; // 약 100년

export async function POST(req: NextRequest) {
  const a = await requireActiveAdmin(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { admin, user } = a;
  let body: { id?: string; active?: boolean; dormantCreator?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const { id, active, dormantCreator } = body;
  if (!id || typeof active !== "boolean") return NextResponse.json({ error: "id·active 필요" }, { status: 400 });
  if (id === user.id) return NextResponse.json({ error: "본인 계정은 비활성화할 수 없습니다" }, { status: 400 });

  const { data: target } = await admin.from("profiles").select("role").eq("id", id).maybeSingle();
  if (!target) return NextResponse.json({ error: "계정을 찾을 수 없습니다" }, { status: 404 });
  if (target.role === "admin" && !isMaster(user.email)) return NextResponse.json({ error: "관리자 계정은 마스터 관리자만 비활성화할 수 있습니다" }, { status: 403 });

  // 1) 로그인 차단/해제 (Supabase Auth). 실패해도 status 변경으로 API·DB 권한은 막힘
  const { error: banErr } = await admin.auth.admin.updateUserById(id, { ban_duration: active ? "none" : BAN_FOREVER });
  // 2) 상태 변경
  const { error } = await admin.from("profiles").update({ status: active ? "active" : "disabled" }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  // 3) 크리에이터 계정 비활성화 시 연결된 CC 휴면 처리 (선택)
  let dormant = 0;
  if (!active && target.role === "creator" && dormantCreator) {
    const { data: crs } = await admin.from("creators").update({ dormant: true, dormant_at: new Date().toISOString() }).eq("user_id", id).select("id");
    dormant = crs?.length ?? 0;
  }
  return NextResponse.json({ ok: true, dormant, banWarning: banErr?.message ?? null });
}
