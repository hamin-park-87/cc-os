"use client";
// 인사이트 「데이터 받기」 (운영진 전용): CC와 기간을 골라 엑셀 파일 하나로
import { useState } from "react";
import { createPortal } from "react-dom";
import type { Creator } from "@/lib/types";
import { addDays, ARCHIVE_SINCE } from "@/lib/ig/rules";
import { withCode } from "@/lib/format";
import { getSupabase, supabaseConfigured } from "@/lib/supabase/client";
import { getLang, T } from "@/lib/i18n";
import { hiddenSuffix } from "./HiddenToggle";
import { Field, inp, Modal } from "./Modal";

export function ExportButton({ creators, current }: { creators: Creator[]; current: string }) {
  const [open, setOpen] = useState(false);
  return <><button type="button" className="btn sm" style={{ marginLeft: "auto" }} onClick={() => setOpen(true)}>{T("데이터 받기")}</button>{open && createPortal(<ExportModal creators={creators} current={current} onClose={() => setOpen(false)} />, document.body)}</>;
}
function ExportModal({ creators, current, onClose }: { creators: Creator[]; current: string; onClose: () => void }) {
  const yesterday = addDays(new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), -1);
  const [sel, setSel] = useState(() => new Set(current ? [current] : []));
  const [from, setFrom] = useState(ARCHIVE_SINCE), [to, setTo] = useState(yesterday), [clients, setClients] = useState(false);
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const ok = sel.size > 0 && from >= ARCHIVE_SINCE && from <= to && to <= yesterday;
  async function make() {
    setBusy(true); setErr("");
    try {
      if (!supabaseConfigured()) throw new Error(T("연습 모드에서는 받을 수 없어요"));
      const { data: { session } } = await getSupabase().auth.getSession();
      if (!session) throw new Error(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)"));
      const res = await fetch("/api/insights/export", { method: "POST", headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ creatorIds: creators.filter((c) => sel.has(c.id)).map((c) => c.id), from, to, includeClients: clients, lang: getLang() }) });
      if (!res.ok) throw new Error(T((await res.json().catch(() => ({}))).error || String(res.status)));
      const url = URL.createObjectURL(await res.blob()), a = document.createElement("a");
      a.href = url; a.download = `insight_${from}_${to}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
      onClose();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  return (<Modal title={T("데이터 받기")} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={!ok || busy} onClick={make}>{T(busy ? "만드는 중…" : "엑셀 파일 만들기")}</button></>}>
    <Field label={`CC (${sel.size})`}>
      <div style={{ display: "flex", gap: 8, marginBottom: 8 }}><button type="button" className="btn sm" onClick={() => setSel(new Set(creators.map((c) => c.id)))}>{T("모두 선택")}</button><button type="button" className="btn sm" onClick={() => setSel(new Set())}>{T("모두 해제")}</button></div>
      <div className="ins-pick">{creators.map((c) => <label key={c.id}><input type="checkbox" checked={sel.has(c.id)} onChange={() => toggle(c.id)} /> {withCode(c.name)}{hiddenSuffix(c)}</label>)}</div>
    </Field>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, margin: "14px 0" }}>
      <Field label={T("시작일")}><input type="date" style={inp} min={ARCHIVE_SINCE} max={to} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
      <Field label={T("종료일")}><input type="date" style={inp} min={from} max={yesterday} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
    </div>
    <label className="ins-check" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, marginBottom: 14 }}><input type="checkbox" checked={clients} onChange={(e) => setClients(e.target.checked)} /> {T("의뢰사·브랜드 이름도 넣기")}</label>
    <div className="note"><span><b>{T("CC 본인의 외부 사용 동의를 받은 데이터만 회사 밖으로 보내 주세요")}</b><br />{T("누가 언제 누구의 데이터를 받았는지 기록이 남아요.")}</span></div>
    {err && <div className="note" style={{ marginTop: 10, color: "var(--critical)" }}>{err}</div>}
  </Modal>);
}
