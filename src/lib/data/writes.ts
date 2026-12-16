"use client";
import { getSupabase, supabaseConfigured } from "@/lib/supabase/client";
import type { Brand, BrandProduct, Creator, Deal, Content, SecondaryReq } from "@/lib/types";
import type { SecondaryScope, SecondaryStatus } from "@/lib/types";
import { autoAdvanceStep, logStepEvent, manualSource, type StepTrigger } from "@/lib/deals/step";
import { applyDrop } from "@/lib/deals/drop";

// supabase 모드일 때만 실제 DB 쓰기. mock 모드면 no-op(메모리 변경은 호출부에서 처리).
export const isDb = () =>
  process.env.NEXT_PUBLIC_DATA_SOURCE === "supabase" && supabaseConfigured();

function creatorRow(c: Creator) {
  return {
    code: c.code ?? null, pic: c.pic ?? null, name: c.name, name_kanji: c.nameKanji ?? null, name_en: c.nameEn ?? null, address_en: c.addressEn ?? null, handle: c.handle ?? null, photo_url: c.photoUrl ?? null,
    followers: c.followers, status: c.status, category: c.category ?? null, tone: c.tone ?? null,
    intro: c.intro ?? null, about_me: c.aboutMe ?? null, my_goal: c.myGoal ?? null, best_works: c.bestWorks ?? [], monthly_quota: c.monthlyQuota ?? null, fixed_cost: c.fixedCost,
    contract_date: c.contractDate ?? null, start_date: c.startDate ?? null, sns: c.sns, rates: c.rates,
    email: c.email ?? null, phone: c.phone ?? null, address: c.address ?? null, bank_account: c.bankAccount ?? null,
    invoice_reg_no: c.invoiceRegNo ?? null, entity_type: c.entityType ?? null, withholding: c.withholding ?? null,
    contract_end: c.contractEnd ?? null, base_fee: c.baseFee ?? null, pay_cycle: c.payCycle ?? null, slack_channel: c.slackChannel ?? null,
  };
}

// 반환: 저장된 creator (신규면 DB가 만든 id 포함)
export async function saveCreator(c: Creator, isNew: boolean): Promise<Creator> {
  if (!isDb()) return c;
  const sb = getSupabase();
  if (isNew) {
    const { data, error } = await sb.from("creators").insert(creatorRow(c)).select("id").single();
    if (error) throw error;
    return { ...c, id: data.id };
  }
  const { error } = await sb.from("creators").update(creatorRow(c)).eq("id", c.id);
  if (error) throw error;
  return c;
}
export async function deleteCreator(id: string) {
  if (!isDb()) return; const { error } = await getSupabase().from("creators").delete().eq("id", id); if (error) throw error;
}
// 비용/고정비 등 부분 업데이트
export async function patchCreator(id: string, fields: Record<string, unknown>) {
  if (!isDb()) return; const { error } = await getSupabase().from("creators").update(fields).eq("id", id); if (error) throw error;
}
// 휴면 처리/해제 — 상태(status)는 그대로 두고 dormant 플래그만 토글. 이력·연동 데이터는 보존.
export async function setCreatorDormant(id: string, dormant: boolean) {
  await patchCreator(id, { dormant, dormant_at: dormant ? new Date().toISOString() : null });
}

// 브랜드 CRUD
function brandRow(b: Brand) {
  return {
    code: b.code ?? null, name: b.name, color: b.color ?? null, logo_url: b.logoUrl ?? null, aliases: b.aliases ?? [], domain_allowlist: b.domainAllowlist ?? [],
    contract_start: b.contractStart ?? null, contract_end: b.contractEnd ?? null,
    monthly_quota: b.monthlyQuota ?? null, monthly_amount: b.monthlyAmount ?? null,
    bill_company: b.billCompany ?? null, bill_address: b.billAddress ?? null, bill_tel: b.billTel ?? null,
    bill_rep: b.billRep ?? null, bill_reg_no: b.billRegNo ?? null,
    // 2단계 칸: 값이 있을 때만 저장 (DB 작업 전에도 저장이 깨지지 않게)
    ...(b.brandType ? { brand_type: b.brandType } : {}),
    ...(b.workflow ? { workflow: b.workflow } : {}),
    ...(b.billingParty !== undefined ? { billing_party: b.billingParty || null } : {}),
    // 청구 기본값: DB 칸이 생긴 뒤(값이 undefined가 아닐 때)만 저장
    ...(b.billBank !== undefined ? { bill_bank: b.billBank || null } : {}),
    ...(b.billTaxApplicable !== undefined ? { bill_tax_applicable: b.billTaxApplicable } : {}),
    ...(b.billDocLang !== undefined ? { bill_doc_lang: b.billDocLang || null } : {}),
    ...(b.billPayerKana !== undefined ? { bill_payer_kana: b.billPayerKana.map((x) => x.trim()).filter(Boolean) } : {}),
  };
}
export async function saveBrand(b: Brand, isNew: boolean): Promise<Brand> {
  if (!isDb()) return b;
  const sb = getSupabase();
  if (isNew) {
    const { data, error } = await sb.from("brands").insert(brandRow(b)).select("id").single();
    if (error) throw error;
    return { ...b, id: data.id };
  }
  const { error } = await sb.from("brands").update(brandRow(b)).eq("id", b.id);
  if (error) throw error;
  return b;
}
export async function deleteBrand(id: string) {
  if (!isDb()) return; const { error } = await getSupabase().from("brands").delete().eq("id", id); if (error) throw error;
}

