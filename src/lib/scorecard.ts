// CC 평가 스코어카드 v1 — 계산 규칙 (서버 API와 연습용 예시 데이터 화면이 같이 씀)
// 원칙: 읽기 집계만. 기존 데이터는 바꾸지 않음. 점수 환산·등급은 하지 않고 지표 원값만.
// 계약종료 CC는 종료한 달까지만 집계 (보는 달 to 가 종료월 이후면 빠짐 → 지난 달 화면에는 남음)
import { inContractMonth } from "./creatorState";
import { elapsedDays, isOnTime } from "./ig/rules";

export type ScCreator = { id: string; code?: string | null; name: string; contractDate?: string | null; monthlyQuota?: number | null; fixedCost?: number | null; dormant?: boolean; status?: string | null; category?: string | null; contractState?: "active" | "ended" | null; contractEndedOn?: string | null };
export type ScQuotaPeriod = { creatorId: string; fromMonth: string; quota: number; note?: string | null };
export type ScContent = { id: string; creatorId: string; kind: string; status: string; yearMonth?: string | null; publishedAt?: string | null; plannedDate?: string | null; brandName?: string | null; product?: string | null; permalink?: string | null; thumbnailUrl?: string | null; dealId?: string | null };
export type ScDeal = { id: string; creatorId: string | null; title?: string | null; brand?: string | null; client?: string | null; fee: number; shareCompany: number; droppedAt?: string | null; uploadDate?: string | null; contentId?: string | null };
export type ScView = { views: number; d7: boolean; elapsed?: number | null }; // elapsed: 게시 며칠 후에 잰 값인지
export type ScFollower = { creatorId: string; date: string; followers: number };
export type ScReach = { creatorId: string; date: string; reachFollowers: number; reachNonFollowers: number };
export type ScBrand = { name: string; monthlyAmount?: number | null };
export type ScAssignment = { brandName: string; creatorId: string; yearMonth: string; quota: number };
export const REVIEW_KEYS = ["responsiveness", "promise", "feedback", "teamwork", "risk"] as const;
export type ReviewKey = typeof REVIEW_KEYS[number];
export const REVIEW_LABEL: Record<ReviewKey, string> = { responsiveness: "응답성", promise: "약속 준수", feedback: "피드백 수용", teamwork: "팀 기여", risk: "리스크 관리" };
export type ScReview = { id?: string; creatorId: string; period: string; reviewer: string; scores: Partial<Record<ReviewKey, number | null>>; comments: Partial<Record<ReviewKey, string | null>>; updatedAt?: string | null };
export const GATE_TYPES = ["스테마 위반", "무단 경쟁사 PR", "대외 비방", "심각한 무단 결근"] as const;
export type ScGate = { id: string; creatorId: string; date: string; type: string; note?: string | null; createdBy?: string | null };

export type ScInput = {
  to: string;                      // 기간 마지막 달 'YYYY-MM'
  period: string;                  // E축 평가 기간 이름 (기본 = to)
  creators: ScCreator[]; quotaPeriods: ScQuotaPeriod[]; contents: ScContent[]; deals: ScDeal[];
  views: Record<string, ScView>; followers: ScFollower[]; reach: ScReach[];
  brands: ScBrand[]; assignments: ScAssignment[]; reviews: ScReview[]; gates: ScGate[];
  asOf: string | null;             // 데이터 기준 시각(ISO)
};

