"use client";
// 브랜드 선택 칸 — 선택 월에 계약 중인 브랜드만 보이고, 맨 아래 「終了したブランドも表示」로 종료 브랜드를 펼침.
// 그 달에 데이터(배정·오리엔·일정)가 있는 브랜드는 종료됐어도 보임(keep). 순서: 유상 → KOGS → 스폿, 각 안에서 이름순.
// (배정 관리·오리엔시트·제작 일정 공용)
import { useState } from "react";
import type { Brand } from "@/lib/types";
import { T } from "@/lib/i18n";
import { brandActiveIn, sortBrands } from "@/lib/contracts";

type B = Pick<Brand, "name" | "brandType" | "contractStart" | "contractEnd">;
const TOGGLE = "__toggle_ended__";

// month가 비어 있으면(전체 기간) 숨기지 않음
export function splitBrands<X extends B>(brands: X[], month: string | null | undefined, keep?: Set<string>): { active: X[]; ended: X[] } {
  const active: X[] = [], ended: X[] = [];
  for (const b of brands) (!month || brandActiveIn(b, month) || keep?.has(b.name) ? active : ended).push(b);
  return { active: sortBrands(active), ended: sortBrands(ended) };
}

export function BrandSelect({ brands, month, keep, value, onChange, allLabel, style, ariaLabel }: {
  brands: B[]; month: string | null | undefined; keep?: Set<string>; value: string; onChange: (v: string) => void;
  allLabel?: string; style?: React.CSSProperties; ariaLabel?: string;
}) {
  const { active, ended } = splitBrands(brands, month, keep);
  const [showEnded, setShowEnded] = useState(() => ended.some((b) => b.name === value));
  // 지금 선택된 브랜드가 숨겨지는 종료 브랜드면 그 하나는 계속 보여줌 (선택값이 사라지지 않게)
  const pinned = !showEnded ? ended.find((b) => b.name === value) : undefined;
  return (
    <select value={value} style={style} aria-label={ariaLabel ?? T("브랜드")}
      onChange={(e) => { if (e.target.value === TOGGLE) setShowEnded((v) => !v); else onChange(e.target.value); }}>
      {allLabel != null && <option value="">{allLabel}</option>}
      {active.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
      {pinned && <option value={pinned.name}>{pinned.name} ({T("종료")})</option>}
      {showEnded && ended.length > 0 && <optgroup label={T("종료된 브랜드")}>
        {ended.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
      </optgroup>}
      {ended.length > 0 && <option value={TOGGLE}>{showEnded ? `☑ ${T("종료된 브랜드도 표시")}` : `☐ ${T("종료된 브랜드도 표시")} (${ended.length})`}</option>}
    </select>
  );
}
