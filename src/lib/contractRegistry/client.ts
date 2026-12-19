"use client";
// 계약 관리 — 브라우저 쪽 호출. 실제 DB 모드에서는 모두 /api/contracts/* (서버가 열람자 확인·기록) 를 거침.
// 내 PC 연습용(예시 데이터) 모드에서는 아래 예시 계약으로 화면만 보여 줌 (저장해도 새로고침하면 사라짐).
import { getSupabase } from "@/lib/supabase/client";
import { isDb } from "@/lib/data/writes";
import { computeContractAlerts, effectiveState, todayJst, type ContractAlert, type CreatorFee, type EventType, type PartyContract, type PartyEvent } from "./types";

export class ContractForbidden extends Error { constructor() { super("forbidden"); } }

async function call<T>(path: string, body?: unknown): Promise<T> {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) throw new ContractForbidden();
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${session.access_token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  if (res.status === 403 || res.status === 401) throw new ContractForbidden();
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
  return j as T;
}

// ── 예시 데이터 (연습용 모드 전용) ──
const DEMO_VIEWERS = ["hmpark@81degree.com", "tehyoku@81degree.com", "y-iwakami@81degree.com", "yuta@81degree.com"];
let demo: { contracts: PartyContract[]; events: PartyEvent[] } | null = null;
function demoData() {
  if (demo) return demo;
  const t = todayJst();
  const plus = (n: number) => new Date(Date.parse(t) + n * 86400000).toISOString().slice(0, 10);
  const base = { creator_id: null, signed_on: null, fixed_amount: null, tax_mode: null, pay_cycle: "월말 마감 익월 10일", pr_cap: null, monthly_quota_contract: null, shift_per_week: null, shift_remote: null,
    work_title: null, billing_method: null, doc_url: "https://drive.google.com/", eformsign_doc_id: null, verified_at: null, verified_by: null, note: null, created_at: t, updated_at: t, updated_by: null } as const;
  const mk = (id: string, o: Partial<PartyContract>): PartyContract => ({ ...base, id, category: "creator", party_code: null, party_name: id, status: "active", start_date: null, end_date: null, sign_status: "signed", ...o });
  const contracts: PartyContract[] = [
    mk("c1", { party_code: "CC001", party_name: "merumi", start_date: "2026-04-27", end_date: plus(11), signed_on: "2026-04-27", sign_status: "unsigned", fixed_amount: 250000, tax_mode: "excl", monthly_quota_contract: 20, pr_cap: 3, shift_per_week: 3, shift_remote: false }),
    mk("c2", { party_code: "CC002", party_name: "hina", start_date: "2026-06-01", end_date: plus(11), signed_on: "2026-05-25", fixed_amount: 600000, tax_mode: "excl", monthly_quota_contract: 8, pr_cap: 2, shift_per_week: 2, shift_remote: true }),
    mk("c3", { party_code: "CC003", party_name: "rui", start_date: "2026-06-01", end_date: plus(11), signed_on: "2026-06-01", fixed_amount: 150000, tax_mode: "excl", monthly_quota_contract: 8, shift_per_week: 1 }),
    mk("c4", { party_code: "CC004", party_name: "momoco", start_date: "2026-07-01", end_date: plus(101), signed_on: "2026-06-28", fixed_amount: 300000, tax_mode: "incl", monthly_quota_contract: 15, shift_per_week: 1, doc_url: null }),
    mk("c5", { party_code: "CC009", party_name: "nanako", status: "ended", start_date: "2026-08-07", end_date: "2026-10-31", signed_on: "2026-08-07", fixed_amount: 100000, tax_mode: "excl" }),
    mk("c6", { party_code: "CC014", party_name: "rico", start_date: "2026-11-01", end_date: plus(11), signed_on: "2026-11-01", fixed_amount: 180000, tax_mode: "incl", shift_per_week: 1 }),
    mk("m1", { category: "media", party_code: "ME003", party_name: "ah!channel 편집", start_date: "2026-04-01", end_date: plus(190), signed_on: "2026-03-30", fixed_amount: 400000, tax_mode: "excl", monthly_quota_contract: 12 }),
    mk("o1", { category: "outsourcing", party_code: "OS001", party_name: "디자인 위탁 A", start_date: "2026-05-01", end_date: plus(-5), fixed_amount: 120000, tax_mode: "excl", work_title: "썸네일 디자인", billing_method: "월 정액 청구서", sign_status: "unknown" }),
    mk("s1", { category: "staff", party_code: "PM003", party_name: "운영 스태프 B", start_date: "2026-07-01", end_date: plus(190), signed_on: "2026-06-25", fixed_amount: 280000, tax_mode: "incl", shift_per_week: 3, shift_remote: true }),
  ];
  const ev = (id: string, contract_id: string, event_date: string, event_type: EventType, changes: PartyEvent["changes"], o: Partial<PartyEvent> = {}): PartyEvent =>
    ({ id, contract_id, event_date, event_type, changes, reason_tags: [], reason: null, doc_url: null, applied_at: event_date <= t ? event_date : null, created_by: "demo", created_at: event_date, ...o });
  const events: PartyEvent[] = [
    ev("e1", "c1", "2026-04-27", "initial", { fixed_amount: { before: null, after: 300000 }, monthly_quota_contract: { before: null, after: 30 } }, { reason: "최초 계약 등록", doc_url: "https://drive.google.com/" }),
    ev("e2", "c1", "2026-09-01", "cut", { fixed_amount: { before: 300000, after: 250000 }, monthly_quota_contract: { before: 30, after: 20 } }, { reason_tags: ["할당 미달", "외부PR 기여 낮음"] }),
    ev("e3", "c1", plus(12), "renewal", { end_date: { before: plus(11), after: "2027-12-31" } }, { doc_url: "https://www.eformsign.com/" }),
    ev("e4", "c2", "2026-06-01", "initial", { fixed_amount: { before: null, after: 500000 } }),
    ev("e5", "c2", "2026-10-01", "raise", { fixed_amount: { before: 500000, after: 600000 } }, { reason_tags: ["성과 반영"] }),
    ev("e6", "c2", plus(5), "change", { shift_per_week: { before: 2, after: 3 } }, { reason_tags: ["조건 협의"] }),
  ];
  demo = { contracts, events };
  return demo;
}
async function demoEmail(): Promise<string> {
  try { return JSON.parse(localStorage.getItem("creatoros.session") || "null")?.email ?? ""; } catch { return ""; }
}