export type ScNote = { type: "prorate" } | { type: "carry"; brand: string; date: string; ym: string } | { type: "planned"; n: number };
export type ScPost = { id: string; date: string | null; ym: string; kind: string; brand?: string | null; product?: string | null; permalink?: string | null; thumbnailUrl?: string | null; carry?: boolean; views?: number; d7?: boolean; elapsed?: number | null };
export type ScMonth = { ym: string; quota: number; achieved: number; planned: number; notes: ScNote[] };
export type ScRow = {
  id: string; code?: string | null; name: string; dormant: boolean; status?: string | null; contractEnded?: boolean;
  contractDate: string | null; tier: "ROOKIE" | "GROWTH" | "CORE" | null; monthsElapsed: number | null;
  missing: ("contract_date" | "monthly_quota")[];      // 비어 있으면 「계약 정보 없음」 + 집계 제외
  quota: { promised: number; achieved: number; planned: number; rate: number | null; months: ScMonth[]; posts: ScPost[]; plannedPosts: ScPost[]; needDate: { id: string; title: string }[]; carry: number; prorate: boolean };
  ontime: { ok: number; total: number; late: ScPost[] };
  top: { hit: number; n: number; latestOnly: boolean; posts: ScPost[] };
  followers: { start: number | null; end: number | null; startDate: string | null; endDate: string | null; delta: number | null; pct: number | null; baseShifted: boolean };
  nonFollowerShare: number | null;
  rerequest: { repeat: number; brands: number; list: { brand: string; n: number }[] };
  // 회수율: 계약 관리 열람자에게만 들어 있음 (아니면 서버가 키 자체를 빼서 보냄 → 화면은 「—」)
  recovery?: { revenue: number; dealRevenue: number; brandRevenue: number; fixed: number; ratio: number | null };
  reviews: ScReview[]; reviewAvg: number | null; itemAvg: Partial<Record<ReviewKey, number>>;
  gates: ScGate[];
};
export type ScResult = { to: string; period: string; asOf: string | null; cutline: number | null; cutlineN: number; rows: ScRow[] };

// 게시물별 조회수: 게시 7~10일에 잰 D+7 값 우선, 없으면 가장 최근 값.
// D+7로 저장돼 있어도 실제로 그 기간에 잰 것이 아니면(연결이 늦어 22일 후에 잰 값 등) D+7로 치지 않음. posted: 게시물 id → 투고일
export function scorecardViews(snaps: { content_id: string; captured_at: string; views?: number | null; milestone?: string | null }[], posted: Map<string, string | null>): Record<string, ScView> {
  const out: Record<string, ScView> = {}, at: Record<string, string> = {};
  for (const s of snaps) {
    if (s.views == null) continue;
    const day = posted.get(s.content_id) ?? null;
    const d7 = s.milestone === "d7" && isOnTime("d7", day, s.captured_at);
    const cur = out[s.content_id];
    if (cur?.d7 || (!d7 && cur && s.captured_at <= at[s.content_id])) continue;
    out[s.content_id] = { views: s.views, d7, elapsed: day ? elapsedDays(day, s.captured_at) : null };
    at[s.content_id] = s.captured_at;
  }
  return out;
}

// ── 날짜 도우미 ─────────────────────────────────
// 게시 시각(ISO) → 일본 시간 날짜 'YYYY-MM-DD'. 날짜만 있으면 그대로.
export function jstDate(iso?: string | null): string | null {
  if (!iso) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const t = Date.parse(iso); if (isNaN(t)) return String(iso).slice(0, 10);
  return new Date(t + 9 * 3600000).toISOString().slice(0, 10);
}
const daysIn = (ym: string) => new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate();
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []; let y = +from.slice(0, 4), m = +from.slice(5, 7);
  const ty = +to.slice(0, 4), tm = +to.slice(5, 7);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } if (out.length > 120) break; }
  return out;
}
const lastDay = (ym: string) => `${ym}-${String(daysIn(ym)).padStart(2, "0")}`;
function monthsElapsed(from: string, toDate: string): number {
  const a = new Date(from), b = new Date(toDate);
  let m = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  if (b.getDate() < a.getDate()) m--;
  return Math.max(0, m);
}
export const tierOf = (m: number | null): ScRow["tier"] => m == null ? null : m < 6 ? "ROOKIE" : m < 18 ? "GROWTH" : "CORE";

