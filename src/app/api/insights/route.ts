import { NextResponse, type NextRequest } from "next/server";
import { requireInsightViewer } from "@/lib/auth/requireInsightViewer";
import { jstToday } from "@/lib/ig/collect";
import { accuracyRow, buildCreator, compareRow, periodRange, PERIODS, type PeriodKey } from "@/lib/insights/calc";
import { loadClosings, loadRaw } from "@/lib/insights/load";
import { monthly } from "@/lib/insights/monthly";

// 크리에이터 인사이트 (운영진 + 인사이트 열람자). 원본 지표가 아니라 계산한 결과만 보냄. 금액은 다루지 않음.
// GET ?view=compare&period=7d            → { rows: CC별 한 줄 }
// GET ?view=accuracy                     → { accuracy: 팔로워 추정 오차 } (운영진만)
// GET ?view=monthly                      → { monthly: CC별·달별 값 } (계약 시작일은 읽지도 보내지도 않음)
// GET ?view=creator&creatorId=…&period=7d → { data: CC 1명 상세 }
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = await requireInsightViewer(req);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const q = new URL(req.url).searchParams, key = (q.get("period") ?? "7d") as PeriodKey, id = q.get("creatorId");
  if (!PERIODS.includes(key) || (!["compare", "accuracy", "monthly"].includes(q.get("view") ?? "") && !id)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  if (q.get("view") === "accuracy" && !auth.isAdmin) return NextResponse.json({ error: "권한 없음" }, { status: 403 });
  const today = jstToday(), period = periodRange(key, today);
  try {
    if (q.get("view") === "accuracy") return NextResponse.json({ accuracy: (await loadRaw(auth.admin, periodRange("all", today))).map(accuracyRow) });
    if (q.get("view") === "monthly") {
      const [raws, closed] = await Promise.all([loadRaw(auth.admin, periodRange("all", today)), loadClosings(auth.admin)]);
      if (closed.error && !/does not exist|schema cache/i.test(closed.error)) throw new Error(closed.error); // 표가 없을 때(SQL 실행 전)만 마감 기록 없이 보여 줌
      return NextResponse.json({ monthly: monthly(raws, closed.rows, today) });
    }
    if (q.get("view") === "compare") return NextResponse.json({ period, rows: (await loadRaw(auth.admin, period)).map((r) => compareRow(r, key, today)) });
    const [raw] = await loadRaw(auth.admin, period, id!, auth.isAdmin);
    return raw ? NextResponse.json({ data: buildCreator(raw, key, today, auth.isAdmin) }) : NextResponse.json({ error: "not found" }, { status: 404 });
  } catch (e) {
    console.error("[인사이트]", (e as Error).message);
    return NextResponse.json({ error: "인사이트를 불러오지 못했습니다" }, { status: 500 });
  }
}
