import type { SupabaseClient } from "@supabase/supabase-js";

// 연결 확정 저장 (크리에이터당 1계정). 승인 처리(/api/ig/status)에서도 사용.
export async function saveConnection(
  admin: SupabaseClient,
  p: { creatorId: string; igUserId: string; username: string; token: string; expiresAt: string },
) {
  const base = {
    creator_id: p.creatorId, ig_user_id: p.igUserId, token: p.token,
    scope: ["instagram_business_basic", "instagram_business_manage_insights"],
    linked_at: new Date().toISOString(), expires_at: p.expiresAt, status: "active",
  };
  await admin.from("ig_accounts").delete().eq("creator_id", p.creatorId);
  // 새 칸(ig_username·fail_count 등) 포함 저장 → SQL 실행 전이면 기본 칸만으로 저장
  const { error } = await admin.from("ig_accounts").insert({ ...base, ig_username: p.username, fail_count: 0 });
  if (error) {
    const { error: e2 } = await admin.from("ig_accounts").insert(base);
    if (e2) throw e2;
  }
}
