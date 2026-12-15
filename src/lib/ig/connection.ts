import type { SupabaseClient } from "@supabase/supabase-js";

// 연결 확정 저장 (크리에이터당 1계정). 콜백·승인 처리(/api/ig/status) 공용.
// 기존 연결을 지우지 않음: upsert(onConflict creator_id) → 저장이 실패해도 이전 연결은 그대로 남음.
// 재연결 시 오류 기록을 비우고, 과거분 채우기(backfill_done_at)를 다시 1회 하도록 비움.
export async function saveConnection(
  admin: SupabaseClient,
  p: { creatorId: string; igUserId: string; username: string; token: string; expiresAt: string },
) {
  const base = {
    creator_id: p.creatorId, ig_user_id: p.igUserId, token: p.token,
    scope: ["instagram_business_basic", "instagram_business_manage_insights"],
    linked_at: new Date().toISOString(), expires_at: p.expiresAt, status: "active",
  };
  const full = {
    ...base, ig_username: p.username, fail_count: 0, last_error: null, last_error_at: null,
    backfill_done_at: null, audience_error: null, audience_error_at: null,
  };
  const { error } = await admin.from("ig_accounts").upsert(full, { onConflict: "creator_id" });
  if (!error) return;
  // ig_insights_v3.sql 실행 전(고유 규칙·새 칸 없음): 있으면 고치고, 없으면 새로 넣음 (지우지 않음)
  const v2 = { ...base, ig_username: p.username, fail_count: 0, last_error: null, last_error_at: null };
  const { data: existing } = await admin.from("ig_accounts").select("id").eq("creator_id", p.creatorId).limit(1);
  for (const row of [v2, base]) {
    const r = existing?.length
      ? await admin.from("ig_accounts").update(row).eq("creator_id", p.creatorId)
      : await admin.from("ig_accounts").insert(row);
    if (!r.error) return;
    if (row === base) throw r.error;
  }
}