// 브랜드 월별 계약 수량·금액 (contracts upsert).
// quota·amount가 둘 다 null(빈칸)이면 월별 기록을 지워 브랜드 기본값으로 돌아감. 0은 "그 달 없음"으로 그대로 저장.
// note(변경 사유)는 DB 트리거가 contract_changes 이력에 함께 남김.
export async function setBrandMonthly(brandName: string, month: string, quota: number | null, amount: number | null, brands: { id: string; name: string }[], note?: string): Promise<void> {
  if (!isDb()) return;
  const sb = getSupabase();
  const brand_id = brands.find((b) => b.name === brandName)?.id;
  if (!brand_id) throw new Error("브랜드를 찾을 수 없습니다");
  if (quota == null && amount == null) {
    const { error } = await sb.from("contracts").delete().match({ brand_id, year_month: month });
    if (error) throw error; return;
  }
  const row: Record<string, unknown> = { brand_id, year_month: month, quota: quota ?? 0, monthly_amount: amount ?? 0 };
  if (note) row.note = note;
  const { error } = await sb.from("contracts").upsert(row, { onConflict: "brand_id,year_month" });
  if (error) throw error;
}

// 월별 브랜드 PR 상품 (mock: 메모리 / db: brand_products)
const mockProducts: BrandProduct[] = [];
export async function getBrandProducts(brandName: string, month: string, brands: { id: string; name: string }[]): Promise<BrandProduct[]> {
  if (!isDb()) return mockProducts.filter((p) => p.brandId === brandName && p.yearMonth === month);
  const brand_id = brands.find((b) => b.name === brandName)?.id;
  if (!brand_id) return [];
  const { data, error } = await getSupabase().from("brand_products").select("*").eq("brand_id", brand_id).eq("year_month", month).order("created_at");
  if (error) { console.warn("[brand_products]", error.message); return []; }
  return (data ?? []).map((r): BrandProduct => ({ id: r.id, brandId: brandName, yearMonth: r.year_month, name: r.name, url: r.url }));
}
export async function addBrandProduct(brandName: string, month: string, name: string, url: string, brands: { id: string; name: string }[]): Promise<BrandProduct> {
  const p: BrandProduct = { id: `${brandName}|${month}|${name}|${mockProducts.length}`, brandId: brandName, yearMonth: month, name, url: url || null };
  if (!isDb()) { mockProducts.push(p); return p; }
  const brand_id = brands.find((b) => b.name === brandName)?.id;
  if (!brand_id) throw new Error("브랜드를 찾을 수 없습니다");
  const { data, error } = await getSupabase().from("brand_products").insert({ brand_id, year_month: month, name, url: url || null }).select("id").single();
  if (error) throw error;
  p.id = data.id; return p;
}
export async function deleteBrandProduct(id: string) {
  if (!isDb()) { const i = mockProducts.findIndex((p) => p.id === id); if (i >= 0) mockProducts.splice(i, 1); return; }
  const { error } = await getSupabase().from("brand_products").delete().eq("id", id); if (error) throw error;
}

// 상품별 크리에이터 배정 (상품 × 크리에이터 → 수량)
export interface ProductAssign { productId: string; creatorName: string; qty: number }
const mockPA: ProductAssign[] = [];
export async function getProductAssignments(brandName: string, month: string, brands: { id: string; name: string }[]): Promise<ProductAssign[]> {
  if (!isDb()) {
    const prodIds = new Set(mockProducts.filter((p) => p.brandId === brandName && p.yearMonth === month).map((p) => p.id));
    return mockPA.filter((a) => prodIds.has(a.productId));
  }
  const sb = getSupabase();
  const brand_id = brands.find((b) => b.name === brandName)?.id;
  if (!brand_id) return [];
  const { data: prods } = await sb.from("brand_products").select("id").eq("brand_id", brand_id).eq("year_month", month);
  const ids = (prods ?? []).map((p) => p.id);
  if (!ids.length) return [];
  const { data, error } = await sb.from("product_assignments").select("product_id, qty, creators(name)").in("product_id", ids);
  if (error) { console.warn("[product_assignments]", error.message); return []; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any) => ({ productId: r.product_id, creatorName: r.creators?.name ?? "", qty: r.qty }));
}
export async function setProductAssignment(productId: string, creatorName: string, qty: number, creators: Creator[]) {
  if (!isDb()) {
    const i = mockPA.findIndex((a) => a.productId === productId && a.creatorName === creatorName);
    if (qty <= 0) { if (i >= 0) mockPA.splice(i, 1); }
    else if (i >= 0) mockPA[i].qty = qty; else mockPA.push({ productId, creatorName, qty });
    return;
  }
  const sb = getSupabase();
  const creator_id = creators.find((c) => c.name === creatorName)?.id;
  if (!creator_id) return;
  if (qty <= 0) { const { error } = await sb.from("product_assignments").delete().match({ product_id: productId, creator_id }); if (error) throw error; }
  else { const { error } = await sb.from("product_assignments").upsert({ product_id: productId, creator_id, qty }, { onConflict: "product_id,creator_id" }); if (error) throw error; }
}

