"use client";
// 표 줄 끝 「…」 메뉴 — 줄마다 늘어선 버튼을 한 곳에 묶는다 (제작 일정·PR 안건·브랜드 관리·의뢰사·청구 현황 공용).
// 메뉴 창은 화면 기준(fixed)으로 띄워서, 표가 가로 스크롤 상자 안에 있어도 잘리지 않게 한다.
import { useEffect, useRef, useState } from "react";
import { T } from "@/lib/i18n";

export type RowMenuItem = {
  label: string;
  onClick?: () => void;
  href?: string;          // 새 탭으로 여는 링크
  danger?: boolean;       // 빨간 글씨 (삭제 등)
  disabled?: boolean;
  title?: string;
};

export function RowMenu({ items }: { items: (RowMenuItem | null | false | undefined)[] }) {
  const list = items.filter(Boolean) as RowMenuItem[];
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pos) return;
    const close = (e: Event) => { if (e.type !== "mousedown" || !wrap.current?.contains(e.target as Node)) setPos(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPos(null); };
    document.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [pos]);
  if (!list.length) return null;
  function toggle(e: React.MouseEvent<HTMLButtonElement>) {
    if (pos) { setPos(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
  }
  return <span className="rm" ref={wrap}>
    <button type="button" className="rm-more" aria-label={T("더보기")} aria-haspopup="menu" aria-expanded={!!pos} onClick={toggle}>⋯</button>
    {pos && <span className="rm-pop" role="menu" style={{ top: pos.top, right: pos.right }}>
      {list.map((it, i) => it.href
        ? <a key={i} role="menuitem" className={`rm-item${it.danger ? " danger" : ""}`} href={it.href} target="_blank" rel="noreferrer" title={it.title} onClick={() => setPos(null)}>{it.label}</a>
        : <button key={i} type="button" role="menuitem" className={`rm-item${it.danger ? " danger" : ""}`} disabled={it.disabled} title={it.title}
            onClick={() => { setPos(null); it.onClick?.(); }}>{it.label}</button>)}
    </span>}
  </span>;
}
