import { NextRequest, NextResponse } from "next/server";
import { requireContractViewer, noStore } from "@/lib/contractRegistry/server";

export const dynamic = "force-dynamic";

// 계약 관리 목록 + 변경 이력 전체 (계약 열람자 3명 전용)
// 열 때마다 적용일이 된 「예정」 이력을 먼저 반영 (매일 03:10 cron의 보조)
export async function GET(req: NextRequest) {
  const ctx = await requireContractViewer(req);
  if (ctx instanceof NextResponse) return ctx;
  const { sb } = ctx;
  await sb.rpc("apply_due_party_contract_events");
  const [c, e] = await Promise.all([
    sb.from("party_contracts").select("*").order("party_code", { ascending: true }),
    sb.from("party_contract_events").select("*").order("event_date", { ascending: false }).order("created_at", { ascending: false }),
  ]);
  if (c.error || e.error) return NextResponse.json({ error: (c.error ?? e.error)!.message }, { status: 500 });
  return NextResponse.json({ contracts: c.data ?? [], events: e.data ?? [] }, noStore);
}