function dealRow(d: Deal, creatorId: string | null) {
  return {
    code: d.code ?? null, title: d.title, client: d.client, creator_id: creatorId, manager: d.manager ?? null,
    source: d.source, type: d.type, brief: d.brief ?? null, fee: d.fee, tax: d.tax ?? null, secondary_fee: d.secondaryFee ?? null,
    share_company: d.shareCompany, share_creator: d.shareCreator,
    due_date: d.dueDate || null, upload_date: d.uploadDate || null, step: d.step, sched: d.sched ?? {},
    received_date: d.receivedDate || null, payment_due: d.paymentDue || null, paid_date: d.paidDate || null, invoice_file: d.invoiceFile ?? null,
  };
}
// PR 안건 제작 일정(기획/촬영/편집/업로드) 수정 — 업로드 단계는 upload_date에도 반영
export async function updateDealSchedule(id: string, sched: Record<string, string>): Promise<void> {
  if (!isDb()) return;
  const patch: Record<string, unknown> = { sched };
  if (sched.upload) patch.upload_date = sched.upload;
  const { error } = await getSupabase().from("deals").update(patch).eq("id", id);
  if (error) throw error;
}
// 첨부파일 업로드 → 공개 URL 반환 (attachments 버킷)
export async function uploadAttachment(file: File, prefix = "invoice"): Promise<string> {
  if (!isDb()) return "";
  const sb = getSupabase();
  const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = `${prefix}/${Math.round((Date.now?.() ?? 0))}_${safe}`;
  const { error } = await sb.storage.from("attachments").upload(path, file, { upsert: true });
  if (error) throw error;
  return sb.storage.from("attachments").getPublicUrl(path).data.publicUrl;
}
// REQ-022: 다음 PR 영구 번호 = 현재 최대 pr_seq + 1 (삭제해도 최대값은 안 줄어 재사용 없음)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function nextPrSeq(sb: any): Promise<number> {
  const { data } = await sb.from("deals").select("pr_seq").not("pr_seq", "is", null).order("pr_seq", { ascending: false }).limit(1).maybeSingle();
  return (data?.pr_seq ?? 0) + 1;
}
// keepStep=true: 기존 안건 저장 시 단계(step)는 건드리지 않음 — 편집 창이 열린 사이 자동으로 앞당겨진 단계를
// 예전 값으로 덮어써 뒤로 돌아가는 것을 막기 위함(관리자가 단계를 직접 바꾼 경우에만 false).
// 진행 관리 칸(다음 할 일·기한·차례): 정기체크가 수시로 고치는 칸이라, 화면에서 실제로 바꾼 칸만 저장한다.
// (편집 창을 연 뒤 정기체크가 바꾼 값을, 손대지 않은 칸이 옛 값으로 덮어쓰지 않도록)
function dealFollowPatch(d: Deal, orig?: Deal | null): Record<string, unknown> {
  const pairs: [keyof Deal, string][] = [["nextAction", "next_action"], ["nextActionDue", "next_action_due"], ["ballHolder", "ball_holder"]];
  const out: Record<string, unknown> = {};
  for (const [k, col] of pairs) {
    const raw = d[k] as string | null | undefined;
    const v = typeof raw === "string" ? raw.trim() || null : raw ?? null;
    const before = orig ? ((orig[k] as string | null | undefined) || null) : null;
    if (v !== before) out[col] = v;
  }
  return out;
}
export async function saveDeal(d: Deal, isNew: boolean, creators: Creator[], keepStep = false, orig?: Deal | null): Promise<Deal> {
  if (!isDb()) return d;
  const sb = getSupabase();
  const creatorId = creators.find((c) => c.name === d.creatorName)?.id ?? null;
  if (isNew) {
    const { data: u } = await sb.auth.getUser();
    const registeredBy = d.registeredBy || u?.user?.email || "직접 등록";
    const prSeq = await nextPrSeq(sb); // REQ-022: 영구 번호(결번 유지·재사용 없음)
    const { data, error } = await sb.from("deals").insert({ ...dealRow(d, creatorId), ...dealFollowPatch(d), registered_by: registeredBy, pr_seq: prSeq }).select("id").single();
    if (error) throw error;
    return { ...d, id: data.id, registeredBy, prSeq };
  }
  const row: Record<string, unknown> = { ...dealRow(d, creatorId), ...dealFollowPatch(d, orig) };
  if (keepStep) delete row.step;
  const { error } = await sb.from("deals").update(row).eq("id", d.id);
  if (error) throw error;
  return d;
}
export async function deleteDeal(id: string) {
  if (!isDb()) return; const { error } = await getSupabase().from("deals").delete().eq("id", id); if (error) throw error;
}
// 「見送り/드랍」(drop=true, 이유 필수) / 되돌리기(drop=false). 누가=로그인한 관리자 이메일.
// 연습용(예시 데이터) 모드에서는 화면에서만 바뀜.
export async function setDealDropped(id: string, drop: boolean, reason?: string): Promise<{ droppedAt: string | null; droppedReason: string | null; historyLogged: boolean }> {
  if (!isDb()) return { droppedAt: drop ? new Date().toISOString() : null, droppedReason: drop ? (reason ?? "").trim() : null, historyLogged: true };
  const sb = getSupabase();
  const { data: u } = await sb.auth.getUser();
  const r = await applyDrop(sb, id, drop, reason, u?.user?.email || "관리자");
  if (!r.ok) throw new Error(r.needDb ? "DB 작업이 아직 안 됐어요 (supabase/deal_drop.sql 실행 필요)" : r.error);
  return { droppedAt: r.droppedAt, droppedReason: r.droppedReason, historyLogged: r.historyLogged };
}
// 관리자 수동 단계 변경(“다음 →” 버튼). from = 바꾸기 전 단계(이력 표시용)
export async function setDealStep(id: string, step: number, from?: number | null) {
  if (!isDb()) return;
  const sb = getSupabase();
  const { error } = await sb.from("deals").update({ step }).eq("id", id); if (error) throw error;
  // 단계 도달 일자 기록(진행 이력) — 실패해도 무시
  await logStepEvent(sb, id, step, manualSource(from ?? null, step));
}
// 관리자 편집 창에서 단계를 직접 바꾼 경우 — 단계 값은 saveDeal이 저장, 여기선 이력만 기록
export async function logManualDealStep(id: string, from: number | null, to: number) {
  if (!isDb()) return;
  await logStepEvent(getSupabase(), id, to, manualSource(from, to));
}
// 확실한 신호(청구서·입금일·콘텐츠 URL)로 단계 자동 이동 — 앞으로만. 바뀐 뒤 단계를 반환(안 바뀌면 null)
export async function autoAdvanceDealStep(id: string, target: number, trigger: StepTrigger): Promise<number | null> {
  if (!isDb()) return null;
  const r = await autoAdvanceStep(getSupabase(), id, target, trigger);
  return r.changed ? r.to : null;
}

