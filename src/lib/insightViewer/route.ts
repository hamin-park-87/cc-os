import { NextResponse, type NextRequest } from "next/server";
import { requireInsightViewer, type InsightAuth } from "@/lib/auth/requireInsightViewer";

const noStore = { "Cache-Control": "no-store" };
export const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });
/** 열람 권한 확인 → 실행. DB 오류 문구는 기록에만 남기고 밖으로 보내지 않음 */
export async function guarded(req: NextRequest, run: (auth: InsightAuth, q: URLSearchParams) => Promise<NextResponse>): Promise<NextResponse> {
  const auth = await requireInsightViewer(req);
  if ("error" in auth) return reply({ error: auth.error }, auth.status);
  try { return await run(auth, new URL(req.url).searchParams); }
  catch (e) { console.error(`[${new URL(req.url).pathname}]`, (e as Error).message); return reply({ error: "처리하지 못했어요. 잠시 후 다시 시도해 주세요" }, 500); }
}
