import type { NextRequest } from "next/server";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";

// 인사이트·CC 피드백 API 공통 확인 (요청서 ⑧). 통과: 운영진(admin), 또는 insight_viewers 표에 있는 활성 계정.
// - 역할(role)은 바꾸지 않고 이 명단만 봄. 표가 없거나(SQL 실행 전) 조회에 실패하면 운영진만 통과.
// - 매출·정산 등 다른 관리자 API는 계속 requireActiveAdmin(운영진 전용)을 씀. 그쪽에 이 함수를 쓰지 말 것.
export type InsightAuth = { admin: SupabaseClient; user: User; isAdmin: boolean };
export async function requireInsightViewer(req: NextRequest): Promise<InsightAuth | { error: string; status: number }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { error: "Supabase 미설정", status: 500 };
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return { error: "로그인 필요", status: 401 };
  const { data: { user } } = await createClient(url, anonKey).auth.getUser(token);
  if (!user) return { error: "인증 실패", status: 401 };
  let admin: SupabaseClient;
  try { admin = getAdminClient(); } catch { return { error: "service role 미설정", status: 500 }; }
  const { data: caller } = await admin.from("profiles").select("role, status").eq("id", user.id).maybeSingle();
  if (!caller) return { error: "권한 없음", status: 403 };
  if (caller.status === "disabled") return { error: "비활성화된 계정입니다", status: 403 };
  if (caller.role === "admin") return { admin, user, isAdmin: true }; // 운영진 조건은 requireActiveAdmin과 같음
  if (caller.status !== "active") return { error: "권한 없음", status: 403 };
  const { data: viewer, error } = await admin.from("insight_viewers").select("user_id").eq("user_id", user.id).maybeSingle();
  if (error || viewer?.user_id !== user.id) return { error: "권한 없음", status: 403 };
  return { admin, user, isAdmin: false };
}
