// 크리에이터 상태 3단계: 계약중(초록) · 휴면(회색) · 계약종료(진회색)
// - 계약종료는 계약 관리에서만 정함 (creators.contract_state, 계약 관리 「종료」 등록 → DB가 자동 반영)
// - 휴면은 크리에이터 관리에서 수동 (creators.dormant) — 계약은 유지, 활동만 잠시 중단
// 이 파일은 다른 파일을 import 하지 않음 (테스트에서 바로 불러 쓰기 위해)

export type CreatorStateKey = "active" | "dormant" | "ended" | "preparing" | "on_hold";
type CreatorLike = { status?: string | null; dormant?: boolean; contractState?: "active" | "ended" | null; contractEndedOn?: string | null; contractEnd?: string | null };

export const isContractEnded = (c: CreatorLike) => c.contractState === "ended";

// 화면 배지에 쓸 상태 (계약종료가 휴면보다 우선)
export function creatorStateKey(c: CreatorLike): CreatorStateKey {
  if (isContractEnded(c)) return "ended";
  if (c.dormant) return "dormant";
  if (c.status === "preparing") return "preparing";
  if (c.status === "on_hold") return "on_hold";
  return "active";
}
export const CREATOR_STATE_UI: Record<CreatorStateKey, { label: string; cls: string }> = {
  active: { label: "계약중", cls: "p-ok" },
  dormant: { label: "휴면", cls: "p-plan" },
  ended: { label: "계약종료", cls: "p-ended" },
  preparing: { label: "계약준비", cls: "p-acc" },
  on_hold: { label: "보류", cls: "p-plan" },
};

const curMonth = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
// 계약이 끝난 달 (YYYY-MM). 종료일이 없으면 null
export function endedMonth(c: CreatorLike): string | null {
  const d = c.contractEndedOn || c.contractEnd || "";
  return /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : null;
}
// 그 달(ym)에 계약 대상인가: 계약종료면 종료한 달까지만. (지난 달 화면에는 그대로 남음)
// 종료일을 모르면 이번 달부터 빠짐.
export function inContractMonth(c: CreatorLike, ym: string): boolean {
  if (!isContractEnded(c)) return true;
  const em = endedMonth(c);
  return em ? ym <= em : ym < curMonth();
}
