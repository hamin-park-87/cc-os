"use client";
/* 3단계: 브랜드 청구 현황 · KOGS 파견 인원 · 배분 대상
   - 입금 처리는 반드시 DB 함수 ccos_sync_billing_mark_paid 로만 (표 직접 수정은 DB가 막음)
   - 배분(CC 몫) 계산은 DB(billing_sync_allocations)에서만. 화면은 결과를 보여주기만 함 */
import { getSupabase } from "@/lib/supabase/client";
import { isDb } from "@/lib/data/writes";
import type { Creator } from "@/lib/types";

export type BillingKind = "monthly" | "secondary" | "kogs_fee" | "spot" | "collab" | "other";
export type BillingStatus = "draft" | "issued" | "needs_check" | "paid" | "void";
export type AllocStatus = "not_billed" | "awaiting_payment" | "eligible" | "paid_out" | "excluded";

export interface BillingLine {
  key?: string; label: string; qty: number; unit: number; amount?: number;
  allocate?: boolean; creatorId?: string | null; ratio?: number; ledgerNo?: string | null; secondaryId?: string | null;
}
export interface BrandBilling {
  id: string; billingNo: string | null; brandId: string | null; party: string | null; yearMonth: string; kind: BillingKind;
  issuedOn: string | null; dueOn: string | null; currency: string; docLang: "ja" | "en"; sendVia: "mail" | "slack" | "line" | null;
  bank: string | null; taxApplicable: boolean; taxRate: number; lines: BillingLine[];
  amountExTax: number; tax: number; amountTotal: number; payerKana: string | null; status: BillingStatus;
  replacesNo: string | null; mergedFromNos: string[]; voidReason: string | null;
  paidOn: string | null; paidAmount: number | null; paymentId: string | null; note: string | null;
}
export interface BillingPayment {
  id: string; paidOn: string; amount: number; bank: string | null; payerName: string | null;
  status: "confirmed" | "needs_check" | "canceled"; expectedAmount: number | null; diff: number | null; reason: string | null;
}
export interface KogsStaff { id: string; kind: "base" | "staff"; name: string; monthlyFee: number; startDate: string | null; endDate: string | null; note: string | null; sort: number }
export interface Allocation {
  id: string; ledgerNo: string; billingId: string | null; billingNo: string | null; brandId: string | null; brandLabel: string | null;
  kind: string; target: string | null; creatorId: string; yearMonth: string | null; ratio: number; rule: "claim" | "paid";
  claimExTax: number | null; basePaid: number | null; allocExTax: number; tax: number; allocTotal: number; status: AllocStatus;
  settlementRound: number | null; payoutInvoiceNo: string | null; paidOutOn: string | null; brandPaidOn: string | null;
  advance: boolean; advanceReason: string | null; note: string | null;
}

export const KIND_LABEL: Record<BillingKind, string> = {
  monthly: "월 정액", secondary: "2차 이용", kogs_fee: "KOGS 수수료", spot: "이벤트", collab: "콜라보 판매 수익", other: "기타",
};
export const STATUS_LABEL: Record<BillingStatus, string> = {
  draft: "발행 전", issued: "청구", needs_check: "확인 필요", paid: "입금 완료", void: "무효",
};
export const ALLOC_LABEL: Record<AllocStatus, string> = {
  not_billed: "청구 전", awaiting_payment: "입금 대기", eligible: "배분 대상", paid_out: "지급 완료", excluded: "대상 외",
};

// 예시 화면(미리보기) 중에는 저장하지 않음
let sampleMode = false;
export const setSampleMode = (on: boolean) => { sampleMode = on; };
function guard() {
  if (sampleMode) throw new Error("예시 화면에서는 저장되지 않아요");
  if (!isDb()) throw new Error("DB에 연결된 경우에만 저장할 수 있습니다");
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const num = (v: unknown) => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown) => (v == null ? null : Number(v));

