"use client";
// 계약 카드 (크리에이터 = 계약 조건 확인 / 브랜드 = 계약 현황) — 저장·照合·이력 + 상태 판단 헬퍼.
// DB 칸은 supabase/contract_cards.sql. 실행 전이면 계약 칸이 undefined → 화면은 「DB 작업 필요」 안내.
import { getSupabase } from "@/lib/supabase/client";
import { isDb } from "@/lib/data/writes";
import type { Brand, Creator } from "@/lib/types";

// ── 상태 ──
export type ContractState = "verified" | "needs" | "nolink" | "nodb";
export function contractState(x: { contractDocUrl?: string | null; contractVerifiedAt?: string | null }): ContractState {
  if (x.contractDocUrl === undefined) return "nodb";
  if (!x.contractDocUrl) return "nolink";
  return x.contractVerifiedAt ? "verified" : "needs";
}
export const CONTRACT_STATE_UI: Record<ContractState, { label: string; pill: string }> = {
  verified: { label: "계약서와 대조 완료", pill: "p-ok" },
  needs: { label: "대조 필요", pill: "p-warn" },
  nolink: { label: "계약서 링크 없음", pill: "p-plan" },
  nodb: { label: "—", pill: "p-plan" },
};
const today0 = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime(); };
// 만료까지 남은 일수. 크리에이터는 날짜(YYYY-MM-DD), 브랜드는 월(YYYY-MM → 그 달 말일)
export function daysToEnd(end?: string | null): number | null {
  if (!end) return null;
  let t: number;
  if (/^\d{4}-\d{2}$/.test(end)) { const [y, m] = end.split("-").map(Number); t = new Date(y, m, 0).getTime(); }
  else { const d = new Date(end.slice(0, 10) + "T00:00:00"); if (isNaN(d.getTime())) return null; t = d.getTime(); }
  return Math.round((t - today0()) / 86400000);
}
// 만료 30일 전부터 「まもなく満了」, 지나면 「満了」
export function expiryState(end?: string | null): "soon" | "ended" | null {
  const d = daysToEnd(end);
  if (d == null) return null;
  if (d < 0) return "ended";
  return d <= 30 ? "soon" : null;
}

async function myEmail(): Promise<string> {
  if (!isDb()) return "demo";
  const { data } = await getSupabase().auth.getUser();
  return data.user?.email ?? "";
}
const curMonth = () => new Date().toLocaleDateString("sv-SE").slice(0, 7);

// ── 크리에이터 ──
export type CreatorContract = Pick<Creator, "contractSignedOn" | "contractDate" | "contractEnd" | "monthlyQuota" | "prCap" | "shiftPerWeek" | "shiftRemote" | "fixedCost" | "fixedCostTax" | "payCycle" | "contractDocUrl">;
const C_COL: Record<keyof CreatorContract, string> = {
  contractSignedOn: "contract_signed_on", contractDate: "contract_date", contractEnd: "contract_end", monthlyQuota: "monthly_quota",
  prCap: "pr_cap", shiftPerWeek: "shift_per_week", shiftRemote: "shift_remote", fixedCost: "fixed_cost", fixedCostTax: "fixed_cost_tax",
  payCycle: "pay_cycle", contractDocUrl: "contract_doc_url",
};
export const CREATOR_CONTRACT_KEYS = Object.keys(C_COL) as (keyof CreatorContract)[];
const norm = (v: unknown) => (v === "" || v === undefined ? null : v);

// 계약 조건 저장: 바뀐 칸만 저장 + 변경 이력(사유 필수·적용 시작 월). 월 게시 건수가 바뀌면 평가용 creator_quota_periods에도 기록.
// 반환: 실제로 바뀐 칸 수
export async function saveCreatorContract(c: Creator, next: CreatorContract, reason: string, fromMonth: string): Promise<number> {
  if (!reason.trim()) throw new Error("변경 사유를 입력해주세요");
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  const row: Record<string, unknown> = {};
  for (const k of CREATOR_CONTRACT_KEYS) {
    const before = norm(c[k]), after = norm(next[k]);
    if (before === after) continue;
    changes[C_COL[k]] = { before, after };
    row[C_COL[k]] = k === "fixedCost" ? Number(after ?? 0) : after;
  }
  const n = Object.keys(row).length;
  if (!n) return 0;
  if (isDb()) {
    const sb = getSupabase();
    const { error } = await sb.from("creators").update(row).eq("id", c.id);
    if (error) throw error;
    const by = await myEmail();
    const { error: hErr } = await sb.from("creator_contract_changes").insert({ creator_id: c.id, from_month: fromMonth || curMonth(), changes, reason: reason.trim(), changed_by: by });
    if (hErr) console.warn("[contract history]", hErr.message);
    if ("monthly_quota" in row && row.monthly_quota != null) {
      const { error: qErr } = await sb.from("creator_quota_periods").upsert(
        { creator_id: c.id, from_month: fromMonth || curMonth(), quota: Number(row.monthly_quota), note: reason.trim() }, { onConflict: "creator_id,from_month" });
      if (qErr) console.warn("[quota period]", qErr.message);
    }
  }
  for (const k of CREATOR_CONTRACT_KEYS) (c as unknown as Record<string, unknown>)[k] = k === "fixedCost" ? Number(norm(next[k]) ?? 0) : norm(next[k]);
  c.contractVerifiedAt = null; c.contractVerifiedBy = null; // DB 트리거와 같은 규칙: 계약 칸이 바뀌면 照合 해제
  return n;
}
export async function verifyCreatorContract(c: Creator): Promise<void> {
  const at = new Date().toISOString(), by = await myEmail();
  if (isDb()) { const { error } = await getSupabase().from("creators").update({ contract_verified_at: at, contract_verified_by: by }).eq("id", c.id); if (error) throw error; }
  c.contractVerifiedAt = at; c.contractVerifiedBy = by;
}
export type ContractChange = { id: string; fromMonth: string | null; changes: Record<string, { before: unknown; after: unknown }>; reason: string | null; by: string | null; at: string };
export async function getCreatorContractChanges(creatorId: string): Promise<ContractChange[]> {
  if (!isDb()) return [];
  const { data, error } = await getSupabase().from("creator_contract_changes").select("id, from_month, changes, reason, changed_by, changed_at").eq("creator_id", creatorId).order("changed_at", { ascending: false }).limit(30);
  if (error) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any) => ({ id: r.id, fromMonth: r.from_month, changes: r.changes ?? {}, reason: r.reason, by: r.changed_by, at: r.changed_at }));
}

