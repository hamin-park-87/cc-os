import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReelRaw } from "@/lib/ingest/provider";
import { isoTime } from "./rules";

// 수집 공용 도우미. 실제 수집 순서·주기는 ./collect.ts (매일 자동 작업 + 수동 동기화).

// 수집한 게시물 → contents 반영 (CC별 연동 동기화 + 회사 계정 공개 데이터 수집 공용).
// 규칙: 이미 등록된 PR/딜(비-own) 콘텐츠는 kind·product·brand를 보존하고 미디어 칸만 갱신,
//       나머지는 개인(own) 게시물로 ig_media_id 기준 upsert. 반환: ig_media_id → content id.
// 투고일(published_at)은 달 집계·정산에 쓰이므로 「비어 있을 때만」 채움. 이미 있는 값은 고치지 않음.
//       실제 투고 시각은 posted_at 에 따로 저장 (ig_insights_v4.sql 실행 전이면 건너뜀).
// DB 오류는 errors 에 담아 돌려줌 (조용히 삼키지 않음).
const reelCode = (u?: string | null) => { const m = (u || "").match(/instagram\.com\/(?:share\/)?(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i); return m ? m[1] : ""; };
type Existing = { id: string; ig_media_id: string | null; permalink: string | null; kind: string; status?: string | null; thumbnail_url: string | null; published_at: string | null; posted_at?: string | null };

async function loadExisting(admin: SupabaseClient, creatorId: string): Promise<{ rows: Existing[]; hasPosted: boolean; error?: string }> {
  const base = "id, ig_media_id, permalink, kind, status, thumbnail_url, published_at";
  const load = async (cols: string): Promise<{ rows: Existing[]; error?: string }> => {
    const rows: Existing[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from("contents").select(cols).eq("creator_id", creatorId).order("id").range(from, from + 999);
      if (error) return { rows, error: error.message };
      rows.push(...((data ?? []) as unknown as Existing[]));
      if ((data ?? []).length < 1000) return { rows };
    }
  };
  const full = await load(base + ", posted_at");
  if (!full.error) return { rows: full.rows, hasPosted: true };
  return { ...(await load(base)), hasPosted: false };
}

export async function upsertReelsToContents(admin: SupabaseClient, creatorId: string, reels: ReelRaw[], errors: string[] = []): Promise<Map<string, string>> {
  const { rows: existing, hasPosted, error } = await loadExisting(admin, creatorId);
  if (error) { errors.push("게시물 목록: " + error); return new Map(); } // 목록을 모르면 저장하지 않음 (기존 값을 덮어쓸 수 있음)
  const byMedia = new Map(existing.filter((c) => c.ig_media_id).map((c) => [c.ig_media_id as string, c]));
  const prByCode = new Map<string, Existing>(); // permalink만 있는 비-own 콘텐츠
  for (const c of existing) if (c.kind !== "own" && c.status !== "canceled" && !c.ig_media_id) { const cd = reelCode(c.permalink); if (cd) prByCode.set(cd, c); }

  const note = (what: string, e: { message: string } | null) => { if (e) errors.push(what + ": " + e.message); };
  // 새 썸네일이 비어 있으면(공개 데이터 조회 등) 기존 썸네일 유지. 투고일은 비어 있을 때만
  const media = (r: ReelRaw, old?: Existing): Record<string, unknown> => ({
    thumbnail_url: r.thumbnailUrl || old?.thumbnail_url || "", video_status: "ready",
    ...(old?.published_at ? {} : { published_at: r.publishedAt || null }),
    ...(hasPosted ? { posted_at: isoTime(r.timestamp) ?? old?.posted_at ?? null } : {}),
  });
  const own = (r: ReelRaw) => ({
    creator_id: creatorId, ig_media_id: r.igMediaId, permalink: r.permalink, caption: r.caption,
    product: (r.caption || "인스타 콘텐츠").split("\n")[0].slice(0, 60), kind: "own", status: "uploaded", match_source: "auto",
  });
  // 한 번에 저장하려면 칸 구성이 같아야 하므로 새 글(투고일 채움) / 투고일이 이미 있는 글(건드리지 않음)로 나눔
  const fresh: Record<string, unknown>[] = [], dated: Record<string, unknown>[] = [];
  for (const r of reels) {
    const code = reelCode(r.permalink);
    const old = byMedia.get(r.igMediaId);
    const pr = code ? prByCode.get(code) : undefined;
    if (old) {
      // 일반 투고가 먼저 저장된 게시물은 여기서 연결하지 않음 (ig_media_id 중복 금지) → DB 함수 ccos_merge_ig_duplicates 가 합침
      if (pr && old.kind === "own") errors.push("PR 카드 " + pr.id + " 와 같은 게시물이 일반 투고 " + old.id + " 로 저장돼 있음 (합치기 대기)");
      if (old.kind === "own") (old.published_at ? dated : fresh).push({ ...own(r), ...media(r, old) });
      else note("PR 게시물 갱신 " + old.id, (await admin.from("contents").update(media(r, old)).eq("id", old.id)).error);
    } else if (pr) {
      // PR 카드에 릴스 연결(미디어 칸만) — kind/product/brand 보존
      note("PR 카드 연결 " + pr.id, (await admin.from("contents").update({ ig_media_id: r.igMediaId, status: "uploaded", ...media(r, pr) }).eq("id", pr.id)).error);
      prByCode.delete(code);
    } else fresh.push({ ...own(r), ...media(r) });
  }
  for (const rows of [fresh, dated]) if (rows.length) note("일반 투고 저장", (await admin.from("contents").upsert(rows, { onConflict: "ig_media_id" })).error);

  const after = await loadExisting(admin, creatorId);
  if (after.error) errors.push("게시물 목록: " + after.error);
  return new Map(after.rows.filter((c) => c.ig_media_id).map((c) => [c.ig_media_id as string, c.id]));
}

// IG follower_demographics(breakdown=age,gender) → { female:%, unknown:%, ages:[[bucket,%],...] }
// female = 여성 ÷ (여성 + 남성). 성별 미확인(U)이 절반을 넘으므로 전체로 나누면 실제보다 훨씬 낮게 나옴 → unknown(전체 중 미확인 %)을 따로 돌려줌.
// 성별이 확인된 사람이 없으면 female=null. 파싱 불가 시 null 반환.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseAudience(data: any): { female: number | null; unknown: number | null; ages: [string, number][] } | null {
  const bd = data?.[0]?.total_value?.breakdowns?.[0];
  const results = bd?.results;
  if (!Array.isArray(results) || !results.length) return null;
  const keys: string[] = bd.dimension_keys || ["age", "gender"];
  const ageIdx = keys.indexOf("age"), genderIdx = keys.indexOf("gender");
  const bucketOf = (a: string) => {
    if (!a) return "45+";
    if (a.startsWith("13")) return "13–17";
    if (a.startsWith("18")) return "18–24";
    if (a.startsWith("25")) return "25–34";
    if (a.startsWith("35")) return "35–44";
    return "45+";
  };
  const buckets: Record<string, number> = { "13–17": 0, "18–24": 0, "25–34": 0, "35–44": 0, "45+": 0 };
  let total = 0, female = 0, male = 0;
  for (const r of results) {
    const v = Number(r.value) || 0; total += v;
    const dv: string[] = r.dimension_values || [];
    if (ageIdx >= 0) buckets[bucketOf(dv[ageIdx])] += v;
    const g = genderIdx >= 0 ? (dv[genderIdx] || "").toUpperCase() : "";
    if (g === "F") female += v; else if (g === "M") male += v;
  }
  if (!total) return null;
  const ages: [string, number][] = Object.entries(buckets).map(([k, v]) => [k, Math.round(v / total * 100)]);
  const known = female + male;
  return { female: known ? Math.round(female / known * 100) : null, unknown: genderIdx >= 0 ? Math.round((total - known) / total * 100) : null, ages };
}

