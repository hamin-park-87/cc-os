import { NextRequest, NextResponse } from "next/server";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";
import { REVIEW_KEYS } from "@/lib/scorecard";

// E축 평가 저장 (운영진 전용). 같은 CC·기간·평가자는 1줄 — 자동 임시저장이 계속 덮어씀.
// body: { creatorId, period, scores: {key: 1~5|null}, comments: {key: string} }
export async function POST(req: NextRequest) {
  const a = await requireActiveAdmin(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { admin, user } = a;
  let body: { creatorId?: string; period?: string; scores?: Record<string, unknown>; comments?: Record<string, unknown> };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  if (!body.creatorId || !body.period) return NextResponse.json({ error: "creatorId·period 필요" }, { status: 400 });
  const row: Record<string, unknown> = { creator_id: body.creatorId, period: body.period, reviewer: user.email ?? user.id, updated_at: new Date().toISOString() };
  for (const k of REVIEW_KEYS) {
    const v = body.scores?.[k];
    row[k] = typeof v === "number" && v >= 1 && v <= 5 ? Math.round(v) : null;
    const c = body.comments?.[k];
    row[k + "_comment"] = typeof c === "string" && c.trim() ? c.trim().slice(0, 2000) : null;
  }
  const { data, error } = await admin.from("creator_reviews").upsert(row, { onConflict: "creator_id,period,reviewer" }).select("id, updated_at").maybeSingle();
  if (error) return NextResponse.json({ error: /creator_reviews/.test(error.message) ? "DB 준비 필요 (supabase/cc_scorecard_v1.sql 실행)" : error.message }, { status: 400 });
  return NextResponse.json({ ok: true, id: data?.id, updatedAt: data?.updated_at });
}
