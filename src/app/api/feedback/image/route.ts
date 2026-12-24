import type { NextRequest } from "next/server";
import { imageType } from "@/lib/feedback/server";
import { MAX_IMAGE_BYTES } from "@/lib/feedback/types";
import { guarded, reply } from "@/lib/insightViewer/route";

// CC 피드백 이미지 업로드 (운영진·인사이트 열람자). POST multipart { file } → { url }
export const dynamic = "force-dynamic";
export const POST = (req: NextRequest) => guarded(req, async ({ admin }) => {
  const file = (await req.formData().catch(() => null))?.get("file");
  if (!(file instanceof File) || !file.size) return reply({ error: "파일이 필요해요" }, 400);
  if (file.size > MAX_IMAGE_BYTES) return reply({ error: "이미지가 너무 커요 (최대 4MB)" }, 413);
  const buf = new Uint8Array(await file.arrayBuffer()), kind = imageType(buf);
  if (!kind) return reply({ error: "PNG·JPG·WEBP·GIF 이미지만 올릴 수 있어요" }, 415);
  const path = `feedback/${Date.now()}_${crypto.randomUUID()}.${kind.ext}`, store = admin.storage.from("attachments");
  const { error } = await store.upload(path, buf, { contentType: kind.type });
  if (error) throw new Error(error.message);
  return reply({ url: store.getPublicUrl(path).data.publicUrl });
});
