import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { getCaller } from "@/lib/ig/auth";
import { saveConnection } from "@/lib/ig/connection";

// 운영진 전용: IG 연결 상태 상세 + 계정명 불일치(보류) 처리. 토큰은 절대 내보내지 않음.
// GET  → { accounts: [{creator_id,status,expires_at,last_synced_at,linked_at,ig_username,fail_count,last_error,last_error_at}], pending: [...], dbReady,
//          attempts: [CC별 마지막 연결 시도 {creator_id,started_at,finished_at,result,detail,device}], attemptsReady }
// POST { creatorId, action: "approve" | "reject" }
//   approve: 보류된 연결을 확정 + 등록 핸들을 실제 연결된 계정명으로 변경 / reject: 보류 삭제
export const dynamic = "force-dynamic";

async function requireAdmin(req: NextRequest) {
  const c = await getCaller(req).catch(() => null);
  return c?.role === "admin" ? c : null;
}

export async function GET(req: NextRequest) {
  if (!(await requireAdmin(req))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const admin = getAdminClient();
  // 새 칸부터 시도 → 없으면(SQL 실행 전) 이전 칸으로
  const BASIC = "creator_id, status, expires_at, last_synced_at, linked_at";
  const V2 = `${BASIC}, ig_username, fail_count, last_error, last_error_at`;
  const V3 = `${V2}, backfill_done_at, last_periodic_at, last_account_month, audience_error, audience_error_at`;
  const V4 = `${V3}, last_recent_at, last_daily_at, daily_backfill_date, daily_backfill_done, last_story_at, story_error`;
  let accounts: Record<string, unknown>[] = [];
  let level = 0;
  for (const [i, cols] of [[4, V4], [3, V3], [2, V2], [1, BASIC]] as const) {
    const r = await admin.from("ig_accounts").select(cols);
    if (!r.error) { accounts = (r.data ?? []) as unknown as Record<string, unknown>[]; level = i; break; }
  }
  // 팔로워 구성 마지막 수집일 · 반응한 사람 구성 유무 (수집 상세용)
  const aud = level >= 4 ? await admin.from("audience_snapshots").select("creator_id, date, engaged_timeframe").order("date", { ascending: false }).limit(1000) : null;
  const lastAud = new Map<string, { date: string; engaged_timeframe: string | null }>();
  for (const r of aud?.data ?? []) if (!lastAud.has(r.creator_id)) lastAud.set(r.creator_id, r);
  accounts = accounts.map((a) => ({ ...a, last_audience: lastAud.get(a.creator_id as string)?.date ?? null, engaged_timeframe: lastAud.get(a.creator_id as string)?.engaged_timeframe ?? null }));
  const pend = await admin.from("ig_link_requests").select("creator_id, ig_username, registered_handle, created_at");
  // CC별 마지막 연결 시도 (ig_connect_attempts.sql 실행 전이면 attemptsReady=false)
  const att = await admin.from("ig_connect_attempts")
    .select("creator_id, started_at, finished_at, result, detail, device, messaging")
    .order("started_at", { ascending: false }).limit(1000);
  const lastAttempt = new Map<string, unknown>();
  for (const r of (att.data ?? []) as { creator_id: string }[]) if (!lastAttempt.has(r.creator_id)) lastAttempt.set(r.creator_id, r);
  return NextResponse.json({
    accounts, pending: pend.data ?? [], dbReady: level >= 2 && !pend.error, collectReady: level >= 3, v4Ready: level >= 4,
    attempts: [...lastAttempt.values()], attemptsReady: !att.error,
  });
}

export async function POST(req: NextRequest) {
  if (!(await requireAdmin(req))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  let body: { creatorId?: string; action?: string } = {};
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const { creatorId, action } = body;
  if (!creatorId || (action !== "approve" && action !== "reject")) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const admin = getAdminClient();
  const { data: p } = await admin.from("ig_link_requests").select("*").eq("creator_id", creatorId).maybeSingle();
  if (!p) return NextResponse.json({ error: "보류된 연결이 없습니다" }, { status: 404 });
  if (action === "approve") {
    if (p.expires_at && new Date(p.expires_at).getTime() < Date.now()) {
      return NextResponse.json({ error: "보류 중에 토큰이 만료되었습니다. CC에게 다시 연결을 요청해 주세요." }, { status: 409 });
    }
    await saveConnection(admin, { creatorId, igUserId: p.ig_user_id ?? "", username: p.ig_username ?? "", token: p.token, expiresAt: p.expires_at });
    if (p.ig_username) await admin.from("creators").update({ handle: "@" + p.ig_username }).eq("id", creatorId);
  }
  await admin.from("ig_link_requests").delete().eq("creator_id", creatorId);
  return NextResponse.json({ ok: true });
}
