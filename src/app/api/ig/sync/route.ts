import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/ig/discovery";
import { loadAccounts, collectPeriodic, backfillCreator, probeDaily } from "@/lib/ig/collect";
import { recordFailure } from "@/lib/ig/health";
import { scrubTokens } from "@/lib/ig/rules";

export const maxDuration = 300;

// 운영진 수동 실행 (CC 1명)
// POST { creatorId, mode?: "sync" | "backfill" | "daily_probe" }
//  daily_probe: 일별 지표를 며칠 전까지 받을 수 있는지 시험 (저장하지 않음)
//  sync: 최근 60일 게시물 지표 (정기 수집과 같음)
//  backfill: 과거분 채우기 — 계약일 이후 게시물 중 지표가 없는 것. 시간이 모자라면 complete=false → 다시 누르면 이어서
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { admin } = auth;
  let body: { creatorId?: string; mode?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const { creatorId } = body;
  if (!creatorId) return NextResponse.json({ error: "creatorId 필요" }, { status: 400 });
  const { accts } = await loadAccounts(admin, creatorId);
  const a = accts[0];
  if (!a?.token) return NextResponse.json({ error: "연동된 인스타 계정이 없습니다" }, { status: 404 });
  const deadline = Date.now() + 240_000;
  try {
    if (body.mode === "daily_probe") return NextResponse.json({ ok: true, days: await probeDaily(a) });
    if (body.mode === "backfill") return NextResponse.json({ ok: true, ...(await backfillCreator(admin, a, deadline)) });
    return NextResponse.json({ ok: true, ...(await collectPeriodic(admin, a, { deadline })) });
  } catch (e) {
    await recordFailure(admin, a, e);
    return NextResponse.json({ error: scrubTokens((e as Error).message) }, { status: 502 });
  }
}
