import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// 매일 03:10 JST (vercel.json: 10 18 * * * UTC) — 적용일이 된 계약 「예정」 이력을 현재 값에 반영.
// 계약 데이터는 읽어서 내보내지 않음 (반영한 건수만 돌려줌). 계약 화면을 열 때도 같은 반영을 한 번 더 함.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let admin;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "service role 미설정" }, { status: 500 }); }
  const { data, error } = await admin.rpc("apply_due_party_contract_events");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ applied: data ?? 0 });
}
