"use client";
// 오리엔시트 카드 + 파일 미리보기 (관리자·브랜드·크리에이터 공용)
// 1줄 제목 / 2줄 브랜드·월·대상 CC / 문구(화면 언어 쪽, 자동 번역) / 파일 버튼(종류 아이콘 + 짧은 버튼, 파일명은 아래 작게)
// 미리보기: 엑셀·CSV는 브라우저에서 읽어 표로(시트 여러 개면 탭), PDF·이미지는 화면에서 바로. 서버에 새로 저장하지 않음.
import { useEffect, useState } from "react";
import type { OrientSheet } from "@/lib/types";
import { T, getLang } from "@/lib/i18n";
import { Modal } from "./Modal";
import { RowMenu, type RowMenuItem } from "./RowMenu";

type Kind = "sheet" | "csv" | "pdf" | "image" | "ppt" | "doc" | "other";
export function fileKind(name?: string | null, url?: string | null): Kind {
  const src = (name || url || "").toLowerCase().split("?")[0];
  const ext = src.includes(".") ? src.slice(src.lastIndexOf(".") + 1) : "";
  if (["xlsx", "xlsm", "xls"].includes(ext)) return "sheet";
  if (ext === "csv") return "csv";
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"].includes(ext)) return "image";
  if (["ppt", "pptx"].includes(ext)) return "ppt";
  if (["doc", "docx"].includes(ext)) return "doc";
  return "other";
}
const KIND_UI: Record<Kind, { icon: string; label: string }> = {
  sheet: { icon: "📊", label: "Excel 열기" }, csv: { icon: "📊", label: "CSV 열기" }, pdf: { icon: "📄", label: "PDF 열기" },
  image: { icon: "🖼", label: "이미지 열기" }, ppt: { icon: "📽", label: "PowerPoint 열기" }, doc: { icon: "📝", label: "Word 열기" }, other: { icon: "📎", label: "파일 열기" },
};
const canPreview = (k: Kind) => k === "sheet" || k === "csv" || k === "pdf" || k === "image";

// 화면 언어에 맞는 제목·문구. 번역본이 없거나 원문 언어 = 화면 언어면 원문.
export function orientText(r: OrientSheet, showOriginal = false): { title: string; desc: string | null; translated: boolean } {
  const lang = getLang();
  const trTitle = lang === "ja" ? r.titleJa : r.titleKo;
  const trDesc = lang === "ja" ? r.descriptionJa : r.descriptionKo;
  const hasTr = r.trStatus === "done" && !!r.srcLang && r.srcLang !== lang && !!trTitle;
  if (!hasTr || showOriginal) return { title: r.title, desc: r.description ?? null, translated: false };
  return { title: trTitle!, desc: r.description ? (trDesc || r.description) : null, translated: true };
}

export function OrientCard({ r, color, targets, menu }: { r: OrientSheet; color?: string; targets: string[]; menu: (RowMenuItem | false | null | undefined)[] }) {
  const [orig, setOrig] = useState(false);
  const [preview, setPreview] = useState(false);
  const tx = orientText(r, orig);
  const canToggle = orientText(r, false).translated;
  const kind = fileKind(r.fileName, r.fileUrl);
  const ui = KIND_UI[kind];
  return (
    <div className="card pad orient-card">
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <h3 className="orient-title">{tx.title}</h3>
        <span style={{ marginLeft: "auto", flex: "none" }}><RowMenu items={menu} /></span>
      </div>
      <div className="orient-meta">
        <span className="chip"><span className="sw" style={{ background: color ?? "var(--surface-3)" }} />{r.brandName}</span>
        <span>{r.yearMonth ? `${r.yearMonth.slice(0, 4)}. ${+r.yearMonth.slice(5)}${T("월")}` : "—"}</span>
        <span className="orient-cc">{T("대상 CC")}: {targets.length ? targets.join(", ") : T("배정 없음")}</span>
      </div>
      {tx.desc && <div className="orient-desc">{tx.desc}</div>}
      {canToggle && <div className="orient-tr">
        {tx.translated && <span className="orient-tr-tag">{T("자동 번역")}</span>}
        <button type="button" className="linkbtn" onClick={() => setOrig((v) => !v)}>{orig ? T("번역 보기") : T("원문 보기")}</button>
      </div>}
      {r.fileUrl && <div className="orient-file">
        <div className="orient-file-btns">
          <a className="btn" href={r.fileUrl} target="_blank" rel="noreferrer">{ui.icon} {T(ui.label)}</a>
          {canPreview(kind) && <button type="button" className="btn" onClick={() => setPreview(true)}>👁 {T("미리보기")}</button>}
        </div>
        {r.fileName && <div className="orient-fname" title={r.fileName}>{r.fileName}</div>}
      </div>}
      {preview && r.fileUrl && <OrientPreview url={r.fileUrl} name={tx.title} kind={kind} onClose={() => setPreview(false)} />}
    </div>
  );
}