// 열람자인지 + (열람자라면) CC별 월 보수 · 알림. 열람자가 아니면 null.
export async function getContractSummary(): Promise<{ fees: Record<string, CreatorFee>; alerts: ContractAlert[] } | null> {
  if (!isDb()) {
    if (!DEMO_VIEWERS.includes((await demoEmail()).toLowerCase())) return null;
    const d = demoData();
    return { fees: {}, alerts: computeContractAlerts(d.contracts, d.events) };
  }
  try { return await call("/api/contracts/summary"); }
  catch (e) { if (e instanceof ContractForbidden) return null; console.warn("[contracts]", (e as Error).message); return null; }
}

export async function listContracts(): Promise<{ contracts: PartyContract[]; events: PartyEvent[] }> {
  if (!isDb()) {
    if (!DEMO_VIEWERS.includes((await demoEmail()).toLowerCase())) throw new ContractForbidden();
    const d = demoData();
    return { contracts: [...d.contracts], events: [...d.events] };
  }
  const r = await call<{ contracts: PartyContract[]; events: PartyEvent[] }>("/api/contracts/list");
  return { contracts: r.contracts.map(numify), events: r.events };
}
const numify = (c: PartyContract): PartyContract => ({ ...c, fixed_amount: c.fixed_amount != null ? Number(c.fixed_amount) : null, shift_per_week: c.shift_per_week != null ? Number(c.shift_per_week) : null });

export type NewEvent = { contractId: string; eventDate: string; eventType: EventType; changes: Record<string, { after: unknown }>; reasonTags: string[]; reason: string; docUrl: string; disableLogin?: boolean };
export async function registerEvent(x: NewEvent): Promise<void> {
  if (!isDb()) {
    const d = demoData(); const c = d.contracts.find((y) => y.id === x.contractId)!;
    const rec = c as unknown as Record<string, unknown>;
    const changes = Object.fromEntries(Object.entries(x.changes).map(([k, v]) => [k, { before: rec[k] ?? null, after: v.after }]));
    const applied = x.eventDate <= todayJst();
    d.events.unshift({ id: "e" + Date.now(), contract_id: c.id, event_date: x.eventDate, event_type: x.eventType, changes, reason_tags: x.reasonTags, reason: x.reason || null, doc_url: x.docUrl || null, applied_at: applied ? new Date().toISOString() : null, disable_login: !!x.disableLogin, created_by: "demo", created_at: new Date().toISOString() });
    if (applied) { for (const [k, v] of Object.entries(changes)) rec[k] = v.after; if (x.eventType === "end") c.status = "ended"; if (x.eventType === "renewal") c.status = "active"; }
    return;
  }
  await call("/api/contracts/event", x);
}
export async function createContract(p: Partial<PartyContract>): Promise<void> {
  if (!isDb()) {
    const d = demoData(); const id = "n" + Date.now(); const t = todayJst();
    d.contracts.push({ ...(d.contracts[0]), ...{ creator_id: null, signed_on: null, fixed_amount: null, tax_mode: null, pay_cycle: null, pr_cap: null, monthly_quota_contract: null, shift_per_week: null, shift_remote: null, work_title: null, billing_method: null, doc_url: null, eformsign_doc_id: null, note: null, start_date: null, end_date: null, sign_status: "unknown", status: "active" }, ...p, id, created_at: t, updated_at: t } as PartyContract);
    d.events.unshift({ id: "e" + id, contract_id: id, event_date: p.start_date || t, event_type: "initial", changes: {}, reason_tags: [], reason: "최초 계약 등록", doc_url: p.doc_url ?? null, applied_at: t, created_by: "demo", created_at: t });
    return;
  }
  await call("/api/contracts/create", p);
}
export async function updateContractInfo(id: string, fields: Partial<PartyContract>): Promise<void> {
  if (!isDb()) { const c = demoData().contracts.find((y) => y.id === id); if (c) Object.assign(c, fields); return; }
  await call("/api/contracts/update", { id, fields });
}
export { effectiveState };