// PR 안건 완료 콘텐츠 URL → contents 생성/링크 (아카이브에 노출)
export async function createDealContent(deal: Deal, url: string, creators: Creator[]): Promise<Content> {
  const creator = creators.find((c) => c.name === deal.creatorName);
  const published = deal.uploadDate || "2026-08-23";
  const content: Content = {
    id: deal.id + "-c", brandId: null, brandName: deal.client, creatorId: deal.creatorName, creatorName: deal.creatorName,
    client: deal.client, product: deal.title, kind: "deal", permalink: url, status: "uploaded", publishedAt: published,
    sched: {}, videoStatus: "ready", views: 0, reach: 0, likes: 0, comments: 0, saves: 0, shares: 0, dealId: deal.id,
  };
  if (isDb()) {
    const sb = getSupabase();
    const { data, error } = await sb.from("contents").insert({
      creator_id: creator?.id ?? null, client: deal.client, product: deal.title, kind: "deal",
      permalink: url, status: "uploaded", published_at: deal.uploadDate || null, video_status: "ready", deal_id: deal.id,
    }).select("id").single();
    if (error) throw error;
    content.id = data.id;
    await sb.from("deals").update({ content_id: content.id }).eq("id", deal.id);
  }
  return content;
}

// 계정(profiles) 실데이터 조회 — 관리자만 전체 조회 가능(RLS)
export interface AccountRow {
  id: string; email: string; role: string; scope: string; status: string; lastLogin?: string | null;
  // 계정·권한 화면용 (서버 /api/account/list 가 채움)
  displayName?: string | null; creatorName?: string | null; creatorCode?: string | null; creatorDormant?: boolean;
  brandIds?: string[]; brandNames?: string[]; duplicate?: boolean;
}
export async function getAccounts(): Promise<AccountRow[]> {
  if (!isDb()) return [];
  const { data, error } = await getSupabase().from("profiles").select("id, email, role, status, last_login_at");
  if (error) { console.warn("[accounts]", error.message); return []; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any): AccountRow => ({
    id: r.id, email: r.email ?? "", role: r.role, scope: r.role === "admin" ? "81degree" : "—", status: r.status, lastLogin: r.last_login_at,
  }));
}

