import type { NextRequest } from "next/server";
import { guarded, reply } from "@/lib/insightViewer/route";
import { isMonth, isUuid, viewerOrient } from "@/lib/insightViewer/server";

// 인사이트 열람자용 그 달의 오리엔시트 (그 CC에게 보이는 것만). GET ?creatorId=…&month=YYYY-MM
export const dynamic = "force-dynamic";
export const GET = (req: NextRequest) => guarded(req, async ({ admin }, q) => {
  const id = q.get("creatorId"), month = q.get("month");
  return isUuid(id) && isMonth(month) ? reply({ sheets: await viewerOrient(admin, id, month) }) : reply({ error: "bad request" }, 400);
});
