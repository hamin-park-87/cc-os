// 계약 관리(契約管理) — 열람 제한 데이터의 타입·라벨·계산 헬퍼 (데이터 자체는 없음: 서버 API로만 받음)
// DB: supabase/contract_registry.sql (party_contracts / party_contract_events)

export type PartyCategory = "creator" | "media" | "outsourcing" | "staff";
export type PartyStatus = "active" | "ended" | "pending";
export type SignStatus = "signed" | "unsigned" | "unknown";
export type EventType = "initial" | "raise" | "cut" | "renewal" | "change" | "end";

export interface PartyContract {
  id: string;
  category: PartyCategory;
  creator_id: string | null;
  party_code: string | null;
  party_name: string;
  status: PartyStatus;
  start_date: string | null;
  end_date: string | null;
  signed_on: string | null;
  sign_status: SignStatus;
  fixed_amount: number | null;
  tax_mode: "excl" | "incl" | null;
  pay_cycle: string | null;
  pr_cap: number | null;
  monthly_quota_contract: number | null;
  shift_per_week: number | null;
  shift_remote: boolean | null;
  work_title: string | null;
  billing_method: string | null;
  doc_url: string | null;
  eformsign_doc_id: string | null;
  verified_at: string | null;
  verified_by: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}
export interface PartyEvent {
  id: string;
  contract_id: string;
  event_date: string;
  event_type: EventType;
  changes: Record<string, { before: unknown; after: unknown }>;
  reason_tags: string[];
  reason: string | null;
  doc_url: string | null;
  applied_at: string | null;
  disable_login?: boolean;       // 「로그인 계정도 비활성화」를 체크한 종료
  created_by: string | null;
  created_at: string;
}
// 크리에이터 화면(급여·비용·평가 회수율)에 합쳐 쓰는 금액 — viewer에게만 내려감
export interface CreatorFee { fixedAmount: number | null; taxMode: "excl" | "incl" | null; payCycle: string | null }
export interface ContractAlert { kind: "expiring" | "unsigned" | "nodoc" | "scheduled" | "overdue"; contractId: string; name: string; code: string | null; date?: string | null; days?: number | null }

export const CATEGORY_TABS: { key: PartyCategory; label: string }[] = [
  { key: "creator", label: "크리에이터" }, { key: "media", label: "미디어" }, { key: "outsourcing", label: "업무위탁" }, { key: "staff", label: "운영" },
];
export const EVENT_LABEL: Record<EventType, string> = { initial: "최초 계약", raise: "인상", cut: "차감", renewal: "재계약", change: "조건 변경", end: "종료" };
export const REASON_TAGS = ["할당 미달", "외부PR 기여 낮음", "성과 반영", "조건 협의", "업무 범위 변경", "계약 만료"];

// 조건 변경 등록에서 고를 수 있는 항목 (DB의 _pc_allowed_keys 와 같은 목록)
export type FieldKind = "date" | "yen" | "int" | "num" | "bool" | "text" | "url" | "tax" | "sign" | "status";
export const FIELDS: { key: keyof PartyContract & string; label: string; kind: FieldKind; cats?: PartyCategory[] }[] = [
  { key: "fixed_amount", label: "월 보수", kind: "yen" },
  { key: "tax_mode", label: "세금", kind: "tax" },
  { key: "pay_cycle", label: "지급 주기", kind: "text" },
  { key: "start_date", label: "계약 시작", kind: "date" },
  { key: "end_date", label: "계약 종료", kind: "date" },
  { key: "monthly_quota_contract", label: "월 투고 건수", kind: "int", cats: ["creator", "media"] },
  { key: "pr_cap", label: "PR 상한", kind: "int", cats: ["creator", "media"] },
  { key: "shift_per_week", label: "출근 (주)", kind: "num", cats: ["creator", "staff"] },
  { key: "shift_remote", label: "리모트", kind: "bool", cats: ["creator", "staff"] },
  { key: "work_title", label: "업무명", kind: "text", cats: ["outsourcing"] },
  { key: "billing_method", label: "청구 방식", kind: "text", cats: ["outsourcing"] },
  { key: "signed_on", label: "체결일", kind: "date" },
  { key: "sign_status", label: "서명", kind: "sign" },
  { key: "doc_url", label: "계약서 링크", kind: "url" },
  { key: "eformsign_doc_id", label: "eformsign 문서 ID", kind: "text" },
];
export const fieldLabel = (k: string) => FIELDS.find((f) => f.key === k)?.label ?? (k === "status" ? "상태" : k);

// 날짜 계산 (일본 시간 기준 오늘)
export const todayJst = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
export function daysLeft(end: string | null | undefined, today = todayJst()): number | null {
  if (!end) return null;
  return Math.round((Date.parse(end.slice(0, 10)) - Date.parse(today)) / 86400000);
}
// 화면 상태: 계약종료(「종료」가 등록된 계약) / 종료일 경과(종료일이 지났는데 재계약·종료 등록이 없음 — 자동으로 끝내지 않음)
//          / 미서명 / 만료 임박(D-30) / 계약중 / 대기
export type ContractViewState = "ended" | "overdue" | "expiring" | "unsigned" | "active" | "pending";
export function effectiveState(c: Pick<PartyContract, "status" | "end_date" | "sign_status">, today = todayJst()): ContractViewState {
  const d = daysLeft(c.end_date, today);
  if (c.status === "ended") return "ended";
  if (d != null && d < 0) return "overdue";
  if (c.sign_status === "unsigned") return "unsigned";
  if (d != null && d <= 30) return "expiring";
  return c.status === "pending" ? "pending" : "active";
}

// 알림 5종: 30일 이내 만료 / 미서명 / 계약서 링크 없음 / 「예정」 이력 적용일 7일 이내
//          / 종료일이 지났는데 재계약도 종료도 등록되지 않음 (예정으로 등록돼 있으면 제외)
export function computeContractAlerts(contracts: PartyContract[], events: Pick<PartyEvent, "contract_id" | "event_date" | "applied_at" | "event_type">[], today = todayJst()): ContractAlert[] {
  const out: ContractAlert[] = [];
  const live = contracts.filter((c) => effectiveState(c, today) !== "ended");
  const pendingFix = new Set(events.filter((e) => !e.applied_at && (e.event_type === "renewal" || e.event_type === "end")).map((e) => e.contract_id));
  for (const c of live) {
    const d = daysLeft(c.end_date, today);
    if (d != null && d < 0 && !pendingFix.has(c.id)) out.push({ kind: "overdue", contractId: c.id, name: c.party_name, code: c.party_code, date: c.end_date, days: d });
    if (d != null && d >= 0 && d <= 30) out.push({ kind: "expiring", contractId: c.id, name: c.party_name, code: c.party_code, date: c.end_date, days: d });
    if (c.sign_status === "unsigned") out.push({ kind: "unsigned", contractId: c.id, name: c.party_name, code: c.party_code });
    if (!c.doc_url) out.push({ kind: "nodoc", contractId: c.id, name: c.party_name, code: c.party_code });
  }
  const byId = new Map(contracts.map((c) => [c.id, c]));
  for (const e of events) {
    if (e.applied_at) continue;
    const d = daysLeft(e.event_date, today);
    const c = byId.get(e.contract_id);
    if (c && d != null && d >= 0 && d <= 7) out.push({ kind: "scheduled", contractId: c.id, name: c.party_name, code: c.party_code, date: e.event_date, days: d });
  }
  return out;
}