const mapBilling = (r: Row): BrandBilling => ({
  id: r.id, billingNo: r.billing_no, brandId: r.brand_id, party: r.party, yearMonth: r.year_month, kind: r.kind,
  issuedOn: r.issued_on, dueOn: r.due_on, currency: r.currency ?? "JPY", docLang: r.doc_lang ?? "ja", sendVia: r.send_via,
  bank: r.bank, taxApplicable: r.tax_applicable !== false, taxRate: num(r.tax_rate ?? 0.1),
  lines: (r.lines ?? []).map((l: Row) => ({ ...l, qty: num(l.qty ?? 1), unit: num(l.unit), amount: num(l.amount) })),
  amountExTax: num(r.amount_ex_tax), tax: num(r.tax), amountTotal: num(r.amount_total), payerKana: r.payer_kana, status: r.status,
  replacesNo: r.replaces_no, mergedFromNos: r.merged_from_nos ?? [], voidReason: r.void_reason,
  paidOn: r.paid_on, paidAmount: numOrNull(r.paid_amount), paymentId: r.payment_id, note: r.note,
});
const mapPayment = (r: Row): BillingPayment => ({
  id: r.id, paidOn: r.paid_on, amount: num(r.amount), bank: r.bank, payerName: r.payer_name, status: r.status,
  expectedAmount: numOrNull(r.expected_amount), diff: numOrNull(r.diff), reason: r.reason,
});
const mapStaff = (r: Row): KogsStaff => ({
  id: r.id, kind: r.kind, name: r.name, monthlyFee: num(r.monthly_fee), startDate: r.start_date, endDate: r.end_date, note: r.note, sort: r.sort ?? 0,
});
export const mapAllocation = (r: Row): Allocation => ({
  id: r.id, ledgerNo: r.ledger_no, billingId: r.billing_id, billingNo: r.billing_no, brandId: r.brand_id, brandLabel: r.brand_label,
  kind: r.kind, target: r.target, creatorId: r.creator_id, yearMonth: r.year_month, ratio: num(r.ratio ?? 50), rule: r.rule,
  claimExTax: numOrNull(r.claim_ex_tax), basePaid: numOrNull(r.base_paid), allocExTax: num(r.alloc_ex_tax), tax: num(r.tax), allocTotal: num(r.alloc_total),
  status: r.status, settlementRound: r.settlement_round, payoutInvoiceNo: r.payout_invoice_no, paidOutOn: r.paid_out_on, brandPaidOn: r.brand_paid_on,
  advance: !!r.advance, advanceReason: r.advance_reason, note: r.note,
});

// 표가 아직 없으면(SQL 실행 전) missing=true
const isMissing = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === "42P01" || e.code === "PGRST205" || /does not exist|Could not find the table/i.test(e.message ?? ""));

export interface BillingData { missing: boolean; sample?: boolean; billings: BrandBilling[]; payments: BillingPayment[]; staff: KogsStaff[]; allocations: Allocation[] }
export async function loadBillingData(): Promise<BillingData> {
  const empty: BillingData = { missing: false, billings: [], payments: [], staff: [], allocations: [] };
  if (!isDb()) return { ...empty, missing: true };
  const sb = getSupabase();
  const [b, p, s, a] = await Promise.all([
    sb.from("brand_billings").select("*").order("year_month", { ascending: false }).order("issued_on", { ascending: false }),
    sb.from("billing_payments").select("*").order("paid_on", { ascending: false }),
    sb.from("kogs_staff").select("*").order("sort").order("created_at"),
    sb.from("creator_allocations").select("*").order("ledger_no"),
  ]);
  if ([b, p, s, a].some((x) => isMissing(x.error))) return { ...empty, missing: true };
  const firstErr = [b, p, s, a].find((x) => x.error)?.error;
  if (firstErr) throw new Error(firstErr.message);
  return {
    missing: false,
    billings: (b.data ?? []).map(mapBilling), payments: (p.data ?? []).map(mapPayment),
    staff: (s.data ?? []).map(mapStaff), allocations: (a.data ?? []).map(mapAllocation),
  };
}

