import type { SupabaseClient } from "@supabase/supabase-js";
import { displayId } from "@/lib/roles";
import type { FeedbackAttachment, FeedbackDoc } from "./types";

// 서버 전용: CC 피드백 읽기·저장 (운영진·열람자 공용, 요청서 ⑧-4)
type Row = { id: string; body: string | null; attachments: unknown; updated_at: string | null; updated_by?: string | null };
type Who = { userId: string; isAdmin: boolean };
export const MAX_BODY = 20000, MAX_ATTACHMENTS = 50;

const noUpdatedBy = (e: { message: string } | null) => !!e && /updated_by/.test(e.message); // SQL 실행 전: 칸이 없음
const list = (v: unknown): FeedbackAttachment[] => (Array.isArray(v) ? v.filter((a) => typeof a?.url === "string").map((a) => ({ url: a.url, name: String(a.name ?? "") })) : []);

async function readRow(admin: SupabaseClient, creatorId: string, month: string): Promise<Row | null> {
  const get = (cols: string) => admin.from("creator_feedback").select(cols).eq("creator_id", creatorId).eq("year_month", month).maybeSingle();
  let r = await get("id, body, attachments, updated_at, updated_by");
  if (noUpdatedBy(r.error)) r = await get("id, body, attachments, updated_at");
  if (r.error) throw new Error(r.error.message);
  return r.data as unknown as Row | null;
}
async function savedByName(admin: SupabaseClient, id: string | null | undefined, isAdmin: boolean): Promise<string | null> {
  if (!id) return null;
  const { data: p } = await admin.from("profiles").select("display_name, email, role").eq("id", id).maybeSingle();
  if (!p) return null;
  // 표시 이름이 없을 때: 운영진에게는 로그인 아이디, 열람자에게는 메일의 일부도 보내지 않고 구분만
  return p.display_name || (isAdmin && displayId(p.email).split("@")[0]) || (p.role === "admin" ? "운영진" : "ah!channel");
}
async function toDoc(admin: SupabaseClient, r: Row | null, who: Who): Promise<FeedbackDoc> {
  return { body: r?.body ?? "", attachments: list(r?.attachments), version: r ? r.updated_at ?? "" : null, savedAt: r?.updated_at ?? null, savedBy: await savedByName(admin, r?.updated_by, who.isAdmin) };
}
export const readFeedback = async (admin: SupabaseClient, creatorId: string, month: string, who: Who) => toDoc(admin, await readRow(admin, creatorId, month), who);

export type SaveInput = { creatorId: string; month: string; body: string; attachments: FeedbackAttachment[]; version: string | null };
export type SaveResult = { kind: "saved" | "conflict"; doc: FeedbackDoc } | { kind: "bad"; error: string };
export async function writeFeedback(admin: SupabaseClient, input: SaveInput, who: Who): Promise<SaveResult> {
  const cur = await readRow(admin, input.creatorId, input.month);
  if ((cur ? cur.updated_at ?? "" : null) !== input.version) return { kind: "conflict", doc: await toDoc(admin, cur, who) };
  // 첨부 링크는 「이미 저장돼 있던 것」 또는 「피드백 이미지 폴더에 올린 것」만. 다른 주소를 끼워 넣지 못하게
  const known = new Set(list(cur?.attachments).map((a) => a.url)), folder = admin.storage.from("attachments").getPublicUrl("feedback/").data.publicUrl;
  const ok = (u: string) => known.has(u) || (u.startsWith(folder) && /^[A-Za-z0-9._-]+$/.test(u.slice(folder.length)));
  if (!input.attachments.every((a) => ok(a.url))) return { kind: "bad", error: "첨부할 수 없는 주소예요" };

  const base = { body: input.body, attachments: input.attachments, updated_at: new Date().toISOString() };
  const put = (row: Record<string, unknown>) => {
    if (!cur) return admin.from("creator_feedback").insert({ creator_id: input.creatorId, year_month: input.month, ...row }).select("id");
    // 읽은 뒤 저장하기 직전에 바뀐 경우까지 막음: 저장 시각이 그대로인 행만 고침
    const q = admin.from("creator_feedback").update(row).eq("id", cur.id);
    return (cur.updated_at == null ? q.is("updated_at", null) : q.eq("updated_at", cur.updated_at)).select("id");
  };
  let w = await put({ ...base, updated_by: who.userId });
  if (noUpdatedBy(w.error)) w = await put(base);
  const taken = w.error?.code === "23505"; // 같은 칸을 동시에 처음 저장
  if (w.error && !taken) throw new Error(w.error.message);
  const doc = await readFeedback(admin, input.creatorId, input.month, who);
  return { kind: taken || !w.data?.length ? "conflict" : "saved", doc };
}

/** 파일 앞부분으로 실제 이미지 형식을 확인 (이름·브라우저가 알려 준 형식은 믿지 않음). SVG는 받지 않음 */
export function imageType(b: Uint8Array): { ext: string; type: string } | null {
  const s = String.fromCharCode(...b.slice(0, 12));
  if (s.startsWith("\x89PNG\r\n\x1a\n")) return { ext: "png", type: "image/png" };
  if (s.startsWith("\xff\xd8\xff")) return { ext: "jpg", type: "image/jpeg" };
  if (/^GIF8[79]a/.test(s)) return { ext: "gif", type: "image/gif" };
  if (s.startsWith("RIFF") && s.slice(8, 12) === "WEBP") return { ext: "webp", type: "image/webp" };
  return null;
}
