"use client";
// 契約管理 (계약 관리 · 열람 제한) — 계약 열람자 3명 전용 화면.
// 데이터는 화면을 열 때 서버 API(/api/contracts/*)로만 받음 (서버가 열람자 확인 + 열람 기록). 첫 화면 번들에는 금액이 들어가지 않음.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Creator } from "@/lib/types";
import { T } from "@/lib/i18n";
import { yen } from "@/lib/format";
import { Modal, Field, inp } from "./Modal";
import {
  CATEGORY_TABS, EVENT_LABEL, FIELDS, REASON_TAGS, fieldLabel, daysLeft, todayJst, effectiveState,
  type EventType, type FieldKind, type PartyCategory, type PartyContract, type PartyEvent,
} from "@/lib/contractRegistry/types";
import { listContracts, registerEvent, createContract, updateContractInfo, ContractForbidden } from "@/lib/contractRegistry/client";

// 숫자 카드와 필터 칩은 같은 상태를 씀 (카드를 누르면 같은 이름의 칩이 켜짐)
type Filter = "valid" | "soon" | "unsigned" | "ended" | "nodoc" | "all";
const FILTERS: { k: Filter; l: string }[] = [
  { k: "valid", l: "계약중" }, { k: "soon", l: "30일 이내 만료" }, { k: "unsigned", l: "미서명" }, { k: "ended", l: "계약종료" }, { k: "nodoc", l: "계약서 링크 없음" }, { k: "all", l: "종료 포함" },
];
const CARDS: { k: Filter; l: string; tone: string }[] = [
  { k: "valid", l: "계약중", tone: "green" }, { k: "soon", l: "만료 임박 (30일)", tone: "yellow" }, { k: "unsigned", l: "미서명", tone: "red" }, { k: "ended", l: "계약종료", tone: "ended" },
];
const md = (d?: string | null) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}` : "");
const ymd = (d?: string | null) => (d ? String(d).slice(0, 10) : "");
const dash = <span className="cr-faint">-</span>;
const taxText = (t?: string | null) => (t === "excl" ? T("별도") : t === "incl" ? T("포함") : null);

function fmtVal(kind: FieldKind | undefined, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  switch (kind) {
    case "yen": return yen(Number(v));
    case "bool": return v ? T("리모트 가능") : T("출근");
    case "tax": return v === "excl" ? T("세금 별도") : v === "incl" ? T("세금 포함") : String(v);
    case "sign": return v === "signed" ? T("서명 완료") : v === "unsigned" ? T("미서명") : T("확인 필요");
    case "date": return String(v).slice(0, 10).replace(/-/g, "/");
    case "status": return v === "active" ? T("유효") : v === "ended" ? T("종료") : T("대기");
    default: return String(v);
  }
}
const kindOf = (k: string): FieldKind | undefined => (k === "status" ? "status" : FIELDS.find((f) => f.key === k)?.kind);

// 배지 이름·색은 크리에이터 관리와 같음: 계약중(초록) · 계약종료(진회색)
function StateBadge({ c }: { c: PartyContract }) {
  const s = effectiveState(c);
  if (s === "ended") return <span className="cr-badge ended">{T("계약종료")}</span>;
  if (s === "overdue") return <span className="cr-badge red" title={T("종료 처리 또는 재계약 등록이 필요합니다")}>⚠{T("종료일 경과")}</span>;
  if (s === "unsigned") return <span className="cr-badge red">⚠{T("미서명")}</span>;
  if (s === "expiring") return <span className="cr-badge yellow">{T("만료 임박")}</span>;
  if (s === "pending") return <span className="cr-badge gray">{T("대기")}</span>;
  return <span className="cr-badge green">{T("계약중")}</span>;
}
function Period({ c }: { c: PartyContract }) {
  const d = daysLeft(c.end_date);
  const ended = effectiveState(c) === "ended";
  if (!c.start_date && !c.end_date) return dash;
  return <span className="cr-nowrap">{ended ? `~${md(c.end_date)}` : `${md(c.start_date)}~${md(c.end_date) || T("계속")}`}
    {!ended && d != null && (d < 0 ? <span className="cr-dday over"> (D+{-d})</span> : <span className={d <= 30 ? "cr-dday warn" : "cr-dday"}> (D-{d})</span>)}</span>;
}
const EVENT_MARK: Record<EventType, { m: string; cls: string }> = {
  initial: { m: "●", cls: "" }, raise: { m: "▲", cls: "up" }, cut: { m: "▼", cls: "down" }, renewal: { m: "↻", cls: "renew" }, change: { m: "◆", cls: "" }, end: { m: "■", cls: "gray" },
};

export function ContractRegistry({ creators, onForbidden }: { creators: Creator[]; onForbidden?: () => void }) {
  const [data, setData] = useState<{ contracts: PartyContract[]; events: PartyEvent[] } | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<PartyCategory>("creator");
  const [filter, setFilter] = useState<Filter>("valid");
  const [selId, setSelId] = useState<string | null>(null);
  const [evOpen, setEvOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);

  const load = useCallback(async () => {
    try { setData(await listContracts()); setErr(""); }
    catch (e) { if (e instanceof ContractForbidden) onForbidden?.(); else setErr((e as Error).message); }
  }, [onForbidden]);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => {
    if (!data) return [];
    const today = todayJst();
    return data.contracts.filter((c) => c.category === tab).filter((c) => {
      const s = effectiveState(c, today);
      if (filter === "all") return true;
      if (filter === "ended") return s === "ended";
      if (s === "ended") return false;
      if (filter === "soon") { const d = daysLeft(c.end_date, today); return d != null && d <= 30; }
      if (filter === "unsigned") return c.sign_status === "unsigned";
      if (filter === "nodoc") return !c.doc_url;
      return true;
    }).sort((a, b) => {
      const ea = effectiveState(a, today) === "ended" ? 1 : 0, eb = effectiveState(b, today) === "ended" ? 1 : 0;
      if (ea !== eb) return ea - eb;
      const da = a.end_date ?? "9999-12-31", db = b.end_date ?? "9999-12-31";
      return ea ? db.localeCompare(da) : da.localeCompare(db) || (a.party_code ?? "").localeCompare(b.party_code ?? "");
    });
  }, [data, tab, filter]);
  const count = (k: PartyCategory) => data?.contracts.filter((c) => c.category === k && effectiveState(c) !== "ended").length ?? 0;
  // 숫자 카드: 지금 보고 있는 탭 기준
  const cardN = (k: Filter) => {
    const today = todayJst();
    const inTab = (data?.contracts ?? []).filter((c) => c.category === tab);
    const live = inTab.filter((c) => effectiveState(c, today) !== "ended");
    if (k === "valid") return live.length;
    if (k === "soon") return live.filter((c) => { const d = daysLeft(c.end_date, today); return d != null && d <= 30; }).length;
    if (k === "unsigned") return live.filter((c) => c.sign_status === "unsigned").length;
    return inTab.length - live.length;
  };
  const sel = data?.contracts.find((c) => c.id === selId) ?? null;
  const selEvents = useMemo(() => (data && sel ? data.events.filter((e) => e.contract_id === sel.id).sort((a, b) => b.event_date.localeCompare(a.event_date) || b.created_at.localeCompare(a.created_at)) : []), [data, sel]);
  const scheduledIds = useMemo(() => new Set((data?.events ?? []).filter((e) => !e.applied_at).map((e) => e.contract_id)), [data]);

  if (err) return <div className="placeholder">{T("불러오기 실패: ")}{err}<div style={{ marginTop: 8, fontSize: 12 }}>{T("DB 작업이 아직이면 supabase/contract_registry.sql 을 실행해 주세요.")}</div></div>;
  if (!data) return <div className="placeholder">{T("불러오는 중…")}</div>;

  const cols = tab === "outsourcing" ? ["work", "bill"] : tab === "staff" ? ["shift", "remote"] : tab === "media" ? ["quota", "pr"] : ["pr", "shift"];
  const colHead: Record<string, string> = { work: "업무명", bill: "청구 방식", shift: "출근", remote: "리모트", quota: "월 투고", pr: "PR상한" };
  const colVal = (c: PartyContract, k: string): React.ReactNode => {
    if (k === "work") return c.work_title || dash;
    if (k === "bill") return c.billing_method || dash;
    if (k === "shift") return c.shift_per_week != null ? c.shift_per_week : dash;
    if (k === "remote") return c.shift_remote == null ? dash : c.shift_remote ? "○" : "×";
    if (k === "quota") return c.monthly_quota_contract ?? dash;
    if (k === "pr") return c.pr_cap ?? dash;
    return dash;
  };

  return (
    <div className={`cr-wrap ${sel ? "has-panel" : ""}`}>
      <div className="cr-main">
        <div className="cr-top">
          <div className="subtabs" style={{ marginTop: 0, marginBottom: 0 }}>
            {CATEGORY_TABS.map((t) => <button key={t.key} className={tab === t.key ? "active" : ""} onClick={() => { setTab(t.key); setSelId(null); }}>{T(t.label)} <span className="cr-faint">{count(t.key)}</span></button>)}
          </div>
          <button className="btn sm acc" style={{ marginLeft: "auto" }} onClick={() => setNewOpen(true)}>＋ {T("새 계약")}</button>
        </div>
        <div className="cr-cards">
          {CARDS.map((x) => <button key={x.k} type="button" className={`cr-card ${x.tone} ${filter === x.k ? "on" : ""}`} aria-pressed={filter === x.k}
            onClick={() => setFilter(filter === x.k ? "valid" : x.k)}><span className="cr-card-l">{T(x.l)}</span><span className="cr-card-n">{cardN(x.k)}</span></button>)}
        </div>
        <div className="cr-filters">
          {FILTERS.map((f) => <button key={f.k} className={`cr-chip ${filter === f.k ? "on" : ""}`} onClick={() => setFilter(f.k)}>{T(f.l)}</button>)}
          <span className="cr-faint" style={{ marginLeft: "auto", fontSize: 11.5 }}>{T("종료일이 가까운 순")} · {rows.length}{T("건")}</span>
        </div>
        <div className="tablewrap cr-table"><table><thead><tr>
          <th>{T("코드")}</th><th>{T("이름")}</th><th>{T("상태")}</th><th>{T("계약기간")}</th><th>{T("체결일")}</th><th style={{ textAlign: "right" }}>{T("월 보수")}</th><th>{T("세금")}</th>
          {cols.map((k) => <th key={k}>{T(colHead[k])}</th>)}<th>{T("서명")}</th><th>{T("계약서")}</th>
        </tr></thead><tbody>
          {rows.map((c) => {
            const ended = effectiveState(c) === "ended";
            return <tr key={c.id} className={`${selId === c.id ? "sel" : ""} ${ended ? "ended" : ""}`} onClick={() => setSelId(c.id === selId ? null : c.id)}>
              <td className="cr-code">{c.party_code || dash}</td>
              <td className="cr-name">{c.party_name}{scheduledIds.has(c.id) && <span className="cr-badge blue sm" title={T("예정된 변경이 있어요")}>{T("예정")}</span>}</td>
              <td><StateBadge c={c} /></td>
              <td><Period c={c} /></td>
              <td>{md(c.signed_on) || dash}</td>
              <td style={{ textAlign: "right" }} className="cr-num">{ended ? dash : c.fixed_amount != null ? yen(c.fixed_amount) : dash}</td>
              <td>{ended ? dash : taxText(c.tax_mode) ?? dash}</td>
              {cols.map((k) => <td key={k}>{ended ? dash : colVal(c, k)}</td>)}
              <td>{ended ? dash : c.sign_status === "signed" ? <span className="cr-ok">✓</span> : c.sign_status === "unsigned" ? <span className="cr-ng">✗</span> : <span className="cr-faint">?</span>}</td>
              <td>{c.doc_url ? <a href={c.doc_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={T("계약서 열기")}>🔗</a> : dash}</td>
            </tr>;
          })}
          {!rows.length && <tr><td colSpan={9 + cols.length} className="cr-faint" style={{ textAlign: "center", padding: 18 }}>{T("해당하는 계약이 없어요.")}</td></tr>}
        </tbody></table></div>
      </div>

      {sel && <Detail c={sel} events={selEvents} creators={creators} onClose={() => setSelId(null)} onEvent={() => setEvOpen(true)} onInfo={() => setInfoOpen(true)} />}
      {sel && evOpen && <EventForm c={sel} onClose={() => setEvOpen(false)} onSaved={async () => { setEvOpen(false); await load(); }} />}
      {sel && infoOpen && <InfoForm c={sel} creators={creators} onClose={() => setInfoOpen(false)} onSaved={async () => { setInfoOpen(false); await load(); }} />}
      {newOpen && <NewForm category={tab} creators={creators} onClose={() => setNewOpen(false)} onSaved={async () => { setNewOpen(false); await load(); }} />}
    </div>
  );
}

/* ── 오른쪽 패널: 현재 조건 + 타임라인 ── */
function Detail({ c, events, creators, onClose, onEvent, onInfo }: { c: PartyContract; events: PartyEvent[]; creators: Creator[]; onClose: () => void; onEvent: () => void; onInfo: () => void }) {
  const fields = FIELDS.filter((f) => !f.cats || f.cats.includes(c.category)).filter((f) => !["doc_url", "eformsign_doc_id", "sign_status", "signed_on"].includes(f.key));
  const linked = c.creator_id ? creators.find((x) => x.id === c.creator_id) : null;
  return (
    <aside className="cr-panel card">
      <div className="cr-panel-h">
        <div style={{ minWidth: 0 }}>
          <div className="cr-faint" style={{ fontSize: 11.5 }}>{c.party_code ?? "—"}{linked && c.category === "creator" ? ` · ${T("크리에이터 연결됨")}` : ""}</div>
          <b style={{ fontSize: 16 }}>{c.party_name}</b> <StateBadge c={c} />
        </div>
        <button className="iconbtn" style={{ marginLeft: "auto" }} onClick={onClose} title={T("닫기")}>✕</button>
      </div>
      <div className="cr-actions">
        <button className="btn sm acc" onClick={onEvent}>＋ {T("조건 변경 등록")}</button>
        <button className="btn sm" onClick={onInfo}>{T("기본 정보 수정")}</button>
        {c.doc_url && <a className="btn sm" href={c.doc_url} target="_blank" rel="noreferrer">↗ {T("계약서")}</a>}
      </div>
      <div className="cr-cond">
        <div className="cr-cond-h">{T("현재 조건")}</div>
        <div className="ct-grid">
          <div className="ct-item"><div className="ct-k">{T("계약 기간")}</div><div className="ct-v">{ymd(c.start_date) || "—"} ~ {ymd(c.end_date) || T("계속")}</div></div>
          {fields.filter((f) => f.key !== "start_date" && f.key !== "end_date").map((f) => (
            <div key={f.key} className="ct-item"><div className="ct-k">{T(f.label)}</div><div className="ct-v">{fmtVal(f.kind, c[f.key])}</div></div>
          ))}
          <div className="ct-item"><div className="ct-k">{T("체결일")} · {T("서명")}</div><div className="ct-v">{ymd(c.signed_on) || "—"} · {fmtVal("sign", c.sign_status)}</div></div>
          {c.eformsign_doc_id && <div className="ct-item"><div className="ct-k">eformsign</div><div className="ct-v">{c.eformsign_doc_id}</div></div>}
          {c.note && <div className="ct-item wide"><div className="ct-k">{T("메모")}</div><div className="ct-v" style={{ whiteSpace: "pre-wrap" }}>{c.note}</div></div>}
        </div>
      </div>
      <div className="cr-cond-h" style={{ marginTop: 14 }}>{T("변경 이력")} <span className="cr-faint">({events.length})</span></div>
      <ol className="cr-tl">
        {events.map((e) => {
          const mk = EVENT_MARK[e.event_type];
          return <li key={e.id} className={e.applied_at ? "" : "planned"}>
            <div className="cr-tl-row">
              <span className="cr-tl-date">{ymd(e.event_date).replace(/-/g, "/")}</span>
              <span className={`cr-tl-type ${mk.cls}`}>{mk.m} {T(EVENT_LABEL[e.event_type])}</span>
              {!e.applied_at && <span className="cr-badge blue sm">{T("예정")}</span>}
              {e.doc_url && <a className="cr-tl-doc" href={e.doc_url} target="_blank" rel="noreferrer">{/eformsign/i.test(e.doc_url) ? "eformsign" : T("근거 문서")} ↗</a>}
            </div>
            {Object.keys(e.changes).length > 0 && <div className="cr-tl-ch">{Object.entries(e.changes).map(([k, v]) =>
              v.before == null ? `${T(fieldLabel(k))} ${fmtVal(kindOf(k), v.after)}` : `${T(fieldLabel(k))} ${fmtVal(kindOf(k), v.before)}→${fmtVal(kindOf(k), v.after)}`).join(" · ")}</div>}
            {(e.reason_tags.length > 0 || e.reason) && <div className="cr-tl-why">{e.reason_tags.map((t) => <span key={t} className="cr-tag">{T(t)}</span>)}{e.reason && <span className="cr-faint">{e.reason}</span>}</div>}
          </li>;
        })}
        {!events.length && <li className="cr-faint">{T("이력이 없어요.")}</li>}
      </ol>
    </aside>
  );
}

/* ── 입력 칸 (항목 종류별) ── */
function ValueInput({ kind, value, onChange }: { kind: FieldKind; value: unknown; onChange: (v: unknown) => void }) {
  const s = value == null ? "" : String(value);
  if (kind === "bool") return <select style={inp} value={value == null ? "" : value ? "1" : "0"} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "1")}><option value="">—</option><option value="1">{T("리모트 가능")}</option><option value="0">{T("출근")}</option></select>;
  if (kind === "tax") return <select style={inp} value={s} onChange={(e) => onChange(e.target.value || null)}><option value="">—</option><option value="excl">{T("세금 별도")}</option><option value="incl">{T("세금 포함")}</option></select>;
  if (kind === "sign") return <select style={inp} value={s || "unknown"} onChange={(e) => onChange(e.target.value)}><option value="signed">{T("서명 완료")}</option><option value="unsigned">{T("미서명")}</option><option value="unknown">{T("확인 필요")}</option></select>;
  if (kind === "date") return <input style={inp} type="date" value={s.slice(0, 10)} onChange={(e) => onChange(e.target.value || null)} />;
  if (kind === "yen" || kind === "int" || kind === "num") return <input style={inp} type="number" min={0} step={kind === "num" ? 0.5 : 1} value={s} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />;
  return <input style={inp} type={kind === "url" ? "url" : "text"} value={s} onChange={(e) => onChange(e.target.value.trim() === "" ? null : e.target.value)} />;
}

/* ── 「조건 변경 등록」 ── */
function EventForm({ c, onClose, onSaved }: { c: PartyContract; onClose: () => void; onSaved: () => void }) {
  const [date, setDate] = useState(todayJst());
  const [type, setType] = useState<EventType>("change");
  const [keys, setKeys] = useState<string[]>(["fixed_amount"]);
  const [vals, setVals] = useState<Record<string, unknown>>({});
  const [tags, setTags] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [doc, setDoc] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [disableLogin, setDisableLogin] = useState(false); // 기본 꺼짐 — 체크했을 때만 비활성화
  const avail = FIELDS.filter((f) => !f.cats || f.cats.includes(c.category));
  const future = date > todayJst();
  const cur = c as unknown as Record<string, unknown>;
  function pickType(t: EventType) {
    setType(t);
    if (t === "renewal" && !keys.includes("end_date")) setKeys((k) => [...k, "end_date"]);
  }
  async function save() {
    const changes: Record<string, { after: unknown }> = {};
    for (const k of keys) if (k in vals && vals[k] !== cur[k]) changes[k] = { after: vals[k] };
    if (!Object.keys(changes).length && type !== "end" && type !== "renewal") { setMsg(T("새 값을 하나 이상 입력해 주세요.")); return; }
    if (type === "end" && !keys.includes("end_date") && !c.end_date) changes.end_date = { after: date };
    setBusy(true); setMsg("");
    try { await registerEvent({ contractId: c.id, eventDate: date, eventType: type, changes, reasonTags: tags, reason, docUrl: doc, disableLogin: type === "end" && c.category === "creator" && disableLogin }); onSaved(); }
    catch (e) { setMsg(T("저장 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (
    <Modal title={`${T("조건 변경 등록")} — ${c.party_name}`} onClose={onClose} width={620}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy} onClick={save}>{busy ? T("저장 중…") : future ? T("예정으로 저장") : T("저장")}</button></>}>
      <div className="cr-form2">
        <Field label={T("날짜 (적용일)")}><input style={inp} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label={T("종류")}>
          <div className="cr-seg">{(["raise", "cut", "renewal", "change", "end"] as EventType[]).map((t) =>
            <button key={t} type="button" className={`cr-chip ${type === t ? "on" : ""}`} onClick={() => pickType(t)}>{EVENT_MARK[t].m} {T(EVENT_LABEL[t])}</button>)}</div>
        </Field>
      </div>
      {type === "end" && c.category === "creator" && <label className="cr-check">
        <input type="checkbox" checked={disableLogin} onChange={(e) => setDisableLogin(e.target.checked)} />
        <span><b>{T("로그인 계정도 비활성화")}</b><br /><span className="cr-faint">{T("체크하면 이 크리에이터의 로그인 계정을 비활성화합니다 (미래 날짜면 그날). 다시 활성화는 계정·권한 화면에서.")}</span></span>
      </label>}
      {future && <div className="cr-note">📅 {T("미래 날짜는 「예정」으로 저장되고, 그날 새벽(03:10)에 현재 조건에 반영됩니다. 그 전까지 현재 값은 바뀌지 않아요.")}</div>}
      <div className="cr-cond-h" style={{ margin: "6px 0 8px" }}>{T("바뀌는 항목")}</div>
      <div className="cr-chg">
        <div className="cr-chg-row head"><span>{T("항목")}</span><span>{T("현재 값")}</span><span>{T("새 값")}</span><span /></div>
        {keys.map((k) => {
          const f = FIELDS.find((x) => x.key === k)!;
          return <div key={k} className="cr-chg-row">
            <select style={inp} value={k} onChange={(e) => { const nk = e.target.value; setKeys((ks) => ks.map((x) => (x === k ? nk : x))); }}>
              {avail.filter((x) => x.key === k || !keys.includes(x.key)).map((x) => <option key={x.key} value={x.key}>{T(x.label)}</option>)}
            </select>
            <span className="cr-cur">{fmtVal(f.kind, cur[k])}</span>
            <ValueInput kind={f.kind} value={k in vals ? vals[k] : cur[k]} onChange={(v) => setVals((s) => ({ ...s, [k]: v }))} />
            <button type="button" className="iconbtn" title={T("빼기")} onClick={() => setKeys((ks) => ks.filter((x) => x !== k))}>✕</button>
          </div>;
        })}
        {keys.length < avail.length && <button type="button" className="linkbtn" style={{ alignSelf: "flex-start" }} onClick={() => setKeys((ks) => [...ks, avail.find((x) => !ks.includes(x.key))!.key])}>＋ {T("항목 추가")}</button>}
      </div>
      <Field label={T("사유 태그 (여러 개 선택)")}>
        <div className="cr-seg">{REASON_TAGS.map((t) => <button key={t} type="button" className={`cr-chip ${tags.includes(t) ? "on" : ""}`} onClick={() => setTags((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]))}>{T(t)}</button>)}</div>
      </Field>
      <Field label={T("메모")}><textarea style={{ ...inp, minHeight: 60 }} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <Field label={T("근거 문서 링크")}><input style={inp} type="url" placeholder="https://drive.google.com/… / eformsign" value={doc} onChange={(e) => setDoc(e.target.value)} /></Field>
      {msg && <div style={{ color: "var(--critical)", fontSize: 12.5 }}>{msg}</div>}
    </Modal>
  );
}

/* ── 기본 정보 수정 (조건이 아닌 것: 이름·코드·메모·계약서·서명) ── */
function InfoForm({ c, creators, onClose, onSaved }: { c: PartyContract; creators: Creator[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Partial<PartyContract>>({ party_code: c.party_code, party_name: c.party_name, creator_id: c.creator_id, doc_url: c.doc_url, eformsign_doc_id: c.eformsign_doc_id, sign_status: c.sign_status, signed_on: c.signed_on, note: c.note, work_title: c.work_title, billing_method: c.billing_method });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const up = (k: keyof PartyContract, v: unknown) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    setBusy(true); setMsg("");
    try { await updateContractInfo(c.id, f); onSaved(); } catch (e) { setMsg(T("저장 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (
    <Modal title={`${T("기본 정보 수정")} — ${c.party_name}`} onClose={onClose} width={560}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy} onClick={save}>{busy ? T("저장 중…") : T("저장")}</button></>}>
      <div className="cr-note">{T("보수·기간·건수 같은 조건은 여기서 바꾸지 않아요. 「조건 변경 등록」으로 바꾸면 이력이 남습니다.")}</div>
      <div className="cr-form2">
        <Field label={T("코드")}><input style={inp} value={f.party_code ?? ""} onChange={(e) => up("party_code", e.target.value)} /></Field>
        <Field label={T("이름")}><input style={inp} value={f.party_name ?? ""} onChange={(e) => up("party_name", e.target.value)} /></Field>
        {c.category === "creator" && <Field label={T("연결할 크리에이터")}><CreatorPick creators={creators} value={f.creator_id ?? null} onChange={(v) => up("creator_id", v)} /></Field>}
        {c.category === "outsourcing" && <>
          <Field label={T("업무명")}><input style={inp} value={f.work_title ?? ""} onChange={(e) => up("work_title", e.target.value)} /></Field>
          <Field label={T("청구 방식")}><input style={inp} value={f.billing_method ?? ""} onChange={(e) => up("billing_method", e.target.value)} /></Field>
        </>}
        <Field label={T("체결일")}><ValueInput kind="date" value={f.signed_on} onChange={(v) => up("signed_on", v)} /></Field>
        <Field label={T("서명")}><ValueInput kind="sign" value={f.sign_status} onChange={(v) => up("sign_status", v)} /></Field>
      </div>
      <Field label={T("계약서 링크 (열람 제한 Drive 폴더)")}><input style={inp} type="url" value={f.doc_url ?? ""} onChange={(e) => up("doc_url", e.target.value)} /></Field>
      <Field label={T("eformsign 문서 ID")}><input style={inp} value={f.eformsign_doc_id ?? ""} onChange={(e) => up("eformsign_doc_id", e.target.value)} /></Field>
      <Field label={T("메모")}><textarea style={{ ...inp, minHeight: 60 }} value={f.note ?? ""} onChange={(e) => up("note", e.target.value)} /></Field>
      {msg && <div style={{ color: "var(--critical)", fontSize: 12.5 }}>{msg}</div>}
    </Modal>
  );
}

function CreatorPick({ creators, value, onChange }: { creators: Creator[]; value: string | null; onChange: (id: string | null) => void }) {
  return <select style={inp} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
    <option value="">—</option>
    {[...creators].sort((a, b) => (a.code ?? "zz").localeCompare(b.code ?? "zz")).map((x) => <option key={x.id} value={x.id}>{x.code ? `${x.code} · ` : ""}{x.name}</option>)}
  </select>;
}

/* ── 새 계약 ── */
function NewForm({ category, creators, onClose, onSaved }: { category: PartyCategory; creators: Creator[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Partial<PartyContract>>({ category, sign_status: "unknown", status: "active" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const up = (k: keyof PartyContract, v: unknown) => setF((s) => ({ ...s, [k]: v }));
  const fields = FIELDS.filter((x) => (!x.cats || x.cats.includes(f.category ?? category)) && !["work_title", "billing_method"].includes(x.key));
  function pickCreator(id: string | null) {
    const cr = creators.find((x) => x.id === id);
    setF((s) => ({ ...s, creator_id: id, party_code: cr?.code ?? s.party_code, party_name: cr?.name ?? s.party_name, start_date: s.start_date ?? cr?.contractDate ?? null, end_date: s.end_date ?? cr?.contractEnd ?? null, monthly_quota_contract: s.monthly_quota_contract ?? cr?.monthlyQuota ?? null }));
  }
  async function save() {
    if (!f.party_name?.trim()) { setMsg(T("이름을 입력해 주세요.")); return; }
    setBusy(true); setMsg("");
    try { await createContract(f); onSaved(); } catch (e) { setMsg(T("저장 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (
    <Modal title={T("새 계약")} onClose={onClose} width={620}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy} onClick={save}>{busy ? T("저장 중…") : T("저장")}</button></>}>
      <div className="cr-form2">
        <Field label={T("구분")}><select style={inp} value={f.category} onChange={(e) => up("category", e.target.value)}>{CATEGORY_TABS.map((t) => <option key={t.key} value={t.key}>{T(t.label)}</option>)}</select></Field>
        {f.category === "creator" && <Field label={T("크리에이터")}><CreatorPick creators={creators} value={f.creator_id ?? null} onChange={pickCreator} /></Field>}
        <Field label={T("코드")}><input style={inp} placeholder="CC001 / ME003 / PM003" value={f.party_code ?? ""} onChange={(e) => up("party_code", e.target.value)} /></Field>
        <Field label={T("이름")}><input style={inp} value={f.party_name ?? ""} onChange={(e) => up("party_name", e.target.value)} /></Field>
        {f.category === "outsourcing" && <>
          <Field label={T("업무명")}><input style={inp} value={f.work_title ?? ""} onChange={(e) => up("work_title", e.target.value)} /></Field>
          <Field label={T("청구 방식")}><input style={inp} value={f.billing_method ?? ""} onChange={(e) => up("billing_method", e.target.value)} /></Field>
        </>}
        {fields.map((x) => <Field key={x.key} label={T(x.label)}><ValueInput kind={x.kind} value={f[x.key]} onChange={(v) => up(x.key, v)} /></Field>)}
      </div>
      <Field label={T("메모")}><textarea style={{ ...inp, minHeight: 50 }} value={f.note ?? ""} onChange={(e) => up("note", e.target.value)} /></Field>
      <div className="cr-note">{T("저장하면 「최초 계약」 이력이 함께 남습니다. 크리에이터 계약이면 월 투고 건수·PR 상한·출근·기간이 크리에이터 정보에도 반영됩니다.")}</div>
      {msg && <div style={{ color: "var(--critical)", fontSize: 12.5 }}>{msg}</div>}
    </Modal>
  );
}