export function computeScorecard(inp: ScInput): ScResult {
  const endDate = lastDay(inp.to);
  const brandAmount = new Map(inp.brands.map((b) => [b.name, Number(b.monthlyAmount ?? 0)]));
  const contentById = new Map(inp.contents.map((c) => [c.id, c]));
  // 브랜드·월별 배정 합계 (전략 브랜드 월액 배분용)
  const asgTotal = new Map<string, number>();
  for (const a of inp.assignments) asgTotal.set(a.brandName + "|" + a.yearMonth, (asgTotal.get(a.brandName + "|" + a.yearMonth) ?? 0) + (a.quota || 0));

  const rows: ScRow[] = inp.creators.filter((cr) => inContractMonth(cr, inp.to)).map((cr) => {
    const missing: ScRow["missing"] = [];
    if (!cr.contractDate) missing.push("contract_date");
    if (!cr.monthlyQuota) missing.push("monthly_quota");
    const reviews = inp.reviews.filter((r) => r.creatorId === cr.id && r.period === inp.period);
    const gates = inp.gates.filter((g) => g.creatorId === cr.id).sort((a, b) => b.date.localeCompare(a.date));
    const reviewAvgOf = (r: ScReview) => { const v = REVIEW_KEYS.map((k) => r.scores[k]).filter((x): x is number => typeof x === "number"); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
    const avgs = reviews.map(reviewAvgOf).filter((x): x is number => x != null);
    const itemAvg: ScRow["itemAvg"] = {};
    for (const k of REVIEW_KEYS) { const v = reviews.map((r) => r.scores[k]).filter((x): x is number => typeof x === "number"); if (v.length) itemAvg[k] = v.reduce((s, x) => s + x, 0) / v.length; }
    const base: ScRow = {
      id: cr.id, code: cr.code, name: cr.name, dormant: !!cr.dormant, status: cr.status, contractEnded: cr.contractState === "ended", contractDate: cr.contractDate ?? null,
      tier: null, monthsElapsed: null, missing,
      quota: { promised: 0, achieved: 0, planned: 0, rate: null, months: [], posts: [], plannedPosts: [], needDate: [], carry: 0, prorate: false },
      ontime: { ok: 0, total: 0, late: [] }, top: { hit: 0, n: 0, latestOnly: false, posts: [] },
      followers: { start: null, end: null, startDate: null, endDate: null, delta: null, pct: null, baseShifted: false },
      nonFollowerShare: null, rerequest: { repeat: 0, brands: 0, list: [] },
      recovery: { revenue: 0, dealRevenue: 0, brandRevenue: 0, fixed: 0, ratio: null },
      reviews, reviewAvg: avgs.length ? avgs.reduce((s, x) => s + x, 0) / avgs.length : null, itemAvg, gates,
    };
    // 팔로워·비팔로워 도달은 계약 정보와 관계없이 표시
    fillFollowers(base, inp, cr, endDate);
    if (missing.length || !cr.contractDate) return base;

    const cd = cr.contractDate.slice(0, 10);
    const startYm = cd.slice(0, 7);
    if (startYm > inp.to) return base; // 기간 뒤에 계약 → 집계할 달 없음
    const months = monthsBetween(startYm, inp.to);
    base.monthsElapsed = monthsElapsed(cd, endDate);
    base.tier = tierOf(base.monthsElapsed);
    const firstDay = +cd.slice(8, 10);
    const factor = (ym: string) => ym === startYm && firstDay > 1 ? (daysIn(ym) - firstDay + 1) / daysIn(ym) : 1;
    const quotaFor = (ym: string) => {
      const p = inp.quotaPeriods.filter((q) => q.creatorId === cr.id && q.fromMonth <= ym).sort((a, b) => b.fromMonth.localeCompare(a.fromMonth))[0];
      return p ? p.quota : (cr.monthlyQuota ?? 0);
    };
    const mMap = new Map<string, ScMonth>(months.map((ym) => {
      const f = factor(ym);
      const notes: ScNote[] = f < 1 ? [{ type: "prorate" }] : [];
      return [ym, { ym, quota: Math.round(quotaFor(ym) * f), achieved: 0, planned: 0, notes }];
    }));
    base.quota.prorate = factor(startYm) < 1;

    const mine = inp.contents.filter((c) => c.creatorId === cr.id && c.status !== "canceled");
    for (const c of mine) {
      const pub = jstDate(c.publishedAt);
      if (c.status === "uploaded") {
        if (c.kind === "deal" && !pub) { base.quota.needDate.push({ id: c.id, title: c.product || "" }); continue; }
        if (!pub || pub < cd) continue; // 체결일 이전 게시물 제외
        const pubYm = pub.slice(0, 7);
        const ym = c.kind === "pr" ? (c.yearMonth || pubYm) : pubYm; // 전략 PR = 배정월 기준
        const m = mMap.get(ym); if (!m) continue;
        const carry = c.kind === "pr" && ym !== pubYm;
        if (carry) { m.notes.push({ type: "carry", brand: c.brandName || "", date: pub, ym }); base.quota.carry++; }
        m.achieved++;
        const v = inp.views[c.id];
        base.quota.posts.push({ id: c.id, date: pub, ym, kind: c.kind, brand: c.brandName, product: c.product, permalink: c.permalink, thumbnailUrl: c.thumbnailUrl, carry, views: v?.views, d7: v?.d7, elapsed: v?.elapsed });
      } else if (c.status === "planned") {
        const ym = c.yearMonth || null; const m = ym ? mMap.get(ym) : undefined;
        if (!m || !ym) continue;
        m.planned++;
        base.quota.plannedPosts.push({ id: c.id, date: c.plannedDate ?? null, ym, kind: c.kind, brand: c.brandName, product: c.product });
      }
    }
    for (const m of mMap.values()) { const pn = m.planned; if (pn) m.notes.push({ type: "planned", n: pn }); }
    base.quota.months = [...mMap.values()];
    base.quota.promised = base.quota.months.reduce((s, m) => s + m.quota, 0);
    base.quota.achieved = base.quota.months.reduce((s, m) => s + m.achieved, 0);
    base.quota.planned = base.quota.months.reduce((s, m) => s + m.planned, 0);
    base.quota.rate = base.quota.promised ? base.quota.achieved / base.quota.promised : null;
    base.quota.posts.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));

    // 납기 준수율: 전략 PR · 게시 완료 · 업로드 예정일 있음 → 게시일(일본 시간) ≤ 예정일
    for (const c of mine) {
      if (c.kind !== "pr" || c.status !== "uploaded" || !c.plannedDate) continue;
      const pub = jstDate(c.publishedAt); if (!pub || pub < cd || pub > endDate) continue;
      base.ontime.total++;
      if (pub <= c.plannedDate.slice(0, 10)) base.ontime.ok++;
      else base.ontime.late.push({ id: c.id, date: pub, ym: pub.slice(0, 7), kind: c.kind, brand: c.brandName, product: c.product, permalink: c.permalink, thumbnailUrl: c.thumbnailUrl });
    }

    // D축: 재의뢰율 (見送り 제외, 브랜드 = deals.brand 없으면 client)
    const myDeals = inp.deals.filter((d) => d.creatorId === cr.id && !d.droppedAt);
    const byBrand = new Map<string, number>();
    for (const d of myDeals) { const k = (d.brand || d.client || "").trim(); if (k) byBrand.set(k, (byBrand.get(k) ?? 0) + 1); }
    base.rerequest = { brands: byBrand.size, repeat: [...byBrand.values()].filter((n) => n >= 2).length, list: [...byBrand.entries()].map(([brand, n]) => ({ brand, n })).sort((a, b) => b.n - a.n) };
    // D축: 회수율 = (외부 PR 회사 몫[게시월] + 전략 브랜드 월액 × 배정 비율) ÷ 고정급 합계
    const inPeriod = new Set(months);
    for (const d of myDeals) {
      const pub = jstDate(d.contentId ? contentById.get(d.contentId)?.publishedAt : null) ?? (d.uploadDate ? d.uploadDate.slice(0, 10) : null);
      if (!pub || pub < cd || !inPeriod.has(pub.slice(0, 7))) continue;
      base.recovery!.dealRevenue += Math.round((d.fee || 0) * (d.shareCompany || 0) / 100);
    }
    for (const a of inp.assignments) {
      if (a.creatorId !== cr.id || !inPeriod.has(a.yearMonth)) continue;
      const amt = brandAmount.get(a.brandName) ?? 0; const tot = asgTotal.get(a.brandName + "|" + a.yearMonth) ?? 0;
      if (amt && tot) base.recovery!.brandRevenue += Math.round(amt * a.quota / tot);
    }
    const rec = base.recovery!;
    rec.revenue = rec.dealRevenue + rec.brandRevenue;
    rec.fixed = Math.round((cr.fixedCost ?? 0) * months.reduce((s, ym) => s + factor(ym), 0));
    rec.ratio = rec.fixed > 0 ? rec.revenue / rec.fixed : null;
    return base;
  });

  // A축: 상위 20% 컷라인 — 기간 안 전 CC 게시물(조회수 있는 것)의 상위 20% 경계값
  const pool = rows.filter((r) => !r.missing.length).flatMap((r) => r.quota.posts.filter((p) => (p.views ?? 0) > 0));
  const sorted = pool.map((p) => p.views as number).sort((a, b) => b - a);
  const cutline = sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * 0.2) - 1)] : null;
  for (const r of rows) {
    const ps = r.quota.posts.filter((p) => (p.views ?? 0) > 0);
    r.top.n = ps.length;
    r.top.latestOnly = ps.some((p) => !p.d7);
    r.top.posts = cutline == null ? [] : ps.filter((p) => (p.views as number) >= cutline).sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
    r.top.hit = r.top.posts.length;
  }
  return { to: inp.to, period: inp.period, asOf: inp.asOf, cutline, cutlineN: sorted.length, rows };
}

