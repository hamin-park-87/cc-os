"use client";
// 계약 카드 — 크리에이터 관리 상세 / 브랜드 관리 상세 맨 위, 크리에이터 본인 프로필(읽기 전용).
// 「cc-os에 적힌 계약 조건이 실제 계약서(구글 드라이브)와 맞는가」를 한눈에: 상태 표시 + 「契約書と照合済み」 버튼 + 변경 이력.
import { useEffect, useState } from "react";
import type { Brand, BrandType, Creator } from "@/lib/types";
import { T } from "@/lib/i18n";
import { yen } from "@/lib/format";
import { inp } from "./Modal";
import {
  contractState, CONTRACT_STATE_UI, expiryState, daysToEnd,
  saveCreatorContract, verifyCreatorContract, getCreatorContractChanges, CREATOR_CONTRACT_KEYS, type CreatorContract, type ContractChange,
  saveBrandContract, verifyBrandContract, getBrandMonthChanges, BRAND_CONTRACT_KEYS, type BrandContract, type BrandMonthChange,
} from "@/lib/contracts";

const ymd = (s?: string | null) => (s ? String(s).slice(0, 10) : "");
const curMonth = () => new Date().toLocaleDateString("sv-SE").slice(0, 7);

export function ContractStatePill({ x, end }: { x: { contractDocUrl?: string | null; contractVerifiedAt?: string | null }; end?: string | null }) {
  const st = contractState(x);
  const ex = expiryState(end);
  if (st === "nodb" && !ex) return <span style={{ color: "var(--faint)" }}>—</span>;
  return <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
    {st !== "nodb" && <span className={`pill ${CONTRACT_STATE_UI[st].pill}`}><span className="d" />{T(CONTRACT_STATE_UI[st].label)}</span>}
    {ex && <span className={`pill ${ex === "ended" ? "p-plan" : "p-warn"}`}><span className="d" />{ex === "ended" ? T("계약 만료") : T("계약 곧 만료")}</span>}
  </span>;
}

function Item({ k, v, wide }: { k: string; v: React.ReactNode; wide?: boolean }) {
  return <div className={`ct-item${wide ? " wide" : ""}`}><div className="ct-k">{k}</div><div className="ct-v">{v ?? "—"}</div></div>;
}
const dash = (v: React.ReactNode) => (v === null || v === undefined || v === "" ? <span style={{ color: "var(--faint)" }}>—</span> : v);

function VerifyLine({ x, onVerify, busy }: { x: { contractDocUrl?: string | null; contractVerifiedAt?: string | null; contractVerifiedBy?: string | null }; onVerify: () => void; busy: boolean }) {
  const st = contractState(x);
  if (st === "verified") return <div className="ct-verify ok">✅ {T("계약서와 대조 완료")} · {ymd(x.contractVerifiedAt)} · {x.contractVerifiedBy}
    <button type="button" className="linkbtn" onClick={onVerify} disabled={busy} style={{ marginLeft: 8 }}>{T("다시 대조")}</button></div>;
  return <div className="ct-verify">
    <span>{st === "nolink" ? T("계약서 링크를 먼저 넣어주세요.") : T("계약서를 열어 아래 조건과 맞는지 확인한 뒤 눌러주세요.")}</span>
    <button type="button" className="btn acc sm" disabled={busy || st !== "needs"} onClick={onVerify}>✔ {T("계약서와 대조 완료")}</button>
  </div>;
}

function NoDb() {
  return <div className="card pad ct-card"><div className="ct-head"><b>📄 {T("계약 카드")}</b></div>
    <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{T("DB 작업이 아직 실행되지 않았어요")} — supabase/contract_cards.sql</div></div>;
}

const FIELD_LABEL: Record<string, string> = {
  contract_signed_on: "체결일", contract_date: "계약 시작", contract_end: "계약 종료", monthly_quota: "월 게시 건수", pr_cap: "81degree PR 상한",
  shift_per_week: "출근 (주)", shift_remote: "리모트", fixed_cost: "고정 보수", fixed_cost_tax: "세금 구분", pay_cycle: "지급일", contract_doc_url: "계약서 링크",
};
const fmtV = (v: unknown) => v === null || v === undefined || v === "" ? "—" : typeof v === "boolean" ? (v ? T("가능") : T("불가")) : v === "excl" ? T("세금 별도") : v === "incl" ? T("세금 포함") : String(v);

