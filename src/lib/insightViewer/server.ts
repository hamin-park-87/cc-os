import type { SupabaseClient } from "@supabase/supabase-js";
import { isMergedOwn } from "@/lib/ig/rules";
import { latestMetrics } from "@/lib/insights/latest";
import { pages } from "@/lib/insights/load";
import type { ViewerContent, ViewerCreator, ViewerOrient } from "./types";

// 서버 전용: 열람자에게 보낼 자료. DB에서도 필요한 칸만 읽고, 보낼 때도 칸을 하나씩 적음 (행을 통째로 보내지 않음)
export const isUuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
export const isMonth = (s: unknown): s is string => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const str = (v: unknown) => (v == null || v === "" ? null : String(v));

async function all(make: Parameters<typeof pages>[0]) {
  const { rows, error } = await pages(make);
  if (error) throw new Error(error);
  return rows;
}

/** CC 목록 (활동 등록된 CC만, ah!channel 같은 미디어 계정 제외) */
export async function viewerCreators(admin: SupabaseClient): Promise<ViewerCreator[]> {
  const rows = await all((a, b) => admin.from("creators").select("id, code, name, handle, followers, status, dormant, contract_state, contract_ended_on, contract_end, category").eq("status", "active").order("id").range(a, b));
  return rows.filter((r) => r.category !== "media").map((r): ViewerCreator => {
    const ended = r.contract_state === "ended";
    return {
      id: String(r.id), code: str(r.code), name: String(r.name), handle: str(r.handle), followers: Number(r.followers ?? 0),
      status: r.status as ViewerCreator["status"], dormant: !!r.dormant, contractState: ended ? "ended" : "active",
      contractEndedOn: ended ? str(r.contract_ended_on ?? r.contract_end) : null, // 계약이 끝난 CC만. 진행 중인 계약의 만료일은 보내지 않음
    };
  });
}

/** CC 1명의 게시물 (콘텐츠 아카이브용) */
export async function viewerContents(admin: SupabaseClient, creatorId: string): Promise<ViewerContent[]> {
  const [rows, brands] = await Promise.all([
    all((a, b) => admin.from("contents").select("id, product, client, brand_id, kind, status, video_status, planned_date, published_at, permalink, thumbnail_url, caption").eq("creator_id", creatorId).order("id").range(a, b)),
    all((a, b) => admin.from("brands").select("id, name").order("id").range(a, b)),
  ]);
  const list = rows.filter((r) => !isMergedOwn(r as { kind?: string; status?: string }));
  const brand = new Map(brands.map((b) => [b.id, String(b.name)])), metrics = await latestMetrics(admin, list.map((r) => String(r.id)));
  return list.map((r): ViewerContent => {
    const m = metrics.get(String(r.id)) ?? {};
    return {
      id: String(r.id), product: String(r.product ?? ""), brandName: str(r.client) ?? brand.get(r.brand_id) ?? "",
      kind: r.kind as ViewerContent["kind"], status: r.status as ViewerContent["status"], videoStatus: (r.video_status ?? "none") as ViewerContent["videoStatus"],
      plannedDate: str(r.planned_date), publishedAt: str(r.published_at)?.slice(0, 10) ?? null, permalink: str(r.permalink), thumbnailUrl: str(r.thumbnail_url), caption: String(r.caption ?? ""),
      views: m.views ?? 0, reach: m.reach ?? 0, likes: m.likes ?? 0, comments: m.comments ?? 0, saves: m.saved ?? 0, shares: m.shares ?? 0, watch: m.avg_watch_time ?? null,
    };
  });
}

/** 그 달의 오리엔시트 중 이 CC 본인에게 이미 보이는 것만 (DB 규칙 orient_read와 같은 기준: 배정 또는 콘텐츠가 있는 브랜드) */
export async function viewerOrient(admin: SupabaseClient, creatorId: string, month: string): Promise<ViewerOrient[]> {
  const brandIds = (table: string) => all((a, b) => admin.from(table).select("id, brand_id").eq("creator_id", creatorId).order("id").range(a, b));
  const [asg, cont, sheets, brands] = await Promise.all([
    brandIds("assignments"), brandIds("contents"),
    all((a, b) => admin.from("orient_sheets").select("brand_id, title, description, file_url").eq("year_month", month).order("created_at", { ascending: false }).range(a, b)),
    all((a, b) => admin.from("brands").select("id, name").order("id").range(a, b)),
  ]);
  const mine = new Set([...asg, ...cont].map((r) => r.brand_id).filter(Boolean)), brand = new Map(brands.map((b) => [b.id, String(b.name)]));
  return sheets.filter((s) => mine.has(s.brand_id)).map((s): ViewerOrient => ({ brandName: brand.get(s.brand_id) ?? "—", title: String(s.title ?? ""), description: str(s.description), fileUrl: str(s.file_url) }));
}
