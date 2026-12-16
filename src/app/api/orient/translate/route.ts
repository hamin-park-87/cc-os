import { NextRequest, NextResponse } from "next/server";
import { getCaller } from "@/lib/ig/auth";
import { getAdminClient } from "@/lib/supabase/admin";
import { translateAndSave } from "@/lib/orient/translate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 오리엔시트 문구 자동 번역 (한국어↔일본어)
// POST { id }        — 방금 저장한 1건 번역 (관리자, 또는 그 브랜드의 브랜드 계정)
// POST { all: true } — 아직 번역 안 된 기존 등록분을 한 번에 번역 (관리자 전용, 1회 최대 20건 → 남으면 다시 누름)
export async function POST(req: NextRequest) {
  const caller = await getCaller(req).catch(() => null);
  if (!caller) return NextResponse.json({ error: "로그인 필요" }, { status: 401 });
  let admin;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "server" }, { status: 500 }); }
  const body = await req.json().catch(() => ({}));

  if (body?.all) {
    if (caller.role !== "admin") return NextResponse.json({ error: "관리자 전용" }, { status: 403 });
    const { data, error } = await admin.from("orient_sheets").select("id, title, description").or("tr_status.is.null,tr_status.eq.failed").order("created_at", { ascending: false }).limit(20);
    if (error) return NextResponse.json({ error: "DB 작업(supabase/orient_translate.sql)이 아직 실행되지 않았어요" }, { status: 400 });
    let ok = 0;
    for (const r of data ?? []) if (await translateAndSave(admin, r)) ok++;
    const { count } = await admin.from("orient_sheets").select("id", { count: "exact", head: true }).is("tr_status", null);
    return NextResponse.json({ done: ok, failed: (data ?? []).length - ok, remaining: count ?? 0 });
  }

  const id = String(body?.id ?? "");
  if (!id) return NextResponse.json({ error: "id 필요" }, { status: 400 });
  const { data: row } = await admin.from("orient_sheets").select("id, title, description, brand_id").eq("id", id).maybeSingle();
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (caller.role !== "admin") {
    if (caller.role !== "brand") return NextResponse.json({ error: "권한 없음" }, { status: 403 });
    const { data: bm } = await admin.from("brand_members").select("brand_id").eq("user_id", caller.userId).eq("brand_id", row.brand_id).maybeSingle();
    if (!bm) return NextResponse.json({ error: "권한 없음" }, { status: 403 });
  }
  const ok = await translateAndSave(admin, row);
  return NextResponse.json({ ok });
}