// 계획 콘텐츠 생성 (배정 → 제작 일정 항목). kind='pr', status='planned'.
export async function createPlannedContent(brandName: string, creatorName: string, product: string, brands: { id: string; name: string }[], creators: Creator[], yearMonth?: string): Promise<Content> {
  const creator = creators.find((c) => c.name === creatorName);
  const content: Content = {
    id: `plan-${creatorName}-${Date.now?.() ?? Math.round(Math.random() * 1e9)}`, brandId: brandName, brandName, creatorId: creatorName, creatorName,
    product, kind: "pr", status: "planned", yearMonth: yearMonth ?? null, sched: {}, videoStatus: "none",
    views: 0, reach: 0, likes: 0, comments: 0, saves: 0, shares: 0,
  };
  if (isDb()) {
    const brand_id = brands.find((b) => b.name === brandName)?.id ?? null;
    const { data, error } = await getSupabase().from("contents").insert({
      brand_id, creator_id: creator?.id ?? null, product, kind: "pr", status: "planned", sched: {}, year_month: yearMonth ?? null,
    }).select("id").single();
    if (error) throw error;
    content.id = data.id;
  }
  return content;
}
// 콘텐츠 제작 일정/상태 수정
export async function updateContentSchedule(contentId: string, sched: Record<string, string>, status?: string): Promise<void> {
  if (!isDb()) return;
  const patch: Record<string, unknown> = { sched, planned_date: sched.upload || null };
  if (status) {
    patch.status = status;
    // 이행률/게시월 집계가 정확하도록 업로드 시 게시월(published_at) 기록, 예정으로 되돌리면 해제
    patch.published_at = status === "uploaded" ? (sched.upload || new Date().toISOString().slice(0, 10)) : null;
  }
  const { error } = await getSupabase().from("contents").update(patch).eq("id", contentId);
  if (error) throw error;
}
export async function deleteContent(contentId: string): Promise<void> {
  if (!isDb()) return;
  const { error } = await getSupabase().from("contents").delete().eq("id", contentId);
  if (error) throw error;
}
export async function patchContentFields(contentId: string, fields: Record<string, unknown>): Promise<void> {
  if (!isDb()) return;
  const { error } = await getSupabase().from("contents").update(fields).eq("id", contentId);
  if (error) throw error;
}

// 콘텐츠를 브랜드에 태깅 (전략 브랜드 pr ↔ 개인 own)
export async function tagContentBrand(contentId: string, brandName: string | null, brands: { id: string; name: string }[]): Promise<void> {
  if (!isDb()) return;
  const brand_id = brandName ? (brands.find((b) => b.name === brandName)?.id ?? null) : null;
  const { error } = await getSupabase().from("contents").update({ brand_id, kind: brandName ? "pr" : "own" }).eq("id", contentId);
  if (error) throw error;
}

