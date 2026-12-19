import { NextRequest, NextResponse } from "next/server";
import { requireContractViewer, noStore } from "@/lib/contractRegistry/server";

export const dynamic = "force-dynamic";

// 새 계약 등록 (계약 행 + 「최초 계약」 이력을 DB 함수 하나로 한 번에)
export async function POST(req: NextRequest) {
  const ctx = await requireContractViewer(req);
  if (ctx instanceof NextResponse) return ctx;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "잘못된 요청" }, { status: 400 });
  const { data, error } = await ctx.sb.rpc("create_party_contract", { p: body });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ id: data }, noStore);
}
