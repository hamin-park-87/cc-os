import { NextRequest, NextResponse } from "next/server";
import { requireContractViewer, noStore } from "@/lib/contractRegistry/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { todayJst } from "@/lib/contractRegistry/types";

const BAN_FOREVER = "876000h"; // 계정·권한 화면의 「비활성화」와 같은 값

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
    p_disable_login: b.eventType === "end" && b.disableLogin === true,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  // 「로그인 계정도 비활성화」를 체크한 종료가 오늘 이전 날짜로 바로 반영됐으면, DB(profiles.status)에 더해
  // 계정·권한 화면과 같이 Supabase 로그인도 막음. (미래 날짜는 그날 DB가 status 만 바꿈 — 그것만으로도 데이터 조회는 막힘)
  let banWarning: string | null = null;
  if (b.eventType === "end" && b.disableLogin === true && b.eventDate <= todayJst()) {
    try {
      const admin = getAdminClient();
      const { data: pc } = await admin.from("party_contracts").select("category, creator_id").eq("id", b.contractId).maybeSingle();
      if (pc?.category === "creator" && pc.creator_id) {
        const { data: cr } = await admin.from("creators").select("user_id").eq("id", pc.creator_id).maybeSingle();
        if (cr?.user_id) { const { error: banErr } = await admin.auth.admin.updateUserById(cr.user_id, { ban_duration: BAN_FOREVER }); banWarning = banErr?.message ?? null; }
      }
    } catch (e) { banWarning = (e as Error).message; }
  }
  return NextResponse.json({ id: data, banWarning }, noStore);
}