/* ── 크리에이터 ── */
export function CreatorContractCard({ creator: c, readonly, onSaved }: { creator: Creator; readonly?: boolean; onSaved?: () => void }) {
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);
  const [hist, setHist] = useState<ContractChange[] | null>(null);
  const [showHist, setShowHist] = useState(false);
  useEffect(() => { if (!readonly) getCreatorContractChanges(c.id).then(setHist); }, [c.id, readonly]);
  if (c.contractDocUrl === undefined && !readonly) return <NoDb />;
  const ex = expiryState(c.contractEnd);
  const left = daysToEnd(c.contractEnd);
  async function verify() {
    setBusy(true);
    try { await verifyCreatorContract(c); setTick((t) => t + 1); onSaved?.(); } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  const shift = c.shiftPerWeek != null || c.shiftRemote != null
    ? `${c.shiftPerWeek != null ? `${T("주")} ${c.shiftPerWeek}${T("회")}` : "—"}${c.shiftRemote != null ? ` · ${c.shiftRemote ? T("리모트 가능") : T("출근")}` : ""}` : null;
  const fee = c.fixedCost ? `${yen(c.fixedCost)}${c.fixedCostTax ? ` (${c.fixedCostTax === "excl" ? T("세금 별도") : T("세금 포함")})` : ""}` : null;
  return (
    <div className="card pad ct-card">
      <div className="ct-head">
        <b>📄 {T("계약 카드")}</b>
        {!readonly && <ContractStatePill x={c} />}
        {ex && <span className={`pill ${ex === "ended" ? "p-plan" : "p-warn"}`}><span className="d" />{ex === "ended" ? T("계약 만료") : `${T("계약 곧 만료")} · D-${left}`}</span>}
        {!readonly && <span className="ct-actions">
          {c.contractDocUrl && <a className="btn sm" href={c.contractDocUrl} target="_blank" rel="noreferrer">↗ {T("계약서 열기")}</a>}
          {!edit && <button type="button" className="btn sm" onClick={() => setEdit(true)}>{T("수정")}</button>}
        </span>}
      </div>
      {edit ? <CreatorContractForm c={c} onCancel={() => setEdit(false)} onDone={() => { setEdit(false); setTick((t) => t + 1); getCreatorContractChanges(c.id).then(setHist); onSaved?.(); }} /> : <>
        <div className="ct-grid">
          <Item k={T("체결일")} v={dash(ymd(c.contractSignedOn))} />
          <Item k={T("계약 기간")} v={c.contractDate || c.contractEnd ? `${ymd(c.contractDate) || "—"} ~ ${ymd(c.contractEnd) || "—"}` : dash(null)} />
          <Item k={T("월 게시 건수")} v={dash(c.monthlyQuota != null ? `${c.monthlyQuota}${T("건")}` : null)} />
          <Item k={T("그중 81degree PR 상한")} v={dash(c.prCap != null ? `${c.prCap}${T("건")}` : null)} />
          <Item k={T("출근 횟수")} v={dash(shift)} />
          <Item k={T("고정 보수")} v={dash(fee)} />
          <Item k={T("지급일")} v={dash(c.payCycle)} />
          {!readonly && <Item k={T("계약서 링크")} v={c.contractDocUrl ? <a href={c.contractDocUrl} target="_blank" rel="noreferrer" className="ct-link">{c.contractDocUrl}</a> : dash(null)} />}
        </div>
        {!readonly && <VerifyLine x={c} onVerify={verify} busy={busy} />}
        {readonly && <div style={{ fontSize: 11.5, color: "var(--faint)" }}>{T("계약 조건이 다르면 운영진에게 알려주세요.")}</div>}
      </>}
      {!readonly && !edit && hist && hist.length > 0 && <div className="ct-hist">
        <button type="button" className="linkbtn" onClick={() => setShowHist((v) => !v)}>{showHist ? "▾" : "▸"} {T("변경 이력")} ({hist.length})</button>
        {showHist && <ul>{hist.map((h) => <li key={h.id}>
          <b>{h.fromMonth ?? "—"}~</b> · {h.reason} <span style={{ color: "var(--faint)" }}>({ymd(h.at)} · {h.by})</span>
          <div className="ct-hist-ch">{Object.entries(h.changes).map(([k, v]) => `${T(FIELD_LABEL[k] ?? k)}: ${fmtV(v.before)} → ${fmtV(v.after)}`).join(" / ")}</div>
        </li>)}</ul>}
      </div>}
    </div>
  );
}