// 2차 활용 신청 (secondary_usage_requests)
const mockSecondary: SecondaryReq[] = [];
export async function getSecondaryRequests(): Promise<SecondaryReq[]> {
  if (!isDb()) return mockSecondary;
  const sb = getSupabase();
  const base = "id, scope, channels, period_start, period_end, fee, status, creator_consented_at, content_id, brands(name), contents(product, permalink, thumbnail_url, creators(name))";
  const run = (sel: string) => sb.from("secondary_usage_requests").select(sel).order("created_at", { ascending: false });
  let resp = await run(base + ", ad_code");
  if (resp.error) resp = await run(base); // ad_code 컬럼 미생성(마이그레이션 전) 시 폴백
  if (resp.error) { console.warn("[secondary]", resp.error.message); return []; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((resp.data ?? []) as any[]).map((r: any): SecondaryReq => ({
    id: r.id, contentId: r.content_id, product: r.contents?.product ?? "—",
    creatorName: r.contents?.creators?.name ?? "—", brandName: r.brands?.name ?? "—",
    scope: r.scope, channels: r.channels ?? [], periodStart: r.period_start, periodEnd: r.period_end,
    fee: Number(r.fee ?? 0), status: r.status, creatorConsentedAt: r.creator_consented_at,
    permalink: r.contents?.permalink, thumbnailUrl: r.contents?.thumbnail_url, adCode: r.ad_code ?? null,
  }));
}
// 오리엔시트(브리프)
import type { OrientSheet } from "@/lib/types";
// 내 PC 연습용(예시 데이터) 모드에서 화면 모양을 확인하기 위한 예시 오리엔시트
const SAMPLE_CSV = "data:text/csv;charset=utf-8," + encodeURIComponent("항목,내용\n제품,비건 클렌징 오일\n필수 컷,텍스처·세안 후 피부\n해시태그,#샘플 #클렌징 #PR\n");
const MOCK_ORIENT: OrientSheet[] = [
  { id: "mock-o1", brandName: "abib", yearMonth: "2026-08", title: "8월 신제품 클렌징 오일 릴스 오리엔", description: "제품의 부드러운 텍스처가 잘 보이도록 손등 클로즈업을 꼭 넣어주세요.\n- 세안 후 피부결이 보이는 컷\n- 해시태그: #abib #클렌징오일 #PR",
    fileUrl: "/samples/orient-sample.xlsx", fileName: "2026年8月_abib_クレンジングオイル_オリエンシート_最終版_v3.xlsx", createdAt: "2026-07-25",
    srcLang: "ko", titleKo: "8월 신제품 클렌징 오일 릴스 오리엔", titleJa: "8月新製品 クレンジングオイル リール オリエン",
    descriptionKo: null, descriptionJa: "製品のなめらかなテクスチャーがよく見えるよう、手の甲のクローズアップを必ず入れてください。\n- 洗顔後の肌のきめが見えるカット\n- ハッシュタグ: #abib #クレンジングオイル #PR", trStatus: "done" },
  { id: "mock-o2", brandName: "amuse", yearMonth: "2026-08", title: "リップティント 秋カラー訴求", description: "秋らしい落ち着いたトーンで、塗る前後の比較を入れてください。",
    fileUrl: SAMPLE_CSV, fileName: "amuse_autumn_tint.csv", createdAt: "2026-07-28",
    srcLang: "ja", titleKo: "립틴트 가을 컬러 소구", titleJa: "リップティント 秋カラー訴求", descriptionKo: "가을다운 차분한 톤으로, 바르기 전후 비교를 넣어주세요.", descriptionJa: null, trStatus: "done" },
  { id: "mock-o3", brandName: "vidivici", yearMonth: "2026-08", title: "クッションファンデ 使用感レビュー", description: null, fileUrl: null, fileName: null, createdAt: "2026-07-29", trStatus: null },
];
export async function getOrientSheets(): Promise<OrientSheet[]> {
  if (!isDb()) return MOCK_ORIENT;
  const BASE = "id, year_month, title, description, file_url, file_name, created_at, brands(name)";
  const TR = ", src_lang, title_ko, title_ja, description_ko, description_ja, tr_status";
  // 번역 칸(orient_translate.sql) 포함 조회 → 칸이 없으면(SQL 실행 전) 기본 칸만
  const sel = (cols: string) => getSupabase().from("orient_sheets").select(cols).order("created_at", { ascending: false });
  let res = await sel(BASE + TR);
  if (res.error) res = await sel(BASE);
  const { data, error } = res;
  if (error) { console.warn("[orient]", error.message); return []; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any): OrientSheet => ({
    id: r.id, brandName: r.brands?.name ?? "—", yearMonth: r.year_month ?? "", title: r.title,
    description: r.description, fileUrl: r.file_url, fileName: r.file_name, createdAt: r.created_at,
    srcLang: r.src_lang ?? null, titleKo: r.title_ko ?? null, titleJa: r.title_ja ?? null,
    descriptionKo: r.description_ko ?? null, descriptionJa: r.description_ja ?? null, trStatus: r.tr_status ?? null,
  }));
}
// 오리엔시트 문구 자동 번역 요청 (서버에서 AI 번역 후 저장). 실패해도 예외 없이 false — 저장은 이미 끝난 상태.
async function orientApi(body: object): Promise<Response | null> {
  if (!isDb()) return null;
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) return null;
  return fetch("/api/orient/translate", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify(body) });
}
export async function translateOrientSheet(id: string): Promise<boolean> {
  try { const r = await orientApi({ id }); return !!r && r.ok && !!(await r.json()).ok; } catch { return false; }
}
// 기존 등록분 일괄 번역 (관리자) — 1회 최대 20건
export async function translateAllOrientSheets(): Promise<{ done: number; failed: number; remaining: number }> {
  const r = await orientApi({ all: true });
  if (!r) throw new Error("db off");
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || String(r.status));
  return j;
}
// 반환: 생성된 오리엔시트 id
export async function addOrientSheet(brandName: string, yearMonth: string, title: string, description: string, fileUrl: string, fileName: string, brands: { id: string; name: string }[]): Promise<string | null> {
  if (!isDb()) return null;
  const brand_id = brands.find((b) => b.name === brandName)?.id ?? null;
  const { data, error } = await getSupabase().from("orient_sheets").insert({
    brand_id, year_month: yearMonth, title, description: description || null, file_url: fileUrl || null, file_name: fileName || null,
  }).select("id").single();
  if (error) throw error;
  return data?.id ?? null;
}
export async function deleteOrientSheet(id: string): Promise<void> {
  if (!isDb()) return;
  const { error } = await getSupabase().from("orient_sheets").delete().eq("id", id);
  if (error) throw error;
}

