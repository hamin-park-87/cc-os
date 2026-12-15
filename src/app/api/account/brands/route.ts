import { NextRequest, NextResponse } from "next/server";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";

// 브랜드 계정이 볼 수 있는 브랜드(brand_members) 다중 지정 (관리자 전용).
// body: { id: 계정 id, brandIds: string[] } — 체크된 브랜드만 남도록 추가/해제. 브랜드 데이터 자체는 건드리지 않음.
export async function POST(req: NextRequest) {
  const a = await requireActiveAdmin(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { admin } = a;
  let body: { id?: string; brandIds?: string[] };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const id = body.id; const want = new Set((body.brandIds ?? []).filter(Boolean));
  if (!id) return NextResponse.json({ error: "id 필요" }, { status: 400 });
  if (!want.size) return NextResponse.json({ error: "브랜드를 1개 이상 선택해주세요" }, { status: 400 });
  const { data: target } = await admin.from("profiles").select("role").eq("id", id).maybeSingle();
  if (target?.role !== "brand") return NextResponse.json({ error: "브랜드 계정만 지정할 수 있습니다" }, { status: 400 });

  const { data: cur } = await admin.from("brand_members").select("brand_id").eq("user_id", id);
  const have = new Set((cur ?? []).map((r) => r.brand_id as string));
  const add = [...want].filter((b) => !have.has(b));
  const remove = [...have].filter((b) => !want.has(b));
  if (add.length) {
    const { error } = await admin.from("brand_members").upsert(add.map((brand_id) => ({ brand_id, user_id: id })));
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  }
  // 연결 해제 = 이 계정의 열람 권한만 빼는 것(브랜드·콘텐츠 데이터는 그대로)
  if (remove.length) {
    const { error } = await admin.from("brand_members").delete().eq("user_id", id).in("brand_id", remove);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true, added: add.length, removed: remove.length });
}
