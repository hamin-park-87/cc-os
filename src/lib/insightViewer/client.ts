"use client";
// 인사이트 열람자·CC 피드백 — 브라우저 쪽 호출. 실제 DB 모드에서는 모두 서버 API를 거침 (서버가 권한을 확인하고 필요한 칸만 보냄).
// 내 PC 연습용(예시 데이터) 모드에서는 예시로 화면만 보여 줌 (저장해도 새로고침하면 사라짐).
import { useEffect, useState } from "react";
import { getSupabase } from "@/lib/supabase/client";
import { getOrientSheets, isDb } from "@/lib/data/writes";
import { seed } from "@/lib/data";
import { MAX_IMAGE_BYTES, type FeedbackAttachment, type FeedbackDoc } from "@/lib/feedback/types";
import type { Content, Creator } from "@/lib/types";
import type { ViewerContent, ViewerCreator, ViewerOrient } from "./types";

async function call(path: string, body?: unknown): Promise<{ status: number; ok: boolean; j: Record<string, unknown> }> {
  const { data: { session } } = await getSupabase().auth.getSession();
  const form = body instanceof FormData;
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST", cache: "no-store",
    headers: { Authorization: `Bearer ${session?.access_token ?? ""}`, ...(body === undefined || form ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  });
  return { status: res.status, ok: res.ok, j: await res.json().catch(() => ({})) };
}
async function must(path: string, body?: unknown) {
  const r = await call(path, body);
  if (!r.ok) throw new Error(String(r.j.error ?? r.status));
  return r.j;
}

/** 열람자면 CC 목록, 아니면 null (메뉴를 만들지 않음) */
export async function getViewerCreators(): Promise<Creator[] | null> {
  if (!isDb()) return seed.creators.filter((c) => c.status === "active");
  try {
    const { creators } = await must("/api/insight-viewer/creators") as { creators: ViewerCreator[] };
    return creators.map((c): Creator => ({ ...c, handle: c.handle ?? undefined, aliases: [], sns: {}, rates: { reels: 0, secondary: 0, offline: 0, etc: 0 } })); // 단가는 받지 않음(화면 타입을 맞추는 빈 값)
  } catch { return null; }
}
/** CC 1명의 게시물 (id가 없으면 받지 않음). null = 불러오는 중 */
export function useViewerContents(c: Creator | undefined, on: boolean): { list: Content[] | null; err: string } {
  const [st, setSt] = useState<{ id: string; list: Content[] | null; err: string }>({ id: "", list: null, err: "" });
  const id = on ? c?.id : undefined, name = c?.name ?? "";
  useEffect(() => {
    if (!id) return;
    let off = false;
    const load = async (): Promise<Content[]> => {
      if (!isDb()) return seed.contents.filter((x) => x.creatorName === name);
      const { contents } = await must(`/api/insight-viewer/contents?creatorId=${id}`) as { contents: ViewerContent[] };
      return contents.map((x): Content => ({ ...x, creatorId: id, creatorName: name, plannedDate: x.plannedDate ?? undefined, permalink: x.permalink ?? undefined, thumbnailUrl: x.thumbnailUrl ?? undefined, watch: x.watch ?? undefined, sched: {} }));
    };
    load().then((list) => { if (!off) setSt({ id, list, err: "" }); }, (e) => { if (!off) setSt({ id, list: null, err: (e as Error).message }); });
    return () => { off = true; };
  }, [id, name]);
  return st.id === id ? st : { list: null, err: "" }; // 다른 CC의 이전 목록은 보여 주지 않음
}
export async function getViewerOrient(creatorId: string, month: string): Promise<ViewerOrient[]> {
  if (!isDb()) return (await getOrientSheets()).filter((o) => o.yearMonth === month).map((o) => ({ brandName: o.brandName, title: o.title, description: o.description ?? null, fileUrl: o.fileUrl ?? null }));
  return (await must(`/api/insight-viewer/orient?creatorId=${creatorId}&month=${month}`) as { sheets: ViewerOrient[] }).sheets;
}

// ── CC 피드백 (운영진·열람자 공용) ──
const demo = new Map<string, FeedbackDoc>();
export async function getFeedbackDoc(creatorId: string, month: string): Promise<FeedbackDoc> {
  if (!isDb()) return demo.get(creatorId + month) ?? { body: "", attachments: [], version: null, savedAt: null, savedBy: null };
  return (await must(`/api/feedback?creatorId=${creatorId}&month=${month}`) as { doc: FeedbackDoc }).doc;
}
/** conflict: 내가 연 뒤 다른 사람이 저장함 → 저장하지 않았고, doc은 지금 저장된 내용 */
export async function saveFeedbackDoc(v: { creatorId: string; month: string; body: string; attachments: FeedbackAttachment[]; version: string | null }): Promise<{ conflict: boolean; doc: FeedbackDoc }> {
  if (!isDb()) {
    const now = new Date().toISOString(), doc = { body: v.body, attachments: v.attachments, version: now, savedAt: now, savedBy: "예시" };
    demo.set(v.creatorId + v.month, doc); return { conflict: false, doc };
  }
  const r = await call("/api/feedback", v), doc = r.j.doc as FeedbackDoc | undefined;
  if (doc && (r.ok || r.status === 409)) return { conflict: !r.ok, doc };
  throw new Error(String(r.j.error ?? r.status));
}
/** 서버가 받을 수 있는 크기(4MB)를 넘는 사진은 브라우저에서 줄여서 보냄 */
async function shrink(file: File): Promise<File> {
  if (file.size <= MAX_IMAGE_BYTES) return file;
  try {
    const img = await createImageBitmap(file), k = Math.min(1, 2400 / Math.max(img.width, img.height)), cv = document.createElement("canvas");
    cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
    cv.getContext("2d")!.drawImage(img, 0, 0, cv.width, cv.height);
    const blob = await new Promise<Blob | null>((ok) => cv.toBlob(ok, "image/jpeg", 0.85));
    return blob ? new File([blob], "image.jpg", { type: "image/jpeg" }) : file;
  } catch { return file; } // 못 줄이면 그대로 보내고 서버가 이유를 알려 줌
}
export async function uploadFeedbackImage(file: File): Promise<string> {
  if (!isDb()) return URL.createObjectURL(file);
  const small = await shrink(file);
  if (small.size > MAX_IMAGE_BYTES) throw new Error("이미지가 너무 커요 (최대 4MB)");
  const fd = new FormData(); fd.append("file", small);
  return (await must("/api/feedback/image", fd) as { url: string }).url;
}
