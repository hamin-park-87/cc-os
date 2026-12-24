import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { isDisabledUser, DISABLED_MSG } from "@/lib/auth/active";
import { addDays, followerPoints, isMergedOwn, pointAt } from "@/lib/ig/rules";
import { audienceFromRow } from "@/lib/ig/sync";
import { latestMetrics } from "@/lib/insights/latest";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ah!channel 미디어(자체 인스타그램) 분석 — 홈/오디언스/콘텐츠.
// ah!channel 미디어 엔티티(creators.is_media=true or name='ah!channel')의 IG 스냅샷 집계.
// 인증: 로그인 세션 Bearer → 역할 ahchannel/admin.
async function auth(req: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const token = req.headers.get("authorization")?.replace("Bearer ", "");
  if (!token) return { error: "로그인 필요", status: 401 as const };
  const { data: { user } } = await createClient(url, anonKey).auth.getUser(token);
  if (!user) return { error: "인증 실패", status: 401 as const };

  if (await isDisabledUser(user.id)) return { error: DISABLED_MSG, status: 403 as const };
  const admin = getAdminClient();
  const { data: prof } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (prof?.role !== "ahchannel" && prof?.role !== "admin") return { error: "권한 없음", status: 403 as const };
  return { admin };
}

const EMPTY = {
  connected: false, name: "ah!channel", handle: null as string | null,
  kpi: { followers: null as number | null, impressions: null as number | null, reach: null as number | null, newFollowers: null as number | null, contentCount: 0 },
  followerSeries: [] as { date: string; followers: number }[],
  weeklyGrowth: [] as { week: string; delta: number; pct: number }[],
  audience: audienceFromRow(null),
  contents: [] as unknown[],
};

export async function GET(req: NextRequest) {
  const a = await auth(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { admin } = a;

  // ah!channel 미디어 엔티티 찾기
  const { data: media } = await admin.from("creators").select("id, name, handle").ilike("name", "ah!channel").maybeSingle();
  if (!media) return NextResponse.json(EMPTY, { headers: { "Cache-Control": "no-store" } });
  const cid = media.id;

  // IG 연결 여부
  const { data: acct } = await admin.from("ig_accounts").select("creator_id").eq("creator_id", cid).maybeSingle();

  // 팔로워 추이
  const { data: snaps } = await admin.from("creator_account_snapshots").select("date, followers").eq("creator_id", cid).order("date", { ascending: true });
  const followerSeries = followerPoints(snaps ?? []); // 팔로워가 빈 행(월간 성과)은 0명이 아니라 기록 없음
  const followers = followerSeries.at(-1)?.followers ?? null;

  // 주간 성장: 최신 기록일부터 7일씩 거슬러 비교. 7일 전 기록(없으면 최대 2일 더 이전)이 없는 주는 계산하지 않음
  const at = (d: string) => pointAt(followerSeries, d);
  const weeklyGrowth: { week: string; delta: number; pct: number }[] = [];
  if (followerSeries.length) for (let i = 0, d = followerSeries.at(-1)!.date; i < 13; i++, d = addDays(d, -7)) {
    const cur = at(d), prev = at(addDays(d, -7));
    if (cur && prev) weeklyGrowth.push({ week: d, delta: cur.followers - prev.followers, pct: +((cur.followers - prev.followers) / prev.followers * 100).toFixed(1) });
  }

  // 오디언스(최신)
  const { data: aud } = await admin.from("audience_snapshots").select("female_pct, ages, countries, cities, raw").eq("creator_id", cid).order("date", { ascending: false }).limit(1).maybeSingle();
  const audience = audienceFromRow(aud);

  // 콘텐츠 + 최신 지표 (PR 카드와 합쳐진 일반 투고 제외)
  const { data: rows } = await admin.from("contents").select("id, permalink, thumbnail_url, product, published_at, kind, status").eq("creator_id", cid).order("published_at", { ascending: false }).range(0, 999);
  const cts = (rows ?? []).filter((c) => !isMergedOwn(c));
  const metrics = await latestMetrics(admin, cts.map((c) => c.id));
  const contents = cts.map((c) => {
    const m = metrics.get(c.id) ?? {};
    return { id: c.id, caption: c.product || "", permalink: c.permalink, thumbnailUrl: c.thumbnail_url, publishedAt: c.published_at,
      views: m.views ?? null, likes: m.likes ?? null, comments: m.comments ?? null, saved: m.saved ?? null, shares: m.shares ?? null, reach: m.reach ?? null };
  });
  const sum = (k: "views" | "reach") => contents.some((c) => c[k] != null) ? contents.reduce((s, c) => s + (c[k] ?? 0), 0) : null;
  const impressions = sum("views"), reach = sum("reach");

  return NextResponse.json({
    connected: !!acct, name: media.name, handle: media.handle,
    kpi: { followers, impressions, reach, newFollowers: weeklyGrowth[0]?.week === followerSeries.at(-1)?.date ? weeklyGrowth[0]?.delta ?? null : null, contentCount: contents.length },
    followerSeries, weeklyGrowth, audience, contents,
  }, { headers: { "Cache-Control": "no-store" } });
}
