"use client";
// 「종료·휴면 포함 (N)」 버튼 — 운영진 목록에서 종료·휴면 CC를 펼칠 때 쓰는 공용 버튼 (요청서 ⑥)
// 숨긴 CC가 0명이면 버튼도 그리지 않음. 켜짐 상태는 화면 안에서만 기억(화면을 다시 열면 다시 숨김).
import { T } from "@/lib/i18n";
import { hideReason } from "@/lib/creatorState";
import type { Creator } from "@/lib/types";

export function HiddenToggle({ n, on, onChange, style }: { n: number; on: boolean; onChange: (v: boolean) => void; style?: React.CSSProperties }) {
  if (!n) return null;
  return <button type="button" className={`chip ${on ? "p-acc" : ""}`} style={{ cursor: "pointer", border: 0, ...style }} aria-pressed={on}
    onClick={() => onChange(!on)}>{on ? "☑" : "☐"} {T("종료·휴면 포함")} ({n})</button>;
}

type CLike = Pick<Creator, "dormant" | "contractState" | "contractEndedOn">;
// 숨김 대상인데 선택·저장돼 있어 보여 줄 때 이름 뒤에 붙이는 표시: 「 (종료)」·「 (휴면)」. 숨김 대상이 아니면 빈 문자열
export function hiddenSuffix(c: CLike | undefined | null, ym?: string | null): string {
  const r = c ? hideReason(c, ym) : null;
  return r ? ` (${T(r)})` : "";
}