// 예시 화면용 데이터 (DB 작업 전 미리보기 · 저장되지 않음). 실제 브랜드·크리에이터 이름을 빌려 씀
export function sampleBillingData(brands: { id: string; name: string }[], creators: Creator[]): BillingData {
  const br = (n: string) => brands.find((b) => b.name.toLowerCase() === n.toLowerCase())?.id ?? null;
  const cr = (code: string, i: number) => creators.find((c) => c.code === code)?.id ?? creators[i]?.id ?? "";
  const base = { currency: "JPY", docLang: "ja" as const, sendVia: "mail" as const, taxRate: 0.1, replacesNo: null, mergedFromNos: [] as string[], voidReason: null, note: null, paidOn: null, paidAmount: null, paymentId: null };
  const billings: BrandBilling[] = [
    { ...base, id: "s1", billingNo: "INV-20261211-001", brandId: br("Optima"), party: "팀크리투스 (Team Creatus)", yearMonth: "2026-12", kind: "spot", issuedOn: "2026-12-11", dueOn: "2027-01-31", bank: "GMO", taxApplicable: true,
      lines: [{ key: "a", label: "ah!channel（メディアチーム）", qty: 1, unit: 200000, amount: 200000 }, { key: "b", label: "MERUMI 出演", qty: 1, unit: 100000, amount: 100000, allocate: true, creatorId: cr("CC001", 0) }, { key: "c", label: "MOMO 出演", qty: 1, unit: 100000, amount: 100000, allocate: true, creatorId: cr("CC011", 1) }],
      amountExTax: 400000, tax: 40000, amountTotal: 440000, payerKana: "ﾁｰﾑｸﾘﾄｩｽ", status: "issued" },
    { ...base, id: "s2", billingNo: "No.20261130-001", brandId: null, party: "KOGS", yearMonth: "2026-11", kind: "kogs_fee", issuedOn: "2026-11-30", dueOn: "2026-12-10", bank: "GMO", taxApplicable: true,
      lines: [{ key: "a", label: "基本業務委託手数料（2026年11月分）", qty: 1, unit: 5000000, amount: 5000000 }, { key: "b", label: "業務委託手数料 イ・サンス（2026年11月分）", qty: 1, unit: 700000, amount: 700000 }, { key: "c", label: "業務委託手数料 イ・スンファン（2026年11月分）", qty: 1, unit: 500000, amount: 500000 }],
      amountExTax: 6200000, tax: 620000, amountTotal: 6820000, payerKana: "KOGS", status: "paid", paidOn: "2026-12-08", paidAmount: 6820000, paymentId: "p1" },
    { ...base, id: "s3", billingNo: "INV-20261215-001", brandId: br("vidivici"), party: null, yearMonth: "2026-12", kind: "secondary", issuedOn: "2026-12-15", dueOn: "2027-01-15", bank: "SBJ", docLang: "en", taxApplicable: false,
      lines: [{ key: "a", label: "Secondary use (6 months)", qty: 1, unit: 60000, amount: 60000, allocate: true, creatorId: cr("CC006", 2) }],
      amountExTax: 60000, tax: 0, amountTotal: 60000, payerKana: "SHINSEGAE INTERNATIONAL", status: "needs_check", paymentId: "p2" },
  ];
  const payments: BillingPayment[] = [
    { id: "p1", paidOn: "2026-12-08", amount: 6820000, bank: "GMO", payerName: "KOGS", status: "confirmed", expectedAmount: 6820000, diff: 0, reason: null },
    { id: "p2", paidOn: "2026-12-22", amount: 58500, bank: "SBJ", payerName: "SHINSEGAE INTERNATIONAL INC", status: "needs_check", expectedAmount: 60000, diff: -1500, reason: null },
  ];
  const staff: KogsStaff[] = [
    { id: "k0", kind: "base", name: "基本業務委託手数料", monthlyFee: 5000000, startDate: null, endDate: null, note: null, sort: 0 },
    { id: "k1", kind: "staff", name: "イ・サンス", monthlyFee: 700000, startDate: null, endDate: null, note: null, sort: 1 },
    { id: "k2", kind: "staff", name: "イ・スンファン", monthlyFee: 500000, startDate: "2026-10-26", endDate: null, note: "2026-10-26 開始（10月分は日割）", sort: 2 },
  ];
  const al = (p: Partial<Allocation> & { ledgerNo: string; creatorId: string; allocTotal: number; allocExTax: number }): Allocation => ({
    id: p.ledgerNo, billingId: null, billingNo: null, brandId: null, brandLabel: null, kind: "secondary", target: null, yearMonth: "2026-11", ratio: 50, rule: "paid",
    claimExTax: null, basePaid: null, tax: p.allocTotal - p.allocExTax, status: "awaiting_payment", settlementRound: null, payoutInvoiceNo: null, paidOutOn: null, brandPaidOn: null,
    advance: false, advanceReason: null, note: null, ...p,
  });
  const allocations: Allocation[] = [
    al({ ledgerNo: "SEC-001", creatorId: cr("CC001", 0), billingNo: "INV-20261130-004", brandLabel: "WHIPPED（Semo Company）", target: "【二次利用】9月リール（PA広告1ヶ月）", rule: "claim", claimExTax: 17500, allocExTax: 8750, allocTotal: 9625, status: "paid_out", settlementRound: 1, payoutInvoiceNo: "INV-2026-11-CC001", paidOutOn: "2026-12-10", advance: true, advanceReason: "12/10 미입금 상태로 선지급" }),
    al({ ledgerNo: "SEC-003", creatorId: cr("CC002", 3), billingNo: "INV-20261009-001", brandLabel: "WHIPPED（Semo Company）", kind: "collab", target: "【コラボ販売収益】HINA コラボセット Qoo10メガ割第1弾", yearMonth: "2026-10", claimExTax: 336806, basePaid: 336806, allocExTax: 153094, allocTotal: 168403, status: "paid_out", settlementRound: 1, payoutInvoiceNo: "INV-2026-11-CC002", paidOutOn: "2026-12-10", brandPaidOn: "2026-10-14" }),
    al({ ledgerNo: "SEC-011", creatorId: cr("CC012", 4), brandLabel: "23yearsold", target: "11月リール 広告利用（Instagram）", claimExTax: 25000, allocExTax: 12500, allocTotal: 13750, status: "not_billed" }),
    al({ ledgerNo: "SEC-014", creatorId: cr("CC001", 0), billingId: "s1", billingNo: "INV-20261211-001", brandLabel: "Optima", kind: "spot", target: "MERUMI 出演", yearMonth: "2026-12", claimExTax: 100000, basePaid: 110000, allocExTax: 50000, allocTotal: 55000 }),
    al({ ledgerNo: "SEC-015", creatorId: cr("CC011", 1), billingId: "s1", billingNo: "INV-20261211-001", brandLabel: "Optima", kind: "spot", target: "MOMO 出演", yearMonth: "2026-12", claimExTax: 100000, basePaid: 110000, allocExTax: 50000, allocTotal: 55000 }),
    al({ ledgerNo: "SEC-016", creatorId: cr("CC006", 2), billingId: "s3", billingNo: "INV-20261215-001", brandLabel: "VIDIVICI", target: "Secondary use (6 months)", yearMonth: "2026-12", claimExTax: 60000, basePaid: 60000, allocExTax: 27273, allocTotal: 30000 }),
  ];
  return { missing: false, sample: true, billings, payments, staff, allocations };
}