// CC 피드백 (creator_feedback) — 크리에이터×월별
export interface FeedbackAttachment { url: string; name: string }
export async function getFeedback(creatorName: string, yearMonth: string, creators: Creator[]): Promise<string> {
  if (!isDb()) return "";
  const cid = creators.find((c) => c.name === creatorName)?.id; if (!cid) return "";
  const { data } = await getSupabase().from("creator_feedback").select("body").eq("creator_id", cid).eq("year_month", yearMonth).maybeSingle();
  return data?.body ?? "";
}
// 본문 + 첨부(인사이트 캡쳐 등) 함께 조회 — REQ-010
export async function getFeedbackFull(creatorName: string, yearMonth: string, creators: Creator[]): Promise<{ body: string; attachments: FeedbackAttachment[] }> {
  if (!isDb()) return { body: "", attachments: [] };
  const cid = creators.find((c) => c.name === creatorName)?.id; if (!cid) return { body: "", attachments: [] };
  const { data } = await getSupabase().from("creator_feedback").select("body, attachments").eq("creator_id", cid).eq("year_month", yearMonth).maybeSingle();
  return { body: data?.body ?? "", attachments: Array.isArray(data?.attachments) ? data!.attachments : [] };
}
export async function saveFeedback(creatorName: string, yearMonth: string, body: string, creators: Creator[], attachments?: FeedbackAttachment[]): Promise<void> {
  if (!isDb()) return;
  const cid = creators.find((c) => c.name === creatorName)?.id; if (!cid) throw new Error("creator not found");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const row: any = { creator_id: cid, year_month: yearMonth, body, updated_at: new Date().toISOString() };
  if (attachments) row.attachments = attachments;
  const { error } = await getSupabase().from("creator_feedback").upsert(row, { onConflict: "creator_id,year_month" });
  if (error) throw error;
}

// 팔로워 추이 — creator_account_snapshots(일별) 시계열 (RLS: 관리자 전체 / 크리에이터 본인)
export async function getAccountSeries(creatorId: string): Promise<{ date: string; followers: number }[]> {
  if (!isDb() || !creatorId) return [];
  const { data, error } = await getSupabase().from("creator_account_snapshots")
    .select("date, followers").eq("creator_id", creatorId).order("date", { ascending: true });
  if (error) { console.warn("[acctSeries]", error.message); return []; }
  return (data ?? []).map((r) => ({ date: String(r.date), followers: Number(r.followers) || 0 }));
}

// 오디언스(성별·연령) 최신 스냅샷 — audience_snapshots (RLS: 관리자 전체 / 크리에이터 본인)
export async function getAudience(creatorId: string): Promise<{ female: number; ages: [string, number][]; countries: [string, number][]; cities: [string, number][] }> {
  const empty = { female: -1, ages: [["13–17", 0], ["18–24", 0], ["25–34", 0], ["35–44", 0], ["45+", 0]] as [string, number][], countries: [] as [string, number][], cities: [] as [string, number][] };
  if (!isDb() || !creatorId) return empty;
  const { data } = await getSupabase().from("audience_snapshots").select("female_pct, ages, countries, cities")
    .eq("creator_id", creatorId).order("date", { ascending: false }).limit(1).maybeSingle();
  if (!data) return empty;
  return {
    female: data.female_pct ?? -1, ages: (data.ages as [string, number][]) ?? empty.ages,
    countries: (data.countries as [string, number][]) ?? [], cities: (data.cities as [string, number][]) ?? [],
  };
}

// Phase A: 안건 공개 대시보드 공유 URL 생성/조회 (없으면 토큰 발급)
export async function getDealShareUrl(dealId: string, existing?: string | null): Promise<string> {
  const origin = typeof window !== "undefined" ? window.location.origin : "https://cc-os.81degree.com";
  if (existing) return `${origin}/pr/${existing}`;
  if (!isDb()) throw new Error("db off");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const token = ((globalThis.crypto as any)?.randomUUID?.() ?? (Math.random().toString(36).slice(2) + Date.now().toString(36))).replace(/-/g, "");
  const { error } = await getSupabase().from("deals").update({ share_token: token }).eq("id", dealId);
  if (error) throw error;
  return `${origin}/pr/${token}`;
}

// REQ-017: 외부 PR 안건 목록 xlsx 다운로드 (관리자)
export async function exportDealsXlsx(): Promise<void> {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) throw new Error("로그인이 필요합니다");
  const res = await fetch("/api/deals/export", { headers: { Authorization: `Bearer ${session.access_token}` } });
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || String(res.status)); }
  const blob = await res.blob();
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = `PR안건_${new Date().toISOString().slice(0, 10)}.xlsx`; document.body.appendChild(a); a.click(); a.remove();
}

