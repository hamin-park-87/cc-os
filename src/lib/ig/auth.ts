import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { isDisabledUser } from "@/lib/auth/active";

// API 요청의 로그인 사용자 확인 (Authorization: Bearer <Supabase access token>)
// 반환: 사용자 id · 역할 · (크리에이터면) 본인 creator_id
export type Caller = { userId: string; role: string; creatorId: string | null };

export async function getCaller(req: NextRequest): Promise<Caller | null> {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  const { data: { user } } = await createClient(url, anonKey).auth.getUser(token);
  if (!user) return null;

  if (await isDisabledUser(user.id)) return null;
  const admin = getAdminClient();
  const { data: prof } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  const role = (prof?.role as string) ?? "creator";
  let creatorId: string | null = null;
  if (role === "creator") {
    const { data: cr } = await admin.from("creators").select("id").eq("user_id", user.id).limit(1).maybeSingle();
    creatorId = (cr?.id as string) ?? null;
  }
  return { userId: user.id, role, creatorId };
}

// 이 사용자가 이 CC의 IG를 연결할 수 있는가: 운영진(admin)은 모두, 크리에이터는 본인만
export function canConnect(c: Caller, creatorId: string): boolean {
  return c.role === "admin" || (c.role === "creator" && !!c.creatorId && c.creatorId === creatorId);
}

// 핸들 비교용 정규화: "@Abc" / "instagram.com/abc/" / "abc" → "abc"
export function normHandle(h?: string | null): string {
  let s = (h ?? "").trim().toLowerCase();
  const m = s.match(/instagram\.com\/([^/?#]+)/);
  if (m) s = m[1];
  return s.replace(/^@+/, "").replace(/\/+$/, "");
}