const MAX_ROWS = 500, MAX_COLS = 50;
type SheetData = { name: string; rows: string[][]; cut: boolean };

// 표 데이터 정리: 끝쪽 빈 줄·빈 칸 제거, 너무 크면 앞부분만
function tidy(rows: unknown[][]): { rows: string[][]; cut: boolean } {
  const s = rows.map((r) => (r ?? []).map((v) => (v == null ? "" : String(v))));
  while (s.length && s[s.length - 1].every((v) => !v.trim())) s.pop();
  let w = 0;
  for (const r of s) for (let i = r.length - 1; i >= 0; i--) if (r[i].trim()) { w = Math.max(w, i + 1); break; }
  const cut = s.length > MAX_ROWS || w > MAX_COLS;
  return { rows: s.slice(0, MAX_ROWS).map((r) => Array.from({ length: Math.min(w, MAX_COLS) }, (_, i) => r[i] ?? "")), cut };
}
// CSV: UTF-8로 읽고, 깨지면 Shift_JIS(일본 엑셀 기본)로 다시 읽음
function decodeCsv(buf: ArrayBuffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^﻿/, ""); }
  catch { try { return new TextDecoder("shift_jis").decode(buf); } catch { return new TextDecoder("utf-8").decode(buf); } }
}

function OrientPreview({ url, name, kind, onClose }: { url: string; name: string; kind: Kind; onClose: () => void }) {
  const [sheets, setSheets] = useState<SheetData[] | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState(0);
  useEffect(() => {
    if (kind !== "sheet" && kind !== "csv") return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(String(res.status));
        const buf = await res.arrayBuffer();
        const XLSX = await import("xlsx");
        const wb = kind === "csv" ? XLSX.read(decodeCsv(buf), { type: "string", raw: true }) : XLSX.read(buf, { type: "array", cellDates: true });
        const out: SheetData[] = wb.SheetNames.map((n) => {
          const t = tidy(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[n], { header: 1, raw: false, defval: "", blankrows: true }));
          return { name: n, ...t };
        });
        if (alive) setSheets(out);
      } catch (e) { if (alive) setErr((e as Error).message || "error"); }
    })();
    return () => { alive = false; };
  }, [url, kind]);

  const cur = sheets?.[tab];
  return (
    <Modal title={`👁 ${name}`} onClose={onClose} width={1100}>
      <div className="orient-pv-note">
        <span>{kind === "sheet" || kind === "csv" ? T("매크로·엑셀 안의 이미지·도형은 미리보기에 나오지 않아요. 완전한 내용은 파일로 확인하세요.") : T("완전한 내용은 파일로 확인하세요.")}</span>
        <a className="btn sm" href={url} target="_blank" rel="noreferrer">⬇ {T("파일 열기")}</a>
      </div>
      {kind === "pdf" && <iframe src={url} title={name} className="orient-pv-frame" />}
      {kind === "image" && <div style={{ textAlign: "center" }}>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={url} alt={name} style={{ maxWidth: "100%", height: "auto", borderRadius: 8 }} /></div>}
      {(kind === "sheet" || kind === "csv") && (err ? <div className="placeholder">{T("미리보기를 불러오지 못했어요. 파일을 열어서 확인하세요.")}</div>
        : !sheets ? <div className="placeholder">{T("불러오는 중…")}</div>
        : <>
          {sheets.length > 1 && <div className="orient-pv-tabs" role="tablist">
            {sheets.map((s, i) => <button key={i} type="button" role="tab" aria-selected={i === tab} className={i === tab ? "active" : ""} onClick={() => setTab(i)}>{s.name}</button>)}
          </div>}
          {!cur || !cur.rows.length ? <div className="placeholder">{T("이 시트는 비어 있어요.")}</div> :
            <div className="orient-pv-table">
              <table><tbody>
                {cur.rows.map((row, i) => <tr key={i}><th>{i + 1}</th>{row.map((v, j) => <td key={j}>{v}</td>)}</tr>)}
              </tbody></table>
            </div>}
          {cur?.cut && <div style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 6 }}>{T("앞부분만 표시했어요 (최대 500줄·50칸).")}</div>}
        </>)}
    </Modal>
  );
}
