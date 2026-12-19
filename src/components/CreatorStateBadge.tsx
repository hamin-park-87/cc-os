"use client";
// 크리에이터 상태 배지 — 화면 전체에서 같은 이름·색: 계약중(초록) · 휴면(회색) · 계약종료(진회색)
import { T } from "@/lib/i18n";
import { creatorStateKey, CREATOR_STATE_UI, type CreatorStateKey } from "@/lib/creatorState";
import type { Creator } from "@/lib/types";

export function CreatorStateBadge({ c, state, small }: { c?: Pick<Creator, "status" | "dormant" | "contractState" | "contractEndedOn">; state?: CreatorStateKey; small?: boolean }) {
  const k = state ?? (c ? creatorStateKey(c) : "active");
  const ui = CREATOR_STATE_UI[k];
  return <span className={`pill ${ui.cls}`} style={small ? { fontSize: 10.5, padding: "2px 7px" } : undefined}><span className="d" />{T(ui.label)}</span>;
}
