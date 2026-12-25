import type { SupabaseClient } from "@supabase/supabase-js";
import { CONNECTED } from "./collect";
import { classifyError, errText } from "./health";
import { listMedia } from "./insights";
import { ARCHIVE_SINCE, jstDay, postedDay, scrubTokens } from "./rules";
import { isIgImage, thumbExpired } from "./thumbUrl";

// 썸네일 보관 (요청서 ⑨-3): 6/1 이후 게시물의 썸네일을 비공개 저장소에 줄여서 복사. 영상 파일은 저장하지 않음.
// 게시물 행에서는 thumb_path·thumb_checked_at 두 칸만 바꿈 (상태·투고일·링크는 고치지 않음)
export const THUMB_BUCKET = "insight-thumbs";
const LONG_SIDE = 640, MAX_BYTES = 8 * 1024 * 1024, RETRY_MS = 7 * 86400_000;
type Row = { id: string; creator_id: string; kind: string; ig_media_id: string | null; permalink: string | null; thumbnail_url: string | null; published_at: string | null; posted_at?: string | null; thumb_checked_at: string | null };
const codeOf = (u: unknown) => String(u ?? "").match(/\/(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? "";

/** 이미지 1장을 받아 줄여서 저장. 실패하면 이유(글자)를 돌려줌 */
export async function saveThumb(admin: SupabaseClient, r: Pick<Row, "id" | "creator_id">, url: string): Promise<string | null> {
  if (!isIgImage(url)) return "허용되지 않은 주소";
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!res.ok) return `이미지 응답 ${res.status}`;
    if (!/^image\//.test(res.headers.get("content-type") ?? "") || Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) return "이미지가 아니거나 너무 큼";
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) return "이미지가 아니거나 너무 큼";
    const { default: sharp } = await import("sharp");
    const jpg = await sharp(buf, { limitInputPixels: 50_000_000 }).rotate().resize({ width: LONG_SIDE, height: LONG_SIDE, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    const path = `${r.creator_id}/${r.id}.jpg`;
    const up = await admin.storage.from(THUMB_BUCKET).upload(path, jpg, { contentType: "image/jpeg", upsert: true });
    if (up.error) return "저장소: " + up.error.message;
    const w = await admin.from("contents").update({ thumb_path: path }).eq("id", r.id);
    return w.error ? "DB: " + w.error.message : null;
  } catch (e) { return scrubTokens((e as Error).name === "TimeoutError" ? "이미지 응답 없음" : "이미지 처리 실패"); }
}

/** askInstagram: 만료된 주소는 게시물 목록을 다시 받아 새 주소로 저장 (호출 한도에 걸린 날은 하지 않음) */
export async function runThumbs(admin: SupabaseClient, deadline: number, askInstagram: boolean) {
  const rows: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("contents").select("id, creator_id, kind, ig_media_id, permalink, thumbnail_url, published_at, posted_at, thumb_checked_at")
      .eq("status", "uploaded").is("thumb_path", null).gte("published_at", ARCHIVE_SINCE).order("id").range(from, from + 999);
    if (error) return { ready: false }; // insights_archive.sql 실행 전
    rows.push(...((data ?? []) as unknown as Row[]));
    if ((data ?? []).length < 1000) break;
  }
  const errors = new Map<string, number>(), left = new Map(rows.map((r) => [r.id, r]));
  let saved = 0, rateLimited = false;
  const note = (e: string) => errors.set(e, (errors.get(e) ?? 0) + 1);
  const run = async (jobs: [Row, string][]) => { // 한 번에 5장씩
    for (let i = 0; i < jobs.length && Date.now() < deadline; i += 5) await Promise.all(jobs.slice(i, i + 5).map(async ([r, url]) => {
      const err = await saveThumb(admin, r, url);
      if (err) note(err); else { saved++; left.delete(r.id); }
    }));
  };
  // ① 같은 게시물(PR 카드와 합쳐진 일반 투고)에 이미 보관한 이미지가 있으면 함께 씀
  const merged = await admin.from("contents").select("merged_into, thumb_path").not("thumb_path", "is", null).not("merged_into", "is", null);
  for (const m of (merged.data ?? []) as { merged_into: string; thumb_path: string }[]) if (left.has(m.merged_into)) {
    const w = await admin.from("contents").update({ thumb_path: m.thumb_path }).eq("id", m.merged_into);
    if (!w.error) { saved++; left.delete(m.merged_into); }
  }
  // ② 지금 주소가 살아 있는 것
  await run([...left.values()].flatMap((r) => (isIgImage(r.thumbnail_url) && !thumbExpired(r.thumbnail_url) ? [[r, r.thumbnail_url] as [Row, string]] : [])));
  // ③ 만료된 것: 연동된 CC의 게시물 목록을 다시 받아 새 주소로
  if (askInstagram && left.size && Date.now() < deadline) {
    const { data: accts } = await admin.from("ig_accounts").select("creator_id, token, status");
    for (const a of (accts ?? []) as { creator_id: string; token: string | null; status: string }[]) {
      const mine = [...left.values()].filter((r) => r.creator_id === a.creator_id && (r.ig_media_id || codeOf(r.permalink)) && (!r.thumb_checked_at || Date.now() - Date.parse(r.thumb_checked_at) > RETRY_MS));
      if (!mine.length || !a.token || !CONNECTED.includes(a.status) || Date.now() >= deadline) continue;
      try {
        const media = await listMedia(a.token, { since: mine.map((r) => postedDay(r) ?? ARCHIVE_SINCE).sort()[0], max: 3000, strict: true });
        const byId = new Map(media.map((m) => [m.igMediaId, m.thumbnailUrl])), byCode = new Map(media.map((m) => [codeOf(m.permalink), m.thumbnailUrl]));
        const url = (r: Row) => (r.ig_media_id ? byId.get(r.ig_media_id) : undefined) || byCode.get(codeOf(r.permalink)) || "";
        await run(mine.flatMap((r) => (url(r) ? [[r, url(r)] as [Row, string]] : [])));
        const failed = mine.filter((r) => left.has(r.id)).map((r) => r.id);
        if (Date.now() < deadline) for (let i = 0; i < failed.length; i += 100) await admin.from("contents").update({ thumb_checked_at: new Date().toISOString() }).in("id", failed.slice(i, i + 100)); // 삭제된 게시물 등은 매일 다시 찾지 않음
      } catch (e) {
        const k = classifyError(e);
        note(errText(k, e));
        if (k === "rate_limit") { rateLimited = true; break; }
      }
    }
  }
  return { ready: true, saved, left: left.size, rateLimited, errors: Object.fromEntries(errors), day: jstDay(new Date().toISOString()) };
}
