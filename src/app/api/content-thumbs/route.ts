import { createClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { requireInsightViewer } from "@/lib/auth/requireInsightViewer";
import { getAdminClient } from "@/lib/supabase/admin";
import { THUMB_BUCKET } from "@/lib/ig/thumbs";

// 보관한 썸네일의 임시 주소 (1시간). 원본 주소가 열리지 않을 때 화면이 부름. 로그인하지 않으면 볼 수 없음
// GET ?ids=게시물,게시물… (최대 60개) → { urls: { 게시물: 주소 } }
// 권한은 지금 화면과 같음: 운영진·인사이트 열람자는 활동 중인 CC의 게시물, 그 밖의 계정(CC·브랜드)은 본인 권한(DB 규칙)으로 보이는 게시물만
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: NextRequest) {
  const auth = await requireInsightViewer(req);
  if ("error" in auth && auth.status !== 403) return reply({ error: auth.error }, auth.status);
  const ids = [...new Set((new URL(req.url).searchParams.get("ids") ?? "").split(","))];
  if (!ids.length || ids.length > 60 || !ids.every((x) => UUID.test(x))) return reply({ error: "bad request" }, 400);
  try {
    const admin = getAdminClient();
    let allowed: string[];
    if ("error" in auth) {
      const authorization = req.headers.get("authorization")!;
      const me = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
      const { data: { user } } = await me.auth.getUser(authorization.replace(/^Bearer\s+/i, ""));
      const { data: p } = user ? await admin.from("profiles").select("status").eq("id", user.id).maybeSingle() : { data: null };
      if (p?.status !== "active") return reply({ error: "권한 없음" }, 403);
      const { data, error } = await me.from("contents").select("id").in("id", ids);
      if (error) throw new Error(error.message);
      allowed = (data ?? []).map((r) => String(r.id));
    } else if (auth.isAdmin) allowed = ids;
    else {
      const { data } = await admin.from("contents").select("id, creator_id").in("id", ids);
      const { data: cc } = await admin.from("creators").select("id").eq("status", "active").in("id", [...new Set((data ?? []).map((r) => r.creator_id))]);
      const ok = new Set((cc ?? []).map((c) => c.id));
      allowed = (data ?? []).filter((r) => ok.has(r.creator_id)).map((r) => String(r.id));
    }
    const { data: rows, error } = allowed.length ? await admin.from("contents").select("id, thumb_path").in("id", allowed).not("thumb_path", "is", null) : { data: [], error: null };
    if (error || !rows?.length) return reply({ urls: {} }); // SQL 실행 전이거나 보관한 이미지가 없음
    const signed = await admin.storage.from(THUMB_BUCKET).createSignedUrls(rows.map((r) => String(r.thumb_path)), 3600);
    const byPath = new Map((signed.data ?? []).flatMap((s) => (s.path && s.signedUrl ? [[s.path, s.signedUrl] as const] : [])));
    return reply({ urls: Object.fromEntries(rows.flatMap((r) => (byPath.has(String(r.thumb_path)) ? [[r.id, byPath.get(String(r.thumb_path))]] : []))) });
  } catch (e) {
    console.error("[썸네일]", (e as Error).message);
    return reply({ error: "이미지를 불러오지 못했습니다" }, 500);
  }
}
