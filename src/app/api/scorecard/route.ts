import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";
import { computeScorecard, scorecardViews, REVIEW_KEYS, type ScInput, type ScReview } from "@/lib/scorecard";
import { isContractViewerById } from "@/lib/contractRegistry/server";
import { ARCHIVE_SOURCE, postedDay } from "@/lib/ig/rules";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// CC 평가 스코어카드 (운영진 전용). 크리에이터·브랜드 계정은 403.
// 회수율(보수 대비 수익)은 계약 관리 열람자 3명에게만: 보수는 party_contracts 에서 읽고, 열람자가 아니면 recovery 키 자체를 응답에 넣지 않음.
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

// 계약 상태 칸(contract_status_sync.sql)이 아직 없으면 예전 칸만으로 (계약종료 제외는 SQL 실행 후부터)
async function creatorsWithState(admin: SupabaseClient) {
  const base = "id, code, name, contract_date, contract_end, monthly_quota, dormant, status, category, user_id";
  const r = await all(admin, "creators", base + ", contract_state, contract_ended_on");
  return r.ok ? r : all(admin, "creators", base);
}

// 실제 투고 시각 칸(ig_insights_v4.sql)이 아직 없으면 저장된 투고일만으로
async function contentRows(admin: SupabaseClient) {
  const base = "id, creator_id, kind, status, year_month, published_at, planned_date, brand_id, client, product, permalink, thumbnail_url, deal_id";
  // 과거분 채우기로 새로 찾은 투고(from_archive)는 평가에 넣지 않음 (insights_archive.sql 실행 전이면 그런 투고가 없음)
  const a = await all(admin, "contents", base + ", posted_at, from_archive");
  if (a.ok) return { rows: a.rows.filter((c) => !c.from_archive), ok: true };
  const r = await all(admin, "contents", base + ", posted_at");
  return r.ok ? r : all(admin, "contents", base);
}
// 과거분 지표(지금 조회한 누적값)는 평가에 넣지 않음 → 과거분을 채워도 평가 숫자가 바뀌지 않음
async function snapRows(admin: SupabaseClient) {
  const base = "content_id, captured_at, views, milestone";
  const r = await all(admin, "content_metric_snapshots", base + ", source");
  return r.ok ? { rows: r.rows.filter((s) => s.source !== ARCHIVE_SOURCE), ok: true } : all(admin, "content_metric_snapshots", base);
}
// 소급해서 받은 월간 성과의 도달은 비우고, 같은 행의 팔로워(그날의 실제 기록)는 그대로 씀
async function accountRows(admin: SupabaseClient) {
  const base = "creator_id, date, followers, reach_followers, reach_non_followers";
  const r = await all(admin, "creator_account_snapshots", base + ", metrics_source");
  return r.ok ? { rows: r.rows.map((x) => (x.metrics_source === ARCHIVE_SOURCE ? { ...x, reach_followers: null, reach_non_followers: null } : x)), ok: true } : all(admin, "creator_account_snapshots", base);
}

export async function GET(req: NextRequest) {
  const a = await requireActiveAdmin(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { admin, user } = a;
  const to = /^\d{4}-\d{2}$/.test(req.nextUrl.searchParams.get("to") ?? "") ? req.nextUrl.searchParams.get("to")! : "2026-12";
  const period = req.nextUrl.searchParams.get("period") || to;

  const [cr, ct, dl, snaps, fol, acct, br, asg, qp, rv, gt] = await Promise.all([
    creatorsWithState(admin),
    contentRows(admin),
    all(admin, "deals", "id, creator_id, title, brand, client, fee, share_company, dropped_at, upload_date, content_id"),
    snapRows(admin),
    all(admin, "creator_follower_snapshots", "creator_id, date, followers, captured_at"),
    accountRows(admin),
    all(admin, "brands", "id, name, monthly_amount"),
    all(admin, "assignments", "brand_id, creator_id, year_month, quota"),
    all(admin, "creator_quota_periods", "creator_id, from_month, quota, note"),
    all(admin, "creator_reviews", "*"),
    all(admin, "creator_gate_events", "*"),
  ]);
  // 월 보수: 계약 관리 열람자에게만 (CC 1명에 계약이 여러 줄이면 유효 → 시작일이 늦은 것)
  const viewer = await isContractViewerById(admin, user.id);
  const fee = new Map<string, number>();
  if (viewer) {
    const { data: pcs } = await admin.from("party_contracts").select("creator_id, fixed_amount, status, start_date").not("creator_id", "is", null);
    for (const p of [...(pcs ?? [])].sort((a, b) => (a.status === "ended" ? 0 : 1) - (b.status === "ended" ? 0 : 1) || String(a.start_date ?? "").localeCompare(String(b.start_date ?? ""))))
      fee.set(p.creator_id, Number(p.fixed_amount ?? 0));
  }
  // 운영진 화면에서 제외하는 미디어 엔티티(ah!channel)는 평가 대상 아님
  const creators = cr.rows.filter((c) => c.category !== "media");
  // 비활성(로그인 차단) 계정과 연결된 CC 표시용
  const { data: disabled } = await admin.from("profiles").select("id").eq("status", "disabled");
  const disabledIds = new Set((disabled ?? []).map((p) => p.id));
  const bName = new Map(br.rows.map((b) => [b.id, b.name]));

  // 게시물별 조회수: 게시 7~10일에 잰 D+7 우선, 없으면 가장 최근 값
  const views: ScInput["views"] = scorecardViews(snaps.rows as Parameters<typeof scorecardViews>[0], new Map(ct.rows.map((c) => [c.id, postedDay(c)])));
  const asOfCandidates = [...snaps.rows.map((s) => s.captured_at), ...fol.rows.map((f) => f.captured_at)].filter(Boolean).sort();

  const followers = [
    ...fol.rows.filter((f) => f.followers != null).map((f) => ({ creatorId: f.creator_id, date: String(f.date), followers: Number(f.followers) })),
    ...acct.rows.filter((x) => x.followers != null).map((x) => ({ creatorId: x.creator_id, date: String(x.date), followers: Number(x.followers) })),
  ];
  const input: ScInput = {
    to, period,
    creators: creators.map((c) => ({ id: c.id, code: c.code, name: c.name, contractDate: c.contract_date, monthlyQuota: c.monthly_quota, fixedCost: viewer ? (fee.get(c.id) ?? 0) : 0, dormant: !!c.dormant || (c.user_id && disabledIds.has(c.user_id)), status: c.status, category: c.category, contractState: c.contract_state === "ended" ? "ended" : "active", contractEndedOn: c.contract_ended_on ?? c.contract_end ?? null })),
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
  // 열람자가 아니면 회수율 키를 통째로 뺌 (null 로 보내지 않음)
  const rows = viewer ? result.rows : result.rows.map(({ recovery: _drop, ...r }) => { void _drop; return r; });
  return NextResponse.json({ ...result, rows, me: user.email ?? "", dbReady: qp.ok && rv.ok && gt.ok }, { headers: { "Cache-Control": "no-store" } });
}