function CreatorContractForm({ c, onCancel, onDone }: { c: Creator; onCancel: () => void; onDone: () => void }) {
  const init = Object.fromEntries(CREATOR_CONTRACT_KEYS.map((k) => [k, c[k] ?? null])) as CreatorContract;
  const [f, setF] = useState<CreatorContract>(init);
  const [reason, setReason] = useState("");
  const [from, setFrom] = useState(curMonth());
  const [busy, setBusy] = useState(false);
  const up = <K extends keyof CreatorContract>(k: K, v: CreatorContract[K]) => setF((s) => ({ ...s, [k]: v }));
  const numOrNull = (v: string) => (v.trim() === "" ? null : Math.max(0, Number(v) || 0));
  async function save() {
    if (!reason.trim()) { alert(T("변경 사유를 입력해주세요")); return; }
    setBusy(true);
    try { const n = await saveCreatorContract(c, f, reason, from); if (!n) alert(T("바뀐 내용이 없어요.")); onDone(); }
    catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (<div className="ct-form">
    <div className="ct-grid">
      <label className="ct-item"><span className="ct-k">{T("체결일")}</span><input style={inp} type="date" value={ymd(f.contractSignedOn)} onChange={(e) => up("contractSignedOn", e.target.value || null)} /></label>
      <label className="ct-item"><span className="ct-k">{T("계약 시작")}</span><input style={inp} type="date" value={ymd(f.contractDate)} onChange={(e) => up("contractDate", e.target.value || null)} /></label>
      <label className="ct-item"><span className="ct-k">{T("계약 종료")}</span><input style={inp} type="date" value={ymd(f.contractEnd)} onChange={(e) => up("contractEnd", e.target.value || null)} /></label>
      <label className="ct-item"><span className="ct-k">{T("월 게시 건수")}</span><input style={inp} type="number" min={0} value={f.monthlyQuota ?? ""} onChange={(e) => up("monthlyQuota", numOrNull(e.target.value))} /></label>
      <label className="ct-item"><span className="ct-k">{T("그중 81degree PR 상한")}</span><input style={inp} type="number" min={0} value={f.prCap ?? ""} onChange={(e) => up("prCap", numOrNull(e.target.value))} /></label>
      <label className="ct-item"><span className="ct-k">{T("출근 횟수 (주 n회)")}</span><input style={inp} type="number" min={0} step={0.5} value={f.shiftPerWeek ?? ""} onChange={(e) => up("shiftPerWeek", numOrNull(e.target.value))} /></label>
      <label className="ct-item"><span className="ct-k">{T("리모트")}</span><select style={inp} value={f.shiftRemote == null ? "" : f.shiftRemote ? "1" : "0"} onChange={(e) => up("shiftRemote", e.target.value === "" ? null : e.target.value === "1")}>
        <option value="">—</option><option value="1">{T("리모트 가능")}</option><option value="0">{T("출근")}</option></select></label>
      <label className="ct-item"><span className="ct-k">{T("고정 보수 (¥/월)")}</span><input style={inp} type="number" min={0} value={f.fixedCost ?? ""} onChange={(e) => up("fixedCost", numOrNull(e.target.value) ?? 0)} /></label>
      <label className="ct-item"><span className="ct-k">{T("세금 구분")}</span><select style={inp} value={f.fixedCostTax ?? ""} onChange={(e) => up("fixedCostTax", (e.target.value || null) as CreatorContract["fixedCostTax"])}>
        <option value="">—</option><option value="excl">{T("세금 별도")}</option><option value="incl">{T("세금 포함")}</option></select></label>
      <label className="ct-item"><span className="ct-k">{T("지급일")}</span><input style={inp} value={f.payCycle ?? ""} placeholder={T("예: 익월 10일")} onChange={(e) => up("payCycle", e.target.value || null)} /></label>
      <label className="ct-item wide"><span className="ct-k">{T("계약서 링크 (구글 드라이브)")}</span><input style={inp} type="url" value={f.contractDocUrl ?? ""} placeholder="https://drive.google.com/…" onChange={(e) => up("contractDocUrl", e.target.value.trim() || null)} /></label>
    </div>
    <div className="ct-grid" style={{ marginTop: 6 }}>
      <label className="ct-item"><span className="ct-k">{T("적용 시작 월")}</span><input style={inp} type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="ct-item"><span className="ct-k">{T("변경 사유 (필수 · 이력에 남음)")}</span><input style={inp} value={reason} placeholder={T("예: 계약서 대조 후 초기 입력")} onChange={(e) => setReason(e.target.value)} /></label>
    </div>
    <div style={{ fontSize: 11.5, color: "var(--faint)", margin: "6px 0 10px" }}>{T("저장하면 「대조 필요」로 돌아갑니다. 월 게시 건수를 바꾸면 평가 화면의 월 약속 건수에도 적용 시작 월부터 반영됩니다.")}</div>
    <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
      <button type="button" className="btn" onClick={onCancel}>{T("취소")}</button>
      <button type="button" className="btn acc" disabled={busy} onClick={save}>{busy ? T("저장 중…") : T("저장")}</button>
    </div>
  </div>);
}

/* ── 브랜드 ── */
const BT_LABEL: Record<BrandType, string> = { paid: "유상", kogs: "KOGS", spot: "스폿" };
export function BrandContractCard({ brand: b, onSaved, onMonthly }: { brand: Brand; onSaved?: () => void; onMonthly?: () => void }) {
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);
  const [hist, setHist] = useState<BrandMonthChange[] | null>(null);
  useEffect(() => { getBrandMonthChanges(b.id).then(setHist); }, [b.id]);
  if (b.contractDocUrl === undefined) return <NoDb />;
  const ex = expiryState(b.contractEnd);
  async function verify() {
    setBusy(true);
    try { await verifyBrandContract(b); setTick((t) => t + 1); onSaved?.(); } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (
    <div className="card pad ct-card">
      <div className="ct-head">
        <b>📄 {T("계약 카드")}</b>
        <ContractStatePill x={b} />
        {ex && <span className={`pill ${ex === "ended" ? "p-plan" : "p-warn"}`}><span className="d" />{ex === "ended" ? T("종료") : T("계약 곧 만료")}</span>}
        <span className="ct-actions">
          {b.contractDocUrl && <a className="btn sm" href={b.contractDocUrl} target="_blank" rel="noreferrer">↗ {T("계약서 열기")}</a>}
          {!edit && <button type="button" className="btn sm" onClick={() => setEdit(true)}>{T("수정")}</button>}
        </span>
      </div>
      {edit ? <BrandContractForm b={b} onCancel={() => setEdit(false)} onDone={() => { setEdit(false); setTick((t) => t + 1); onSaved?.(); }} /> : <>
        <div className="ct-grid">
          <Item k={T("유형")} v={T(BT_LABEL[b.brandType ?? "paid"])} />
          <Item k={T("계약 기간")} v={b.contractStart || b.contractEnd ? `${b.contractStart ?? "—"} ~ ${b.contractEnd ?? T("계속")}` : dash(null)} />
          <Item k={T("월 건수")} v={dash(b.monthlyQuota != null ? `${b.monthlyQuota}${T("건")}` : null)} />
          <Item k={T("월 금액")} v={b.brandType === "kogs" ? T("KOGS 무상") : dash(b.monthlyAmount != null ? yen(b.monthlyAmount) : null)} />
          <Item k={T("청구처")} v={dash(b.billingParty || b.billCompany)} />
          <Item k={T("계약서 링크")} v={b.contractDocUrl ? <a href={b.contractDocUrl} target="_blank" rel="noreferrer" className="ct-link">{b.contractDocUrl}</a> : dash(null)} />
        </div>
        <VerifyLine x={b} onVerify={verify} busy={busy} />
      </>}
      {!edit && <div className="ct-hist">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontWeight: 700, fontSize: 12.5 }}>{T("월별 계약 이력")}</span>
          {onMonthly && <button type="button" className="btn sm" style={{ marginLeft: "auto" }} onClick={onMonthly}>{T("월별")}</button>}
        </div>
        {!hist?.length ? <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 4 }}>{T("월별 변경 이력이 없어요.")}</div>
          : <ul>{hist.map((h) => <li key={h.id}><b>{h.yearMonth}</b> · {T("수량")} {h.quotaBefore ?? "—"} → {h.quotaAfter ?? "—"} · {T("금액")} {h.amountBefore != null ? yen(h.amountBefore) : "—"} → {h.amountAfter != null ? yen(h.amountAfter) : "—"}
            {h.note && <> · {h.note}</>} <span style={{ color: "var(--faint)" }}>({ymd(h.at)})</span></li>)}</ul>}
      </div>}
    </div>
  );
}

