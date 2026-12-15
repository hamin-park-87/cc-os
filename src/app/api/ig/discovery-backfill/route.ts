import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, discoveryConfig, discoverCreator, DiscoveryError, normalizeHandle } from "@/lib/ig/discovery";

// 관리자 전용: CC 1명의 과거분(2026-09-01 이후 게시물 전부) 수집.
// 화면의 「과거분 수집」 버튼이 CC를 한 명씩 차례로 호출한다(간격은 화면 쪽에서 둠).
// POST body: { creatorId }
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!discoveryConfig().configured) return NextResponse.json({ error: "not_configured" }, { status: 400 });
  let body: { creatorId?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  if (!body.creatorId) return NextResponse.json({ error: "creatorId 필요" }, { status: 400 });

  const { admin } = auth;
  const { data: c } = await admin.from("creators").select("id, handle, dormant").eq("id", body.creatorId).maybeSingle();
  if (!c || !normalizeHandle(c.handle as string)) return NextResponse.json({ error: "인스타 핸들이 없는 CC입니다" }, { status: 400 });
  try {
    const r = await discoverCreator(admin, { id: c.id as string, handle: c.handle as string }, { mode: "backfill", deadline: Date.now() + 250_000 });
    return NextResponse.json(r);
  } catch (e) {
    // 토큰·호출 제한 → 화면에서 일괄 수집을 멈추도록 알림
    const code = e instanceof DiscoveryError ? e.code : "other";
    return NextResponse.json({ ok: false, code, stop: true }, { status: code === "rate_limit" ? 429 : 502 });
  }
}