// 크리에이터 본인 배분 행 (RLS: 본인 행만). 표가 없으면 null
export async function loadMyAllocations(creatorId: string): Promise<Allocation[] | null> {
  if (!isDb()) return null;
  const { data, error } = await getSupabase().from("creator_allocations").select("*").eq("creator_id", creatorId).order("ledger_no");
  if (error) { if (!isMissing(error)) console.warn("[allocations]", error.message); return null; }
  return (data ?? []).map(mapAllocation);
}

// 청구 기록 저장 — 입금 칸(paid_on·paid_amount·payment_id)은 보내지 않음. 상태는 발행 전/청구/무효만.
export async function saveBilling(b: BrandBilling, isNew: boolean): Promise<void> {
  guard();
  const row: Row = {
    billing_no: b.billingNo?.trim() || null, brand_id: b.brandId || null, party: b.party?.trim() || null, year_month: b.yearMonth, kind: b.kind,
    issued_on: b.issuedOn || null, due_on: b.dueOn || null, currency: b.currency || "JPY", doc_lang: b.docLang, send_via: b.sendVia || null,
    bank: b.bank || null, tax_applicable: b.taxApplicable, tax_rate: b.taxRate,
    lines: b.lines.map((l) => ({
      ...(l.key ? { key: l.key } : {}), label: l.label, qty: l.qty, unit: l.unit, amount: Math.round((l.qty || 0) * (l.unit || 0)),
      allocate: !!l.allocate && !!l.creatorId, creatorId: l.creatorId || null, ratio: l.ratio ?? 50,
      ledgerNo: l.ledgerNo || null, secondaryId: l.secondaryId || null,
    })),
    payer_kana: b.payerKana?.trim() || null, replaces_no: b.replacesNo?.trim() || null,
    merged_from_nos: b.mergedFromNos.map((x) => x.trim()).filter(Boolean), void_reason: b.voidReason?.trim() || null, note: b.note?.trim() || null,
  };
  if (b.status === "draft" || b.status === "issued" || b.status === "void") row.status = b.status;
  else { delete row.lines; delete row.tax_applicable; delete row.tax_rate; } // 입금 처리된 청구: 줄·금액은 보내지 않음 (DB도 막음)
  const sb = getSupabase();
  const { error } = isNew ? await sb.from("brand_billings").insert(row) : await sb.from("brand_billings").update(row).eq("id", b.id);
  if (error) throw new Error(error.message);
}
export async function deleteBilling(id: string) {
  guard();
  const { error } = await getSupabase().from("brand_billings").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

// 입금 처리 — 관리자 화면 버튼도 CSV 대조와 같은 함수 사용
export interface MarkPaidResult { ok: boolean; status?: "paid" | "needs_check"; error?: string; message?: string; diff?: number; expected?: number; amount?: number; paymentId?: string }
export async function markPaid(arg: { billingIds?: string[]; paymentId?: string; paidOn?: string; amount?: number; bank?: string | null; payerName?: string | null; confirmMismatch?: boolean; reason?: string }): Promise<MarkPaidResult> {
  guard();
  const { data, error } = await getSupabase().rpc("ccos_sync_billing_mark_paid", { p: arg });
  if (error) throw new Error(error.message);
  return data as MarkPaidResult;
}
export async function undoPayment(paymentId: string, reason: string): Promise<{ ok: boolean; error?: string; warning?: string }> {
  guard();
  const { data, error } = await getSupabase().rpc("ccos_sync_billing_undo_payment", { p: { paymentId, reason } });
  if (error) throw new Error(error.message);
  return data;
}

// KOGS 파견 인원
export async function saveKogsStaff(s: KogsStaff, isNew: boolean) {
  guard();
  const row = { kind: s.kind, name: s.name.trim(), monthly_fee: s.monthlyFee, start_date: s.startDate || null, end_date: s.endDate || null, note: s.note?.trim() || null, sort: s.sort };
  const sb = getSupabase();
  const { error } = isNew ? await sb.from("kogs_staff").insert(row) : await sb.from("kogs_staff").update({ ...row, updated_at: new Date().toISOString() }).eq("id", s.id);
  if (error) throw new Error(error.message);
}
export async function deleteKogsStaff(id: string) {
  guard();
  const { error } = await getSupabase().from("kogs_staff").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

// 배분 행: 선지급 표시·지급 완료·대상 외 (금액은 바꾸지 않음 — 계산은 DB에서만)
export async function patchAllocation(id: string, fields: Row) {
  guard();
  const { error } = await getSupabase().from("creator_allocations").update(fields).eq("id", id);
  if (error) throw new Error(error.message);
}

/* ── KOGS 일할 계산 (역일 기준: 월 수수료 × 해당 일수 ÷ 그 달 일수, 1엔 미만 반올림) ── */
export const daysInMonth = (ym: string) => new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate();
export function kogsLines(staff: KogsStaff[], ym: string): BillingLine[] {
  const dim = daysInMonth(ym);
  const first = `${ym}-01`, last = `${ym}-${String(dim).padStart(2, "0")}`;
  const m = +ym.slice(5, 7);
  const out: BillingLine[] = [];
  for (const s of [...staff].sort((a, b) => (a.kind === "base" ? -1 : 0) - (b.kind === "base" ? -1 : 0) || a.sort - b.sort)) {
    const from = s.startDate && s.startDate > first ? s.startDate : first;
    const to = s.endDate && s.endDate < last ? s.endDate : last;
    if (from > to) continue;
    const days = +to.slice(8, 10) - +from.slice(8, 10) + 1;
    const full = days === dim;
    const amount = full ? s.monthlyFee : Math.round(s.monthlyFee * days / dim);
    const label = s.kind === "base"
      ? `${s.name}（${ym.slice(0, 4)}年${m}月分）`
      : `業務委託手数料 ${s.name}（${ym.slice(0, 4)}年${m}月分${full ? "" : `・日割 ${m}/${+from.slice(8, 10)}〜${m}/${+to.slice(8, 10)} ${days}/${dim}日`}）`;
    out.push({ label, qty: 1, unit: amount, amount, allocate: false });
  }
  return out;
}
export const nextMonth = (ym: string) => { const d = new Date(+ym.slice(0, 4), +ym.slice(5, 7), 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
export const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/* ── 台帳 형식 CSV (二次利用料_配分台帳.xlsx 와 같은 칸 순서) ── */
export const LEDGER_HEADERS = ["管理No", "ブランド", "ブランド請求書No.", "対象コンテンツ・条件", "ID", "氏名", "請求額(税抜)", "配分額(税抜)", "消費税", "配分額(税込)", "ステータス", "精算回", "合算先請求書", "振込日", "ブランド入金", "根拠・備考", "重複チェック"];
const slashDate = (d?: string | null) => (d ? d.slice(0, 10).replace(/-/g, "/") : "");
const csvCell = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function ledgerCsv(rows: Allocation[], creators: Creator[], brandName: (id: string | null) => string | null): string {
  const byId = new Map(creators.map((c) => [c.id, c]));
  const dupKey = (a: Allocation) => `${a.billingNo ?? ""}|${a.creatorId}|${a.target ?? ""}`;
  const counts = new Map<string, number>();
  for (const a of rows) if (a.billingNo) counts.set(dupKey(a), (counts.get(dupKey(a)) ?? 0) + 1);
  const lines = [LEDGER_HEADERS.join(",")];
  for (const a of [...rows].sort((x, y) => x.ledgerNo.localeCompare(y.ledgerNo, undefined, { numeric: true }))) {
    const c = byId.get(a.creatorId);
    const name = c ? (c.nameKanji ? `${c.nameKanji}${c.nameEn ? ` (${c.nameEn})` : ""}` : c.name) : "";
    const status = a.status === "paid_out" ? "精算済" : a.status === "excluded" ? "対象外" : "未精算";
    const brandPaid = a.brandPaidOn ? `入金済 ${slashDate(a.brandPaidOn)}` : a.status === "not_billed" || !a.billingNo ? "未請求" : "未入金";
    const billNo = a.billingNo ?? (a.yearMonth ? `（${+a.yearMonth.slice(5, 7)}月分 未請求）` : "（未請求）");
    lines.push([
      a.ledgerNo, a.brandLabel ?? brandName(a.brandId) ?? "", billNo, a.target ?? "", c?.code ?? "", name,
      a.claimExTax ?? "", a.allocExTax, a.tax, a.allocTotal, status, a.settlementRound ? `第${a.settlementRound}回` : "",
      a.payoutInvoiceNo ?? "", slashDate(a.paidOutOn), brandPaid,
      [a.note, a.advance ? `【先払い例外】${a.advanceReason ?? ""}` : ""].filter(Boolean).join(" "),
      a.billingNo && (counts.get(dupKey(a)) ?? 0) > 1 ? "重複" : "",
    ].map(csvCell).join(","));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}
export function downloadText(filename: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
