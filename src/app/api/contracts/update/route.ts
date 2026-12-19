import { NextRequest, NextResponse } from "next/server";
import { requireContractViewer, noStore } from "@/lib/contractRegistry/server";

export const dynamic = "force-dynamic";

// 계약의 기본 정보(이름·코드·메모·계약서 링크·서명 상태 등) 고치기.
// 보수·기간·건수 같은 「조건」은 여기서 못 바꿈 → 「조건 변경 등록」(이력이 남는 쪽)으로만.
const EDITABLE = ["party_code", "party_name", "note", "creator_id", "doc_url", "eformsign_doc_id", "sign_status", "signed_on", "work_title", "billing_method"] as const;

export async function POST(req: NextRequest) {
  const ctx = await requireContractViewer(req);
  if (ctx instanceof NextResponse) return ctx;
  const b = await req.json().catch(() => null);
  if (!b?.id || typeof b.fields !== "object") return NextResponse.json({ error: "잘못된 요청" }, { status: 400 });
  const row: Record<string, unknown> = {};
  for (const k of EDITABLE) if (k in b.fields) row[k] = b.fields[k] === "" ? null : b.fields[k];
  if (!Object.keys(row).length) return NextResponse.json({ error: "바꿀 수 있는 항목이 없습니다" }, { status: 400 });
  if ("party_name" in row && !String(row.party_name ?? "").trim()) return NextResponse.json({ error: "이름이 필요합니다" }, { status: 400 });
  const { error } = await ctx.sb.from("party_contracts").update(row).eq("id", b.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true }, noStore);
}
