import { NextRequest, NextResponse } from "next/server";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";
import { archiveOne, archiveProgress } from "@/lib/ig/archive";
import { recordFailure, classifyError } from "@/lib/ig/health";
import { scrubTokens } from "@/lib/ig/rules";

// 과거 데이터 채우기 (운영진 전용, 연동 상태 「수집 상세」)
// GET ?creatorId= → 진행 상황 / POST { creatorId } → 이어서 받기 (최대 4분, 남으면 다시 누르면 이어짐)
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const isUuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f-]{36}$/i.test(s);
const fail = (e: unknown) => { const m = scrubTokens((e as Error).message); console.error("[과거분]", m); return m; };

export async function GET(req: NextRequest) {
  const auth = await requireActiveAdmin(req);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const id = new URL(req.url).searchParams.get("creatorId");
  if (!isUuid(id)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  try { return NextResponse.json({ progress: await archiveProgress(auth.admin, id) }, { headers: { "Cache-Control": "no-store" } }); }
  catch (e) { fail(e); return NextResponse.json({ error: "진행 상황을 불러오지 못했습니다" }, { status: 500 }); }
}

export async function POST(req: NextRequest) {
  const auth = await requireActiveAdmin(req);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = await req.json().catch(() => null) as { creatorId?: string } | null;
  if (!isUuid(body?.creatorId)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  try {
    const r = await archiveOne(auth.admin, body.creatorId, Date.now() + 240_000);
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 409 });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    const kind = classifyError(e);
    if (kind === "token_invalid") await recordFailure(auth.admin, { creator_id: body.creatorId }, e);
    const m = fail(e);
    return NextResponse.json({ error: kind === "rate_limit" ? "인스타 호출 한도에 걸렸습니다. 내일 이어서 받아 주세요" : m }, { status: kind === "rate_limit" ? 429 : 502 });
  }
}
