import type { SupabaseClient } from "@supabase/supabase-js";
import { metaProvider, fetchProfile } from "@/lib/ingest/meta";
import type { ReelRaw } from "@/lib/ingest/provider";
import { recordSuccess, recordFailure } from "@/lib/ig/health";

// 크리에이터 1명 동기화 (수동 버튼 + 크론 공용). admin = service_role 클라이언트.
// opts.maxMetrics: 인사이트를 조회할 최근 콘텐츠 수 (크론은 작게 → 타임아웃 방지)
export async function syncCreatorData(admin: SupabaseClient, creatorId: string, opts: { maxMetrics?: number } = {}) {
  const maxMetrics = opts.maxMetrics ?? 300;
  const { data: acct } = await admin.from("ig_accounts").select("ig_user_id, token").eq("creator_id", creatorId).maybeSingle();
  if (!acct?.token) throw new Error("연동된 인스타 계정이 없습니다");
  const igToken = acct.token as string;
  // 실패 기록용 (새 칸이 없으면 null → 기본값으로 처리)
  const { data: acctMeta } = await admin.from("ig_accounts").select("expires_at, fail_count, last_error_at").eq("creator_id", creatorId).maybeSingle();
  const provider = metaProvider(igToken);
  const today = new Date().toISOString().slice(0, 10);
  try {
    // 프로필 → 팔로워 + 계정 스냅샷
    const profile = await fetchProfile(igToken);
    const followers = profile.followers_count ?? 0;
    await admin.from("creators").update({ followers }).eq("id", creatorId);
    await admin.from("creator_account_snapshots").upsert(
      { creator_id: creatorId, date: today, followers }, { onConflict: "creator_id,date" });
    // 동기화 시각을 조기에 기록 (이후 미디어 루프가 느려도/중단돼도 최신화 반영)
    await recordSuccess(admin, creatorId, { last_synced_at: new Date().toISOString() });

    // 미디어 수집
    const reels = await provider.fetchRecentReels(acct.ig_user_id ?? "");
    const idByMedia = await upsertReelsToContents(admin, creatorId, reels);
    // 최근 maxMetrics건만 인사이트 조회 (느린 부분 제한)
    let metricCount = 0;
    for (let i = 0; i < Math.min(reels.length, maxMetrics); i++) {
      const r = reels[i]; const cid = idByMedia.get(r.igMediaId);
      if (!cid) continue;
      try {
        const m = await provider.fetchContentMetrics(r.igMediaId);
        await admin.from("content_metric_snapshots").upsert({
          content_id: cid, captured_at: `${today}T00:00:00Z`,
          views: m.views, reach: m.reach, likes: m.likes, comments: m.comments, saved: m.saved, shares: m.shares,
        }, { onConflict: "content_id,captured_at" });
        metricCount++;
      } catch { /* 인사이트 미지원 미디어 건너뜀 */ }
    }
    // 오디언스(성별·연령) 수집 — IG follower_demographics. 미지원 계정이면 조용히 건너뜀.
    try {
      const aud = await provider.fetchAudience(acct.ig_user_id ?? "");
      const parsed = parseAudience(aud.genderAge);
      const countries = parseTopBreakdown(aud.country);
      const cities = parseTopBreakdown(aud.city);
      if (parsed || countries.length || cities.length) await admin.from("audience_snapshots").upsert(
        { creator_id: creatorId, date: today, female_pct: parsed?.female ?? null, ages: parsed?.ages ?? null, countries, cities, raw: aud.genderAge },
        { onConflict: "creator_id,date" });
    } catch { /* 데모그래픽 미지원 계정 */ }

    return { followers, contents: reels.length, metrics: metricCount };
  } catch (e) {
    // 토큰 무효(190 계열)일 때만 끊김 처리. 그 외는 일시 오류로 기록(연속 실패 일수 +1)
    await recordFailure(admin, { creator_id: creatorId, ...(acctMeta ?? {}) }, e);
    throw e;
  }
}