function fillFollowers(row: ScRow, inp: ScInput, cr: ScCreator, endDate: string) {
  const pts = inp.followers.filter((f) => f.creatorId === cr.id && f.followers > 0 && f.date <= endDate).sort((a, b) => a.date.localeCompare(b.date));
  if (pts.length) {
    const startDate = cr.contractDate ? cr.contractDate.slice(0, 10) : pts[0].date;
    const before = pts.filter((p) => p.date <= startDate);
    const start = before.length ? before[before.length - 1] : pts[0];
    const end = pts[pts.length - 1];
    row.followers = { start: start.followers, end: end.followers, startDate: start.date, endDate: end.date, baseShifted: start.date > startDate,
      delta: end.date > start.date ? end.followers - start.followers : null,
      pct: end.date > start.date && start.followers ? (end.followers - start.followers) / start.followers : null };
  }
  const rs = inp.reach.filter((x) => x.creatorId === cr.id && x.date <= endDate && (x.reachFollowers + x.reachNonFollowers) > 0).sort((a, b) => b.date.localeCompare(a.date));
  if (rs.length) row.nonFollowerShare = rs[0].reachNonFollowers / (rs[0].reachFollowers + rs[0].reachNonFollowers);
}

// 기본 정렬: 주의 필요 순 = 게이트 있음 → 달성률 낮은 순 → (계약 정보 없음은 맨 아래)
export function attentionSort(a: ScRow, b: ScRow): number {
  const ma = a.missing.length ? 1 : 0, mb = b.missing.length ? 1 : 0;
  if (ma !== mb) return ma - mb;
  const ga = a.gates.length ? 0 : 1, gb = b.gates.length ? 0 : 1;
  if (ga !== gb) return ga - gb;
  return (a.quota.rate ?? 9) - (b.quota.rate ?? 9);
}