// REQ-015: 배송정보(택배사·송장번호) 일괄 등록 — 서버에서 권한검증 후 갱신
export async function bulkShip(rows: { contentId: string; courier?: string; tracking?: string }[]): Promise<{ updated: number; skipped: number }> {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) throw new Error("로그인이 필요합니다");
  const res = await fetch("/api/contents/bulk-ship", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ rows }),
  });
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || String(res.status)); }
  return res.json();
}

// 의뢰사(클라이언트) 관리 — clients 테이블 (관리자 전용)
import type { Client } from "@/lib/types";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mapClient = (r: any): Client => ({
  id: r.id, name: r.name, contactPerson: r.contact_person, email: r.email, phone: r.phone,
  domain: r.domain, address: r.address, memo: r.memo, createdAt: r.created_at,
});
export async function getClients(): Promise<Client[]> {
  if (!isDb()) return [];
  const { data, error } = await getSupabase().from("clients")
    .select("id,name,contact_person,email,phone,domain,address,memo,created_at")
    .order("name", { ascending: true });
  if (error) { console.warn("[clients]", error.message); return []; }
  return (data ?? []).map(mapClient);
}
export async function saveClient(c: Partial<Client> & { name: string }): Promise<Client> {
  if (!isDb()) throw new Error("db off");
  const row = {
    name: c.name.trim(), contact_person: c.contactPerson || null, email: c.email || null,
    phone: c.phone || null, domain: c.domain || null, address: c.address || null, memo: c.memo || null,
    updated_at: new Date().toISOString(),
  };
  const sb = getSupabase();
  if (c.id) {
    const { data, error } = await sb.from("clients").update(row).eq("id", c.id).select().single();
    if (error) throw error; return mapClient(data);
  }
  const { data, error } = await sb.from("clients").insert(row).select().single();
  if (error) throw error; return mapClient(data);
}
export async function deleteClient(id: string): Promise<void> {
  if (!isDb()) return;
  const { error } = await getSupabase().from("clients").delete().eq("id", id);
  if (error) throw error;
}

// 협력광고 코드 저장 (2차 활용)
export async function setSecondaryAdCode(id: string, code: string): Promise<void> {
  if (!isDb()) { const r = mockSecondary.find((x) => x.id === id); if (r) r.adCode = code; return; }
  const { error } = await getSupabase().from("secondary_usage_requests").update({ ad_code: code || null }).eq("id", id);
  if (error) throw error;
}
export async function createSecondaryRequest(
  contentId: string, brandName: string, scope: SecondaryScope, channels: string[],
  fee: number, periodStart: string | null, periodEnd: string | null,
  brands: { id: string; name: string }[],
): Promise<void> {
  if (!isDb()) { mockSecondary.unshift({ id: "S" + mockSecondary.length, contentId, product: "—", creatorName: "—", brandName, scope, channels, periodStart, periodEnd, fee, status: "requested", creatorConsentedAt: null }); return; }
  const brand_id = brands.find((b) => b.name === brandName)?.id ?? null;
  const { error } = await getSupabase().from("secondary_usage_requests").insert({
    content_id: contentId, brand_id, scope, channels, fee, period_start: periodStart || null, period_end: periodEnd || null, status: "requested",
  });
  if (error) throw error;
}
export async function setSecondaryStatus(id: string, status: SecondaryStatus): Promise<void> {
  if (!isDb()) { const r = mockSecondary.find((x) => x.id === id); if (r) r.status = status; return; }
  const { error } = await getSupabase().from("secondary_usage_requests").update({ status }).eq("id", id);
  if (error) throw error;
}
// 크리에이터 동의 (동의 시각 기록 → 트리거가 승인 허용)
export async function setCreatorConsent(id: string): Promise<void> {
  if (!isDb()) { const r = mockSecondary.find((x) => x.id === id); if (r) { r.creatorConsentedAt = "now"; r.status = "creator_confirming"; } return; }
  const { error } = await getSupabase().from("secondary_usage_requests")
    .update({ creator_consented_at: new Date().toISOString(), status: "creator_confirming" }).eq("id", id);
  if (error) throw error;
}

// 배정: brand/creator 이름 → uuid 해석 후 upsert/delete
export async function setAssignment(
  brandName: string, creatorName: string, month: string, quota: number,
  brands: { id: string; name: string }[], creators: Creator[],
) {
  if (!isDb()) return;
  const sb = getSupabase();
  const brand_id = brands.find((b) => b.name === brandName)?.id;
  const creator_id = creators.find((c) => c.name === creatorName)?.id;
  if (!brand_id || !creator_id) return;
  if (quota <= 0) {
    const { error } = await sb.from("assignments").delete().match({ brand_id, creator_id, year_month: month });
    if (error) throw error;
  } else {
    const { error } = await sb.from("assignments").upsert(
      { brand_id, creator_id, year_month: month, quota }, { onConflict: "brand_id,creator_id,year_month" });
    if (error) throw error;
  }
}
