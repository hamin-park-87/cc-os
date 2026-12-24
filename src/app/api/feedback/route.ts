import type { NextRequest } from "next/server";
import { MAX_ATTACHMENTS, MAX_BODY, readFeedback, writeFeedback } from "@/lib/feedback/server";
import type { FeedbackAttachment } from "@/lib/feedback/types";
import { guarded, reply } from "@/lib/insightViewer/route";
import { isMonth, isUuid } from "@/lib/insightViewer/server";

// CC 피드백 (운영진·인사이트 열람자)
// GET  ?creatorId=…&month=YYYY-MM → { doc }
// POST { creatorId, month, body, attachments, version } → { doc } / 내가 연 뒤 다른 사람이 저장했으면 409 { error, doc: 지금 저장된 내용 }
export const dynamic = "force-dynamic";

export const GET = (req: NextRequest) => guarded(req, async ({ admin, user, isAdmin }, q) => {
  const id = q.get("creatorId"), month = q.get("month");
  if (!isUuid(id) || !isMonth(month)) return reply({ error: "bad request" }, 400);
  return reply({ doc: await readFeedback(admin, id, month, { userId: user.id, isAdmin }) });
});

const isAtt = (a: unknown): a is FeedbackAttachment => typeof (a as FeedbackAttachment)?.url === "string" && typeof (a as FeedbackAttachment)?.name === "string";
export const POST = (req: NextRequest) => guarded(req, async ({ admin, user, isAdmin }) => {
  const b = await req.json().catch(() => null);
  const atts: unknown = b?.attachments, version: unknown = b?.version;
  if (!isUuid(b?.creatorId) || !isMonth(b?.month) || typeof b?.body !== "string" || !Array.isArray(atts) || !atts.every(isAtt) || !(version === null || typeof version === "string")) return reply({ error: "bad request" }, 400);
  if (b.body.length > MAX_BODY || atts.length > MAX_ATTACHMENTS) return reply({ error: "글이나 첨부가 너무 많아요" }, 400);
  const r = await writeFeedback(admin, { creatorId: b.creatorId, month: b.month, body: b.body, attachments: atts.map((a) => ({ url: a.url, name: a.name.slice(0, 200) })), version }, { userId: user.id, isAdmin });
  if (r.kind === "bad") return reply({ error: r.error }, 400);
  return r.kind === "saved" ? reply({ doc: r.doc }) : reply({ error: "다른 사람이 먼저 저장했어요. 내용을 확인해 주세요", doc: r.doc }, 409);
});
