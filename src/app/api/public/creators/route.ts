import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { isContractEnded } from "@/lib/creatorState";
import { latestMetrics } from "@/lib/insights/latest";
import { pages } from "@/lib/insights/load";

// 공개(로그인 불필요) 크리에이터 리스트 — PII 완전 제외, 공개용 프로필 + 성과 요약만.
// 런타임에 서비스롤로 조회 (빌드 프리렌더 방지). 응답은 CDN에서 5분 캐시.
export const dynamic = "force-dynamic";

export async function GET() {
  try { return NextResponse.json({ creators: await lineup() }, { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600" } }); }
  catch (e) { // 읽지 못한 것을 「0건」으로 답하지 않음. 캐시에도 남기지 않아서 다음 방문 때 바로 다시 읽음
    console.error("[공개 크리에이터]", (e as Error).message);
    return NextResponse.json({ error: "크리에이터를 불러오지 못했습니다" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

async function lineup() {
  const admin = getAdminClient();
  const [all, posts] = await Promise.all([
    admin.from("creators").select("id, code, name, name_en, handle, photo_url, followers, category, tone, intro, sns, status, contract_state").eq("status", "active"),
    pages((from, to) => admin.from("contents").select("id, creator_id, status, kind").eq("status", "uploaded").order("id").range(from, to)), // 한 번에 1,000줄까지만 오므로 끝까지 나눠 읽음
  ]);
  if (all.error) throw new Error(all.error.message);
  if (posts.error) throw new Error(posts.error);

  // 계약이 끝난 CC는 보여 주지 않음 (계약 상태가 비어 있으면 보여 줌)
  const creators = all.data.filter((c) => !isContractEnded({ contractState: c.contract_state })), shown = new Set<unknown>(creators.map((c) => c.id));
  const contents = posts.rows.filter((c) => c.kind !== "deal" && shown.has(c.creator_id)); // 외부 PR은 공개 미디어킷에서 제외(개인/전략 브랜드 위주)
  const latest = await latestMetrics(admin, contents.map((c) => String(c.id))); // 콘텐츠별 최신 지표. 값이 없는 항목은 빠져서 오므로 0으로 바꿔서 더함
  // 크리에이터별 집계
  const agg = new Map<unknown, { uploads: number; views: number; engSum: number; engN: number }>();
  for (const c of contents) {
    const a = agg.get(c.creator_id) ?? { uploads: 0, views: 0, engSum: 0, engN: 0 };
    a.uploads++;
    const m = latest.get(String(c.id)) ?? {}, views = Number(m.views ?? 0);
    if (views > 0) { a.views += views; a.engSum += (Number(m.likes ?? 0) + Number(m.comments ?? 0) + Number(m.saved ?? 0) + Number(m.shares ?? 0)) / views * 100; a.engN++; }
    agg.set(c.creator_id, a);
  }

  const rows = creators.map((c) => {
    const a = agg.get(c.id) ?? { uploads: 0, views: 0, engSum: 0, engN: 0 };
    return {
      code: c.code ?? null, name: c.name, nameEn: c.name_en ?? null, handle: c.handle ?? null,
      photoUrl: c.photo_url ?? null, followers: c.followers ?? 0, category: c.category ?? null,
      tone: c.tone ?? null, intro: c.intro ?? null, sns: c.sns ?? {},
      uploads: a.uploads, totalViews: a.views, avgEng: a.engN ? +(a.engSum / a.engN).toFixed(1) : null,
    };
  });
  // 번호순 정렬
  rows.sort((x, y) => {
    const nx = x.code?.match(/\d+/), ny = y.code?.match(/\d+/);
    return (nx ? +nx[0] : 9999) - (ny ? +ny[0] : 9999) || x.name.localeCompare(y.name);
  });
  return rows;
}