// 수집한 게시물 → contents 반영 (CC별 연동 동기화 + 회사 계정 공개 데이터 수집 공용).
// 규칙: 이미 등록된 PR/딜(비-own) 콘텐츠는 kind·product·brand를 보존하고 미디어 칸만 갱신,
//       나머지는 개인(own) 게시물로 ig_media_id 기준 upsert. 반환: ig_media_id → content id.
export async function upsertReelsToContents(admin: SupabaseClient, creatorId: string, reels: ReelRaw[]): Promise<Map<string, string>> {
  // 릴스 permalink → 기존 콘텐츠(수동 등록 PR 등) 매칭용. 릴스 코드로 대조.
  const reelCode = (u?: string | null) => { const m = (u || "").match(/instagram\.com\/(?:share\/)?(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i); return m ? m[1] : ""; };
  const { data: existing } = await admin.from("contents").select("id, ig_media_id, permalink, kind, thumbnail_url").eq("creator_id", creatorId);
  // 새로 받은 썸네일이 비어 있으면(공개 데이터 조회 등) 기존 썸네일을 지우지 않고 유지
  const oldThumb = new Map((existing ?? []).filter((c) => c.ig_media_id).map((c) => [c.ig_media_id as string, (c.thumbnail_url as string) || ""]));
  const thumb = (r: ReelRaw) => r.thumbnailUrl || oldThumb.get(r.igMediaId) || "";
  // PR/딜 등 비(非)-own 콘텐츠는 kind/product/brand를 보존해야 하므로 대량 upsert에서 제외하고 미디어 필드만 갱신
  const protectedMedia = new Set<string>(); // 이미 ig_media_id가 붙은 비-own 콘텐츠
  const prByCode = new Map<string, string>(); // permalink만 있는 비-own 콘텐츠: code → content id
  for (const c of existing ?? []) {
    if (c.kind !== "own") {
      if (c.ig_media_id) protectedMedia.add(c.ig_media_id as string);
      else { const cd = reelCode(c.permalink); if (cd) prByCode.set(cd, c.id as string); }
    }
  }
  // 1) PR 콘텐츠에 릴스 연결(미디어 필드만) — kind/product/brand 보존
  const bulkOwn: Record<string, unknown>[] = [];
  for (const r of reels) {
    const cd = reelCode(r.permalink);
    const prId = (cd && prByCode.get(cd)) || null;
    if (prId) {
      await admin.from("contents").update({
        ig_media_id: r.igMediaId, thumbnail_url: thumb(r), published_at: r.publishedAt || null,
        video_status: "ready", status: "uploaded",
      }).eq("id", prId);
      protectedMedia.add(r.igMediaId); // 이후 대량 upsert에서 제외
    } else if (protectedMedia.has(r.igMediaId)) {
      // 이미 연결된 PR 콘텐츠 — 썸네일 등 미디어 필드만 갱신(kind 보존)
      await admin.from("contents").update({ thumbnail_url: thumb(r), published_at: r.publishedAt || null, video_status: "ready" }).eq("ig_media_id", r.igMediaId);
    } else {
      bulkOwn.push({
        creator_id: creatorId, ig_media_id: r.igMediaId, permalink: r.permalink, thumbnail_url: thumb(r),
        caption: r.caption, product: (r.caption || "인스타 콘텐츠").split("\n")[0].slice(0, 60),
        kind: "own", status: "uploaded", published_at: r.publishedAt || null, video_status: "ready", match_source: "auto",
      });
    }
  }
  // 2) 나머지 개인 게시물 대량 upsert (기존 방식)
  if (bulkOwn.length) await admin.from("contents").upsert(bulkOwn, { onConflict: "ig_media_id" });
  // ig_media_id → content id 매핑 (지표 저장용) — PR 콘텐츠 포함
  const { data: idRows } = await admin.from("contents").select("id, ig_media_id").eq("creator_id", creatorId).not("ig_media_id", "is", null);
  const idByMedia = new Map((idRows ?? []).map((x) => [x.ig_media_id, x.id]));
  return idByMedia as Map<string, string>;
}

// IG follower_demographics(breakdown=age,gender) → { female:%, ages:[[bucket,%],...] }
// 성별 데이터가 없으면 female=null. 파싱 불가 시 null 반환.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseAudience(data: any): { female: number | null; ages: [string, number][] } | null {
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
  let total = 0, female = 0, hasGender = false;
  for (const r of results) {
    const v = Number(r.value) || 0; total += v;
    const dv: string[] = r.dimension_values || [];
    if (ageIdx >= 0) buckets[bucketOf(dv[ageIdx])] += v;
    if (genderIdx >= 0) { hasGender = true; if ((dv[genderIdx] || "").toUpperCase() === "F") female += v; }
  }
  if (!total) return null;
  const ages: [string, number][] = Object.entries(buckets).map(([k, v]) => [k, Math.round(v / total * 100)]);
  return { female: hasGender ? Math.round(female / total * 100) : null, ages };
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
