import { NextRequest, NextResponse } from "next/server";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";
import { GATE_TYPES } from "@/lib/scorecard";

// 게이트 기록 추가 (운영진 전용). 종류 + 날짜 + 메모. 수정·삭제는 v1에 넣지 않음(기록 보존).
export async function POST(req: NextRequest) {
  const a = await requireActiveAdmin(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { admin, user } = a;
  let body: { creatorId?: string; date?: string; type?: string; note?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  if (!body.creatorId || !body.date || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) return NextResponse.json({ error: "CC·날짜를 입력해주세요" }, { status: 400 });
  if (!GATE_TYPES.includes(body.type as typeof GATE_TYPES[number])) return NextResponse.json({ error: "종류를 선택해주세요" }, { status: 400 });
  const { error } = await admin.from("creator_gate_events").insert({ creator_id: body.creatorId, date: body.date, type: body.type, note: body.note?.trim() || null, created_by: user.email ?? user.id });
  if (error) return NextResponse.json({ error: /creator_gate_events/.test(error.message) ? "DB 준비 필요 (supabase/cc_scorecard_v1.sql 실행)" : error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
