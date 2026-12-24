import type { NextRequest } from "next/server";
import { guarded, reply } from "@/lib/insightViewer/route";
import { isUuid, viewerContents } from "@/lib/insightViewer/server";

// 인사이트 열람자용 CC 1명의 게시물. GET ?creatorId=…
export const dynamic = "force-dynamic";
export const GET = (req: NextRequest) => guarded(req, async ({ admin }, q) => {
  const id = q.get("creatorId");
  return isUuid(id) ? reply({ contents: await viewerContents(admin, id) }) : reply({ error: "bad request" }, 400);
});
