import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";
import { computeScorecard, REVIEW_KEYS, type ScInput, type ScReview } from "@/lib/scorecard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// CC 평가 스코어카드 (운영진 전용). 크리에이터·브랜드 계정은 403 — 회수율 등 원가 숫자는 이 API로만 나감.
// GET ?to=YYYY-MM&period=YYYY-MM
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
async function all(admin: SupabaseClient, table: string, cols: string): Promise<{ rows: Row[]; ok: boolean }> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from(table).select(cols).range(from, from + 999);
    if (error) return { rows: out, ok: false };
    out.push(...((data ?? []) as unknown as Row[]));
    if ((data ?? []).length < 1000) break;
  }
  return { rows: out, ok: true };
}

export async function GET(req: NextRequest) {
  const a = await requireActiveAdmin(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { admin, user } = a;
  const to = /^\d{4}-\d{2}$/.test(req.nextUrl.searchParams.get("to") ?? "") ? req.nextUrl.searchParams.get("to")! : "2026-12";
  const period = req.nextUrl.searchParams.get("period") || to;

  const [cr, ct, dl, snaps, fol, acct, br, asg, qp, rv, gt] = await Promise.all([
    all(admin, "creators", "id, code, name, contract_date, monthly_quota, fixed_cost, dormant, status, category, user_id"),
    all(admin, "contents", "id, creator_id, kind, status, year_month, published_at, planned_date, brand_id, client, product, permalink, thumbnail_url, deal_id"),
    all(admin, "deals", "id, creator_id, title, brand, client, fee, share_company, dropped_at, upload_date, content_id"),
    all(admin, "content_metric_snapshots", "content_id, captured_at, views, milestone"),
    all(admin, "creator_follower_snapshots", "creator_id, date, followers, captured_at"),
    all(admin, "creator_account_snapshots", "creator_id, date, followers, reach_followers, reach_non_followers"),
    all(admin, "brands", "id, name, monthly_amount"),
    all(admin, "assignments", "brand_id, creator_id, year_month, quota"),
    all(admin, "creator_quota_periods", "creator_id, from_month, quota, note"),
    all(admin, "creator_reviews", "*"),
    all(admin, "creator_gate_events", "*"),
  ]);
  // 운영진 화면에서 제외하는 미디어 엔티티(ah!channel)는 평가 대상 아님
  const creators = cr.rows.filter((c) => c.category !== "media");
  // 비활성(로그인 차단) 계정과 연결된 CC 표시용
  const { data: disabled } = await admin.from("profiles").select("id").eq("status", "disabled");
  const disabledIds = new Set((disabled ?? []).map((p) => p.id));
  const bName = new Map(br.rows.map((b) => [b.id, b.name]));

  // 게시물별 조회수: D+7(milestone='d7') 우선, 없으면 가장 최근 값
  const views: ScInput["views"] = {};
  const latest = new Map<string, Row>();
  for (const s of snaps.rows) {
    if (s.views == null) continue;
    if (s.milestone === "d7") { views[s.content_id] = { views: s.views, d7: true }; continue; }
    const cur = latest.get(s.content_id);
    if (!cur || s.captured_at > cur.captured_at) latest.set(s.content_id, s);
  }
  for (const [id, s] of latest) if (!views[id]) views[id] = { views: s.views, d7: false };
  const asOfCandidates = [...snaps.rows.map((s) => s.captured_at), ...fol.rows.map((f) => f.captured_at)].filter(Boolean).sort();

  const followers = [
    ...fol.rows.map((f) => ({ creatorId: f.creator_id, date: String(f.date), followers: Number(f.followers ?? 0) })),
    ...acct.rows.filter((x) => x.followers != null).map((x) => ({ creatorId: x.creator_id, date: String(x.date), followers: Number(x.followers) })),
  ];
  const input: ScInput = {
    to, period,
    creators: creators.map((c) => ({ id: c.id, code: c.code, name: c.name, contractDate: c.contract_date, monthlyQuota: c.monthly_quota, fixedCost: Number(c.fixed_cost ?? 0), dormant: !!c.dormant || (c.user_id && disabledIds.has(c.user_id)), status: c.status, category: c.category })),
    quotaPeriods: qp.rows.map((q) => ({ creatorId: q.creator_id, fromMonth: q.from_month, quota: q.quota, note: q.note })),
    contents: ct.rows.map((c) => ({ id: c.id, creatorId: c.creator_id, kind: c.kind, status: c.status, yearMonth: c.year_month, publishedAt: c.published_at, plannedDate: c.planned_date, brandName: c.client ?? bName.get(c.brand_id) ?? null, product: c.product, permalink: c.permalink, thumbnailUrl: c.thumbnail_url, dealId: c.deal_id })),
    deals: dl.rows.map((d) => ({ id: d.id, creatorId: d.creator_id, title: d.title, brand: d.brand, client: d.client, fee: Number(d.fee ?? 0), shareCompany: Number(d.share_company ?? 0), droppedAt: d.dropped_at, uploadDate: d.upload_date, contentId: d.content_id })),
    views, followers,
    reach: acct.rows.filter((x) => x.reach_followers != null && x.reach_non_followers != null).map((x) => ({ creatorId: x.creator_id, date: String(x.date), reachFollowers: Number(x.reach_followers), reachNonFollowers: Number(x.reach_non_followers) })),
    brands: br.rows.map((b) => ({ name: b.name, monthlyAmount: b.monthly_amount != null ? Number(b.monthly_amount) : null })),
    assignments: asg.rows.map((x) => ({ brandName: bName.get(x.brand_id) ?? x.brand_id, creatorId: x.creator_id, yearMonth: x.year_month, quota: Number(x.quota ?? 0) })),
    reviews: rv.rows.map((r): ScReview => ({ id: r.id, creatorId: r.creator_id, period: r.period, reviewer: r.reviewer, updatedAt: r.updated_at,
      scores: Object.fromEntries(REVIEW_KEYS.map((k) => [k, r[k]])), comments: Object.fromEntries(REVIEW_KEYS.map((k) => [k, r[k + "_comment"]])) })),
    gates: gt.rows.map((g) => ({ id: g.id, creatorId: g.creator_id, date: String(g.date), type: g.type, note: g.note, createdBy: g.created_by })),
    asOf: asOfCandidates.length ? asOfCandidates[asOfCandidates.length - 1] : null,
  };
  const result = computeScorecard(input);
  return NextResponse.json({ ...result, me: user.email ?? "", dbReady: qp.ok && rv.ok && gt.ok }, { headers: { "Cache-Control": "no-store" } });
}
