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

// ── 운영진 목록 숨김 규칙 (요청서 ⑥) ──────────────────────────────
// 운영진이 고르거나 보는 목록에는 지금 활동하는 CC만 보이고, 종료·휴면 CC는 「종료·휴면 포함」 버튼으로 펼친다.
// - 계약종료가 휴면보다 우선: 월이 있는 화면은 종료한 달까지 보임(inContractMonth), 월이 없는 화면은 바로 숨김
// - 휴면(계약 유지): 월과 관계없이 숨김
// ym 을 넘기면 「월이 있는 화면」, 생략하면 「월이 없는 화면」
export type HideReason = "종료" | "휴면";
export function hideReason(c: CreatorLike, ym?: string | null): HideReason | null {
  if (isContractEnded(c)) return ym && inContractMonth(c, ym) ? null : "종료";
  return c.dormant ? "휴면" : null;
}
export const isHiddenCreator = (c: CreatorLike, ym?: string | null) => hideReason(c, ym) !== null;

// 목록을 보이는 쪽 / 숨기는 쪽으로 나눔. keep(c)=true 인 항목(이미 선택·저장된 값)은 숨김 대상이어도 보이는 쪽에 둔다.
export function splitCreators<X extends CreatorLike>(list: X[], ym?: string | null, keep?: (c: X) => boolean): { shown: X[]; hidden: X[] } {
  const shown: X[] = [], hidden: X[] = [];
  for (const c of list) (!isHiddenCreator(c, ym) || keep?.(c) ? shown : hidden).push(c);
  return { shown, hidden };
}

// ── 새 배정·카드를 만들면 안 되는 CC (지난달 복사·제작 일정 생성·일정 등록) ──
// 대상 월(ym)에 계약이 없거나(종료한 달 이후, 또는 종료 예정일 이후) 지금 휴면이면 만들지 않는다.
export function noNewWorkReason(c: CreatorLike, ym: string): "계약종료" | "계약종료 예정" | "휴면" | null {
  if (isContractEnded(c)) return inContractMonth(c, ym) ? null : "계약종료";
  if (c.dormant) return "휴면";
  const e = c.contractEnd ?? "";
  if (/^\d{4}-\d{2}/.test(e) && ym > e.slice(0, 7)) return "계약종료 예정";
  return null;
}
// 카드 생성(제작 일정 생성·일정 등록) — 지금 종료·휴면인 CC는 과거 달이라도 만들지 않는다.
export function noNewCardReason(c: CreatorLike, ym: string): "계약종료" | "계약종료 예정" | "휴면" | null {
  if (isContractEnded(c)) return "계약종료";
  return noNewWorkReason(c, ym);
}

// ── 배정·카드를 새로 만들 때 종료·휴면 CC 빼기 (요청서 ⑥-3). 기존 배정·카드는 건드리지 않음 ──
type C = CreatorLike & { name: string };
type Asg = { creatorId: string; quota: number };
export type Excluded = { name: string; reason: string; count: number };

const byName = <X extends C>(creators: X[]) => new Map(creators.map((c) => [c.name, c]));

// 지난달 복사: 복사할 배정과 제외된 CC(이유)를 나눔
export function planCopyLastMonth<A extends Asg>(prevAsg: A[], creators: C[], month: string): { copy: A[]; excluded: Excluded[] } {
  const m = byName(creators);
  const copy: A[] = [], ex = new Map<string, Excluded>();
  for (const a of prevAsg) {
    const c = m.get(a.creatorId);
    const why = c ? noNewWorkReason(c, month) : null;
    if (!why) { copy.push(a); continue; }
    const e = ex.get(a.creatorId) ?? { name: a.creatorId, reason: why, count: 0 };
    e.count++; ex.set(a.creatorId, e);
  }
  return { copy, excluded: [...ex.values()] };
}

// 카드를 새로 만들어도 되는 CC인가 (제작 일정 생성·일정 등록 공용)
export function canCreateCard(creators: C[], name: string, month: string): boolean {
  const c = byName(creators).get(name);
  return !c || !noNewCardReason(c, month);
}

// 「일정 등록」: 배정 대비 부족한 카드 수. 만들 수 있는 것(gen)과 종료·휴면이라 빼는 것(blocked)으로 나눔
export function cardShortfall(asgs: Asg[], existingOf: (name: string) => number, creators: C[], month: string): { gen: number; blocked: number } {
  let gen = 0, blocked = 0;
  for (const a of asgs) {
    const n = Math.max(0, a.quota - existingOf(a.creatorId));
    if (canCreateCard(creators, a.creatorId, month)) gen += n; else blocked += n;
  }
  return { gen, blocked };
}