function BrandContractForm({ b, onCancel, onDone }: { b: Brand; onCancel: () => void; onDone: () => void }) {
  const init = Object.fromEntries(BRAND_CONTRACT_KEYS.map((k) => [k, b[k] ?? null])) as BrandContract;
  const [f, setF] = useState<BrandContract>(init);
  const [busy, setBusy] = useState(false);
  const up = <K extends keyof BrandContract>(k: K, v: BrandContract[K]) => setF((s) => ({ ...s, [k]: v }));
  const numOrNull = (v: string) => (v.trim() === "" ? null : Math.max(0, Number(v) || 0));
  async function save() {
    setBusy(true);
    try { await saveBrandContract(b, f); onDone(); } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (<div className="ct-form">
    <div className="ct-grid">
      <label className="ct-item"><span className="ct-k">{T("유형")}</span><select style={inp} value={f.brandType ?? "paid"} onChange={(e) => up("brandType", e.target.value as BrandType)}>
        {(["paid", "kogs", "spot"] as BrandType[]).map((t) => <option key={t} value={t}>{T(BT_LABEL[t])}</option>)}</select></label>
      <label className="ct-item"><span className="ct-k">{T("계약 시작월")}</span><input style={inp} type="month" value={(f.contractStart ?? "").slice(0, 7)} onChange={(e) => up("contractStart", e.target.value || null)} /></label>
      <label className="ct-item"><span className="ct-k">{T("계약 종료월 (비우면 계속)")}</span><input style={inp} type="month" value={(f.contractEnd ?? "").slice(0, 7)} onChange={(e) => up("contractEnd", e.target.value || null)} /></label>
      <label className="ct-item"><span className="ct-k">{T("월 건수")}</span><input style={inp} type="number" min={0} value={f.monthlyQuota ?? ""} onChange={(e) => up("monthlyQuota", numOrNull(e.target.value))} /></label>
      <label className="ct-item"><span className="ct-k">{T("월 금액 (¥)")}</span><input style={inp} type="number" min={0} value={f.monthlyAmount ?? ""} onChange={(e) => up("monthlyAmount", numOrNull(e.target.value))} /></label>
      <label className="ct-item"><span className="ct-k">{T("청구처")}</span><input style={inp} value={f.billingParty ?? ""} placeholder={b.billCompany ?? ""} onChange={(e) => up("billingParty", e.target.value || null)} /></label>
      <label className="ct-item wide"><span className="ct-k">{T("계약서 링크 (구글 드라이브)")}</span><input style={inp} type="url" value={f.contractDocUrl ?? ""} placeholder="https://drive.google.com/…" onChange={(e) => up("contractDocUrl", e.target.value.trim() || null)} /></label>
    </div>
    <div style={{ fontSize: 11.5, color: "var(--faint)", margin: "6px 0 10px" }}>{T("저장하면 「대조 필요」로 돌아갑니다. 달마다 다른 수량·금액은 「월별」에서 사유와 함께 바꿔주세요.")}</div>
    <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
      <button type="button" className="btn" onClick={onCancel}>{T("취소")}</button>
      <button type="button" className="btn acc" disabled={busy} onClick={save}>{busy ? T("저장 중…") : T("저장")}</button>
    </div>
  </div>);
}