// 저장된 구성 1행 → 화면 값. 원본(raw)이 있으면 원본으로 다시 계산 → 데이터 정리 SQL 실행 전에도 맞는 값이 나옴.
export type AudienceView = { female: number | null; unknown: number | null; ages: [string, number][]; countries: [string, number][]; cities: [string, number][] };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function audienceFromRow(row: any): AudienceView {
  const p = row?.raw ? parseAudience(row.raw) : null;
  return {
    female: p ? p.female : row?.female_pct ?? null, unknown: p ? p.unknown : row?.gender_unknown_pct ?? null,
    ages: p?.ages ?? row?.ages ?? [], countries: row?.countries ?? [], cities: row?.cities ?? [],
  };
}

// 단일 차원(country/city) breakdown → 상위 N개 [[값, %], ...]
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseTopBreakdown(data: any, limit = 6): [string, number][] {
  const results = data?.[0]?.total_value?.breakdowns?.[0]?.results;
  if (!Array.isArray(results) || !results.length) return [];
  let total = 0; const map: Record<string, number> = {};
  for (const r of results) { const v = Number(r.value) || 0; total += v; const k = (r.dimension_values || [])[0]; if (k) map[k] = (map[k] || 0) + v; }
  if (!total) return [];
  return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([k, v]) => [k, Math.round(v / total * 100)]);
}
