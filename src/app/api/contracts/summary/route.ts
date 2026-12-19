import { NextRequest, NextResponse } from "next/server";
import { requireContractViewer, noStore } from "@/lib/contractRegistry/server";
import { computeContractAlerts, effectiveState, type CreatorFee, type PartyContract, type PartyEvent } from "@/lib/contractRegistry/types";

export const dynamic = "force-dynamic";

// 계약 열람자 화면용 요약: ① CC별 월 보수(급여·비용 화면에 합쳐 씀) ② 대시보드 알림
// 열람자가 아니면 403 → 화면은 보수 칸을 「—」로 둠
export async function GET(req: NextRequest) {
  const ctx = await requireContractViewer(req);
  if (ctx instanceof NextResponse) return ctx;
  const { sb } = ctx;
  await sb.rpc("apply_due_party_contract_events");
  const [c, e] = await Promise.all([
    sb.from("party_contracts").select("*"),
    sb.from("party_contract_events").select("id, contract_id, event_date, event_type, applied_at").is("applied_at", null),
  ]);
  if (c.error) return NextResponse.json({ error: c.error.message }, { status: 500 });
  const contracts = (c.data ?? []) as PartyContract[];
  // CC 1명에 계약이 여러 줄이면: 유효한 계약 우선 → 시작일이 늦은 것
  const fees: Record<string, CreatorFee> = {};
  const rank = (x: PartyContract) => (effectiveState(x) === "ended" ? 0 : 1);
  for (const x of [...contracts].filter((x) => x.creator_id).sort((a, b) => rank(a) - rank(b) || (a.start_date ?? "").localeCompare(b.start_date ?? ""))) {
    fees[x.creator_id!] = { fixedAmount: x.fixed_amount != null ? Number(x.fixed_amount) : null, taxMode: x.tax_mode, payCycle: x.pay_cycle };
  }
  const alerts = computeContractAlerts(contracts, (e.data ?? []) as PartyEvent[]);
  return NextResponse.json({ fees, alerts }, noStore);
}
