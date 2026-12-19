import { NextRequest, NextResponse } from "next/server";
import { requireContractViewer, noStore } from "@/lib/contractRegistry/server";

export const dynamic = "force-dynamic";

// 「조건 변경 등록」: 이력 추가 + (오늘 이전 날짜면) 현재 값 갱신 + CC면 creators 운영 값 갱신 — DB 함수 하나로 한 번에
// 미래 날짜면 「예정」으로 저장되고, 그날 03:10 JST cron(또는 계약 화면을 연 순간)에 반영됨
export async function POST(req: NextRequest) {
  const ctx = await requireContractViewer(req);
  if (ctx instanceof NextResponse) return ctx;
  const b = await req.json().catch(() => null);
  if (!b?.contractId || !/^\d{4}-\d{2}-\d{2}$/.test(b?.eventDate ?? "") || !b?.eventType) return NextResponse.json({ error: "날짜·종류가 필요합니다" }, { status: 400 });
  const { data, error } = await ctx.sb.rpc("register_party_contract_event", {
    p_contract_id: b.contractId, p_event_date: b.eventDate, p_event_type: b.eventType, p_changes: b.changes ?? {},
    p_reason_tags: Array.isArray(b.reasonTags) ? b.reasonTags.map(String) : [], p_reason: b.reason ?? null, p_doc_url: b.docUrl ?? null,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ id: data }, noStore);
}
