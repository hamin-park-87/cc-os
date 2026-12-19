// 서버 전용: 계약 관리 API 공통 문지기.
// ① 로그인 확인 → ② is_contract_viewer() 확인(아니면 403) → ③ contract_view_logs 에 한 줄 기록.
// 조회·저장은 service role 이 아니라 「요청한 사람의 로그인 토큰」으로 함 → DB의 RLS가 한 번 더 막아 줌.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";

export type ViewerCtx = { sb: SupabaseClient; user: User };

// 로그인한 사람의 권한으로 동작하는 클라이언트
function userClient(token: string): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

export async function requireContractViewer(req: NextRequest): Promise<ViewerCtx | NextResponse> {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "로그인 필요" }, { status: 401 });
  const sb = userClient(token);
  if (!sb) return NextResponse.json({ error: "Supabase 미설정" }, { status: 500 });
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return NextResponse.json({ error: "인증 실패" }, { status: 401 });
  const { data: ok, error } = await sb.rpc("is_contract_viewer");
  if (error || ok !== true) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const { error: logErr } = await sb.from("contract_view_logs").insert({ user_id: user.id, path: req.nextUrl.pathname + (req.method !== "GET" ? ` (${req.method})` : "") });
  if (logErr) console.warn("[contract_view_logs]", logErr.message);
  return { sb, user };
}

// service role 클라이언트로 다른 API(예: 평가 스코어카드)가 「이 사람이 계약 열람자인가」를 판단할 때
export async function isContractViewerById(admin: SupabaseClient, userId: string): Promise<boolean> {
  const [{ data: v }, { data: p }] = await Promise.all([
    admin.from("contract_viewers").select("user_id").eq("user_id", userId).maybeSingle(),
    admin.from("profiles").select("status").eq("id", userId).maybeSingle(),
  ]);
  return !!v && p?.status === "active";
}

export const noStore = { headers: { "Cache-Control": "no-store" } };
