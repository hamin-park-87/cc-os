import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { getCaller } from "@/lib/ig/auth";
import { saveConnection } from "@/lib/ig/connection";

// 운영진 전용: IG 연결 상태 상세 + 계정명 불일치(보류) 처리. 토큰은 절대 내보내지 않음.
// GET  → { accounts: [{creator_id,status,expires_at,last_synced_at,linked_at,ig_username,fail_count,last_error,last_error_at}], pending: [...], dbReady }
// POST { creatorId, action: "approve" | "reject" }
//   approve: 보류된 연결을 확정 + 등록 핸들을 실제 연결된 계정명으로 변경 / reject: 보류 삭제
export const dynamic = "force-dynamic";

async function requireAdmin(req: NextRequest) {
  const c = await getCaller(req).catch(() => null);
  return c?.role === "admin" ? c : null;
}

export async function GET(req: NextRequest) {
  if (!(await requireAdmin(req))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const admin = getAdminClient();
  const full = await admin.from("ig_accounts")
    .select("creator_id, status, expires_at, last_synced_at, linked_at, ig_username, fail_count, last_error, last_error_at");
  let accounts = full.data ?? [];
  const dbReady = !full.error;
  if (full.error) {
    const basic = await admin.from("ig_accounts").select("creator_id, status, expires_at, last_synced_at, linked_at");
    accounts = (basic.data ?? []) as typeof accounts;
  }
  const pend = await admin.from("ig_link_requests").select("creator_id, ig_username, registered_handle, created_at");
  return NextResponse.json({ accounts, pending: pend.data ?? [], dbReady: dbReady && !pend.error });
}

export async function POST(req: NextRequest) {
  if (!(await requireAdmin(req))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  let body: { creatorId?: string; action?: string } = {};
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const { creatorId, action } = body;
  if (!creatorId || (action !== "approve" && action !== "reject")) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const admin = getAdminClient();
  const { data: p } = await admin.from("ig_link_requests").select("*").eq("creator_id", creatorId).maybeSingle();
  if (!p) return NextResponse.json({ error: "보류된 연결이 없습니다" }, { status: 404 });
  if (action === "approve") {
    if (p.expires_at && new Date(p.expires_at).getTime() < Date.now()) {
      return NextResponse.json({ error: "보류 중에 토큰이 만료되었습니다. CC에게 다시 연결을 요청해 주세요." }, { status: 409 });
    }
    await saveConnection(admin, { creatorId, igUserId: p.ig_user_id ?? "", username: p.ig_username ?? "", token: p.token, expiresAt: p.expires_at });
    if (p.ig_username) await admin.from("creators").update({ handle: "@" + p.ig_username }).eq("id", creatorId);
  }
  await admin.from("ig_link_requests").delete().eq("creator_id", creatorId);
  return NextResponse.json({ ok: true });
}
