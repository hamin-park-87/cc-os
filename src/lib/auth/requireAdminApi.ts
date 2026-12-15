import type { NextRequest } from "next/server";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";

// 관리자 전용 API 공통 확인: 로그인 토큰 → 활성 상태의 admin 인지 확인.
export async function requireActiveAdmin(req: NextRequest): Promise<{ admin: SupabaseClient; user: User } | { error: string; status: number }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { error: "Supabase 미설정", status: 500 };
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return { error: "로그인 필요", status: 401 };
  const { data: { user } } = await createClient(url, anonKey).auth.getUser(token);
  if (!user) return { error: "인증 실패", status: 401 };
  let admin: SupabaseClient;
  try { admin = getAdminClient(); } catch { return { error: "service role 미설정", status: 500 }; }
  const { data: caller } = await admin.from("profiles").select("role, status").eq("id", user.id).maybeSingle();
  if (caller?.status === "disabled") return { error: "비활성화된 계정입니다", status: 403 };
  if (caller?.role !== "admin") return { error: "관리자 전용", status: 403 };
  return { admin, user };
}
