import { NextRequest, NextResponse } from "next/server";
import { authorizeUrl, igConfig } from "@/lib/ingest/meta";
import { signState } from "@/lib/ig/state";
import { getCaller, canConnect } from "@/lib/ig/auth";
import { getAdminClient } from "@/lib/supabase/admin";
import { recordStart, deviceOf } from "@/lib/ig/attempts";

// 연동 시작 — 로그인 필수.
// GET /api/ig/start?creator=<id> : (예전에 보낸 링크 호환) 바로 Instagram으로 보내지 않고
//   사이트(/?ig_connect=<id>)로 보냄 → 로그인 후 본인 확인을 거쳐야 진행됨.
// POST /api/ig/start { creatorId?, messaging? } + Authorization: Bearer
//   크리에이터: 본인 CC만 (creatorId 생략 시 본인) / 운영진(admin): 모든 CC
//   → { url } (Instagram 동의 화면 주소) 반환
export async function GET(req: NextRequest) {
  const { appUrl } = igConfig();
  const creator = req.nextUrl.searchParams.get("creator") ?? "";
  const q = /^[0-9a-f-]{36}$/i.test(creator) ? `?ig_connect=${creator}` : "";
  return NextResponse.redirect(`${appUrl}/${q}`);
}

export async function POST(req: NextRequest) {
  if (!igConfig().configured) return NextResponse.json({ error: "서버에 IG_APP_ID / IG_APP_SECRET 미설정" }, { status: 500 });
  const caller = await getCaller(req).catch(() => null);
  if (!caller) return NextResponse.json({ error: "login_required" }, { status: 401 });
  let body: { creatorId?: string; messaging?: boolean } = {};
  try { body = await req.json(); } catch { /* 빈 본문 허용 */ }
  const creatorId = body.creatorId || caller.creatorId || "";
  if (!creatorId) return NextResponse.json({ error: "creator_required" }, { status: 400 });
  if (!canConnect(caller, creatorId)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  // DM 메시징 권한(ah!channel PR Inbox용)은 운영진만 요청 가능
  const messaging = caller.role === "admin" && !!body.messaging;
  // 연결 시도 기록(운영진 「連携状態」용) — 기록이 실패해도 연결 진행에는 영향 없음
  await recordStart(getAdminClient(), { creatorId, userId: caller.userId, device: deviceOf(req.headers.get("user-agent") ?? ""), messaging });
  return NextResponse.json({ url: authorizeUrl(signState(creatorId, caller.userId), { messaging }) });
}