// ── 브랜드 ──
export type BrandContract = Pick<Brand, "brandType" | "contractStart" | "contractEnd" | "monthlyQuota" | "monthlyAmount" | "billingParty" | "contractDocUrl">;
const B_COL: Record<keyof BrandContract, string> = {
  brandType: "brand_type", contractStart: "contract_start", contractEnd: "contract_end", monthlyQuota: "monthly_quota",
  monthlyAmount: "monthly_amount", billingParty: "billing_party", contractDocUrl: "contract_doc_url",
};
export const BRAND_CONTRACT_KEYS = Object.keys(B_COL) as (keyof BrandContract)[];
export async function saveBrandContract(b: Brand, next: BrandContract): Promise<number> {
  const row: Record<string, unknown> = {};
  for (const k of BRAND_CONTRACT_KEYS) { const before = norm(b[k]), after = norm(next[k]); if (before !== after) row[B_COL[k]] = after; }
  if (row.brand_type == null && "brand_type" in row) row.brand_type = "paid";
  const n = Object.keys(row).length;
  if (!n) return 0;
  if (isDb()) { const { error } = await getSupabase().from("brands").update(row).eq("id", b.id); if (error) throw error; }
  for (const k of BRAND_CONTRACT_KEYS) (b as unknown as Record<string, unknown>)[k] = norm(next[k]);
  if (!b.brandType) b.brandType = "paid";
  b.contractVerifiedAt = null; b.contractVerifiedBy = null;
  return n;
}
export async function verifyBrandContract(b: Brand): Promise<void> {
  const at = new Date().toISOString(), by = await myEmail();
  if (isDb()) { const { error } = await getSupabase().from("brands").update({ contract_verified_at: at, contract_verified_by: by }).eq("id", b.id); if (error) throw error; }
  b.contractVerifiedAt = at; b.contractVerifiedBy = by;
}
// 기존 월별 계약 이력 (contract_changes, 월별 수량·금액 변경 시 DB가 자동 기록)
export type BrandMonthChange = { id: string; yearMonth: string; quotaBefore: number | null; quotaAfter: number | null; amountBefore: number | null; amountAfter: number | null; note: string | null; at: string };
export async function getBrandMonthChanges(brandId: string): Promise<BrandMonthChange[]> {
  if (!isDb()) return [];
  const { data, error } = await getSupabase().from("contract_changes").select("id, year_month, quota_before, quota_after, amount_before, amount_after, note, changed_at").eq("brand_id", brandId).order("changed_at", { ascending: false }).limit(10);
  if (error) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any) => ({ id: r.id, yearMonth: r.year_month, quotaBefore: r.quota_before, quotaAfter: r.quota_after, amountBefore: r.amount_before != null ? Number(r.amount_before) : null, amountAfter: r.amount_after != null ? Number(r.amount_after) : null, note: r.note, at: r.changed_at }));
}

// ── 종료 브랜드 숨김 (배정 관리·오리엔시트·제작 일정 브랜드 선택 공용) ──
// 선택 월에 계약 중 = 계약 시작월 ≤ 선택 월 ≤ 종료월 (비어 있으면 제한 없음)
export function brandActiveIn(b: Pick<Brand, "contractStart" | "contractEnd">, month: string): boolean {
  const s = (b.contractStart ?? "").slice(0, 7), e = (b.contractEnd ?? "").slice(0, 7);
  return (!s || s <= month) && (!e || month <= e);
}
const TYPE_ORDER: Record<string, number> = { paid: 0, kogs: 1, spot: 2 };
// 순서: 유상 → KOGS → 스폿, 각 안에서 이름순
export function sortBrands<T extends Pick<Brand, "name" | "brandType">>(list: T[]): T[] {
  return [...list].sort((a, b) => (TYPE_ORDER[a.brandType ?? "paid"] ?? 9) - (TYPE_ORDER[b.brandType ?? "paid"] ?? 9) || a.name.localeCompare(b.name));
}
