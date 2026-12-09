"use client";
/* 관리자 > 매출·운영 > 브랜드 청구 현황 (3단계)
   ① 브랜드별 이번 달 청구·입금  ② 청구 기록  ③ KOGS 파견 인원·월 수수료  ④ 배분 대상(CC 몫)
   입금 처리는 DB 함수 ccos_sync_billing_mark_paid 로만, 배분 계산은 DB에서만 합니다. */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Brand, Creator, Contract } from "@/lib/types";
import { Modal, Field, inp } from "./Modal";
import { yen, fmt } from "@/lib/format";
import { T } from "@/lib/i18n";
import { RowMenu } from "./RowMenu";
import {
  loadBillingData, saveBilling, deleteBilling, markPaid, undoPayment, saveKogsStaff, deleteKogsStaff, patchAllocation,
  kogsLines, nextMonth, localDate, ledgerCsv, downloadText, sampleBillingData, setSampleMode,
  KIND_LABEL, STATUS_LABEL, ALLOC_LABEL,
  type BillingData, type BrandBilling, type BillingKind, type BillingLine, type KogsStaff, type Allocation, type AllocStatus,
} from "@/lib/billing";

const STATUS_PILL: Record<string, string> = { draft: "p-plan", issued: "p-warn", needs_check: "p-crit", paid: "p-ok", void: "p-plan" };
const ALLOC_PILL: Record<AllocStatus, string> = { not_billed: "p-plan", awaiting_payment: "p-warn", eligible: "p-acc", paid_out: "p-ok", excluded: "p-plan" };
const sm: React.CSSProperties = { padding: "5px 9px", fontSize: 12 };
const grid2: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "0 14px" };
const monthLabel = (m: string) => `${m.slice(0, 4)}. ${+m.slice(5)}${T("월")}`;

// 청구 기본값: 브랜드에 정해 둔 값 → (없으면) 그 브랜드 직전 청구 기록 → 국내 기본(GMO·소비세 10%·일문)
function brandDefaults(b: Brand | undefined, prev?: BrandBilling) {
  return {
    bank: b?.billBank ?? prev?.bank ?? "GMO",
    taxApplicable: b?.billTaxApplicable ?? prev?.taxApplicable ?? true,
    docLang: b?.billDocLang ?? prev?.docLang ?? ("ja" as const),
    payerKana: (b?.billPayerKana?.length ? b.billPayerKana.join("; ") : null) ?? prev?.payerKana ?? null,
  };
}

function Pill({ cls, children }: { cls: string; children: React.ReactNode }) {
  return <span className={`pill ${cls}`}><span className="d" />{children}</span>;
}

export function BrandBillingView({ brands, creators, contracts, month }: { brands: Brand[]; creators: Creator[]; contracts: Contract[]; month: string }) {
  const [data, setData] = useState<BillingData | null>(null);
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState<{ b: BrandBilling; isNew: boolean } | null>(null);
  const [pay, setPay] = useState<BrandBilling | null>(null);
  const [staffEdit, setStaffEdit] = useState<{ s: KogsStaff; isNew: boolean } | null>(null);
  const [payout, setPayout] = useState<Allocation[] | null>(null);
  const [filter, setFilter] = useState<"month" | "open" | "all">("month");
  const [aFilter, setAFilter] = useState<"todo" | "all" | AllocStatus>("todo");
  const [aSel, setASel] = useState<Set<string>>(new Set());

  const load = useCallback(() => { setSampleMode(false); loadBillingData().then((d) => { setData(d); setErr(""); }).catch((e) => setErr((e as Error).message)); }, []);
  useEffect(() => { load(); return () => setSampleMode(false); }, [load]);
  const showSample = () => { setSampleMode(true); setData(sampleBillingData(brands, creators)); };

  const brandById = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const creatorById = useMemo(() => new Map(creators.map((c) => [c.id, c])), [creators]);
  const partyOf = (b: BrandBilling) => (b.brandId ? brandById.get(b.brandId)?.name : null) ?? b.party ?? "—";

  if (err) return <div className="callout" style={{ background: "var(--critical-weak)" }}>{T("불러오기 실패: ")}{err}</div>;
  if (!data) return <div className="placeholder">{T("불러오는 중…")}</div>;
  if (data.missing) return (
    <div className="callout" style={{ background: "var(--warning-weak)" }}><div>
      <div className="t">{T("DB 작업이 아직 실행되지 않았어요")}</div>
      <div className="s">{T("Supabase → SQL Editor에서 supabase/brand_billing_step3.sql 을 실행한 뒤 새로고침하세요. (내 PC 연습용 데이터 모드에서는 이 화면을 쓸 수 없어요)")}</div>
      <button className="btn" style={{ marginTop: 10 }} onClick={showSample}>{T("예시 데이터로 화면 미리보기")}</button>
    </div></div>
  );

  const { billings, payments, staff, allocations } = data;
  const sampleBanner = data.sample && <div className="callout" style={{ background: "var(--warning-weak)", marginBottom: 12 }}><div className="s">{T("예시 데이터로 보는 화면이에요. 버튼을 눌러도 저장되지 않아요.")}</div></div>;
  const payById = new Map(payments.map((p) => [p.id, p]));
  // 합산·재발행으로 대체된 원본 청구번호
  const superseded = new Set(billings.filter((b) => b.status !== "void").flatMap((b) => [...b.mergedFromNos, ...(b.replacesNo ? [b.replacesNo] : [])]));
  const isOpen = (b: BrandBilling) => (b.status === "issued" || b.status === "needs_check") && !(b.billingNo && superseded.has(b.billingNo));

  // ── ① 브랜드별 이번 달 ──
  const inPeriod = (b: Brand) => (!b.contractStart || b.contractStart <= month) && (!b.contractEnd || b.contractEnd >= month);
  const monthRows = brands
    .map((b) => {
      const mc = contracts.find((c) => c.brandId === b.name && c.yearMonth === month);
      const expected = b.brandType === "kogs" ? null : mc?.monthlyAmount ?? (inPeriod(b) && b.brandType !== "spot" ? b.monthlyAmount ?? null : null);
      const recs = billings.filter((x) => x.brandId === b.id && x.yearMonth === month && x.status !== "void");
      return { b, expected, recs };
    })
    .filter((r) => r.expected || r.recs.length);
  const kogsRecs = billings.filter((x) => x.kind === "kogs_fee" && x.yearMonth === month && x.status !== "void");

  // ── ② 청구 기록 ──
  const list = billings.filter((b) => filter === "all" ? true : filter === "open" ? isOpen(b) : b.yearMonth === month);

  // ── ④ 배분 대상 ──
  const aList = allocations.filter((a) => aFilter === "all" ? true : aFilter === "todo" ? a.status !== "paid_out" && a.status !== "excluded" : a.status === aFilter);
  const payable = (a: Allocation) => a.status !== "paid_out" && a.status !== "excluded" && (a.status === "eligible" || a.advance);
  const sumBy = (s: AllocStatus) => allocations.filter((a) => a.status === s).reduce((t, a) => t + a.allocTotal, 0);

  function newBilling(p: Partial<BrandBilling>): BrandBilling {
    return {
      id: "", billingNo: "", brandId: null, party: null, yearMonth: month, kind: "monthly", issuedOn: localDate(), dueOn: null,
      currency: "JPY", docLang: "ja", sendVia: "mail", bank: "GMO", taxApplicable: true, taxRate: 0.1, lines: [],
      amountExTax: 0, tax: 0, amountTotal: 0, payerKana: null, status: "issued", replacesNo: null, mergedFromNos: [], voidReason: null,
      paidOn: null, paidAmount: null, paymentId: null, note: null, ...p,
    };
  }
  function newForBrand(b: Brand, expected: number | null) {
    const prev = billings.find((x) => x.brandId === b.id);
    setEdit({ isNew: true, b: newBilling({
      brandId: b.id, party: b.billingParty ?? null, kind: b.brandType === "spot" ? "spot" : "monthly",
      ...brandDefaults(b, prev), sendVia: prev?.sendVia ?? "mail",
      lines: expected ? [{ label: `${month} ${T("콘텐츠 월 계약")}`, qty: 1, unit: expected }] : [],
    }) });
  }
  function newKogs() {
    if (kogsRecs.length && !confirm(T("이 달 KOGS 청구 기록이 이미 있어요. 그래도 새로 만들까요?"))) return;
    const lines = kogsLines(staff, month);
    if (!lines.length) { alert(T("이 달에 해당하는 KOGS 파견 인원이 없어요")); return; }
    const issued = localDate();
    setEdit({ isNew: true, b: newBilling({
      kind: "kogs_fee", party: "KOGS", bank: "GMO", docLang: "ja", taxApplicable: true, lines, issuedOn: issued,
      billingNo: `No.${issued.replace(/-/g, "")}-001`, dueOn: `${nextMonth(month)}-10`,
      payerKana: billings.find((x) => x.kind === "kogs_fee")?.payerKana ?? null,
    }) });
  }
  async function undo(b: BrandBilling) {
    if (!b.paymentId) return;
    const reason = prompt(T("입금 처리를 취소하는 사유를 적어주세요 (같은 입금에 묶인 청구도 함께 취소됩니다)"));
    if (!reason?.trim()) return;
    try { const r = await undoPayment(b.paymentId, reason.trim()); if (!r.ok) alert(r.error); else if (r.warning) alert(r.warning); load(); }
    catch (e) { alert(T("처리 실패: ") + (e as Error).message); }
  }
  async function confirmDiff(b: BrandBilling) {
    const p = b.paymentId ? payById.get(b.paymentId) : null;
    if (!p) return;
    const reason = prompt(`${T("입금액")} ${yen(p.amount)} / ${T("청구 합계")} ${yen(p.expectedAmount ?? 0)} (${T("차이")} ${yen(p.diff ?? 0)})\n${T("이 금액으로 확정하는 사유를 적어주세요 (예: 해외 송금 수수료 차감)")}`);
    if (!reason?.trim()) return;
    try { const r = await markPaid({ paymentId: p.id, confirmMismatch: true, reason: reason.trim() }); if (!r.ok) alert(r.error); load(); }
    catch (e) { alert(T("처리 실패: ") + (e as Error).message); }
  }
  async function setAdvance(a: Allocation) {
    const reason = prompt(T("선지급 사유를 적어주세요 (필수)"), a.advanceReason ?? "");
    if (reason == null) return;
    if (!reason.trim()) { alert(T("사유가 필요합니다")); return; }
    try { await patchAllocation(a.id, { advance: true, advance_reason: reason.trim() }); load(); } catch (e) { alert(T("처리 실패: ") + (e as Error).message); }
  }
  async function exclude(a: Allocation) {
    const reason = prompt(T("대상 외·보류로 바꾸는 사유를 적어주세요 (예: 계약 종료, 광고 미실시)"));
    if (!reason?.trim()) return;
    try { await patchAllocation(a.id, { status: "excluded", note: [a.note, `【対象外】${reason.trim()}`].filter(Boolean).join(" ") }); load(); }
    catch (e) { alert(T("처리 실패: ") + (e as Error).message); }
  }
  async function unexclude(a: Allocation) {
    const b = billings.find((x) => x.id === a.billingId);
    const st: AllocStatus = !b ? "not_billed" : b.status === "paid" ? "eligible" : b.status === "draft" ? "not_billed" : "awaiting_payment";
    try { await patchAllocation(a.id, { status: st }); load(); } catch (e) { alert(T("처리 실패: ") + (e as Error).message); }
  }

  return (<>
    {sampleBanner}
    {/* ① 브랜드별 이번 달 */}
    <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("브랜드 청구 현황")} · {monthLabel(month)}</h2>
      <span style={{ display: "flex", gap: 8 }}>
        <button className="btn" onClick={() => setEdit({ isNew: true, b: newBilling({}) })}>+ {T("청구 기록")}</button>
      </span></div>
    <div className="tablewrap"><table><thead><tr>
      <th>{T("브랜드")}</th><th>{T("월 계약금 (세전)")}</th><th>{T("청구 기록")}</th><th>{T("청구액 (세금 포함)")}</th><th>{T("입금")}</th><th></th>
    </tr></thead><tbody>
      {monthRows.map(({ b, expected, recs }) => {
        const total = recs.reduce((s, x) => s + x.amountTotal, 0);
        const paid = recs.filter((x) => x.status === "paid");
        return <tr key={b.id}>
          <td><b>{b.name}</b>{b.billingParty && <div style={{ fontSize: 11, color: "var(--faint)" }}>{T("청구처")}: {b.billingParty}</div>}</td>
          <td className="num">{expected != null ? yen(expected) : "—"}</td>
          <td>{recs.length ? recs.map((x) => <div key={x.id} style={{ fontSize: 12 }}>{x.billingNo || T("(번호 없음)")} <Pill cls={STATUS_PILL[x.status]}>{T(STATUS_LABEL[x.status])}</Pill></div>)
            : <span style={{ color: "var(--critical)", fontSize: 12 }}>{T("미기록")}</span>}</td>
          <td className="num">{recs.length ? yen(total) : "—"}</td>
          <td className="num" style={{ fontSize: 12 }}>{paid.length ? paid.map((x) => <div key={x.id}>{x.paidOn} · {yen(x.paidAmount ?? 0)}</div>) : "—"}</td>
          <td style={{ textAlign: "right" }}><button className="btn" style={sm} onClick={() => newForBrand(b, expected)}>+ {T("청구")}</button></td>
        </tr>;
      })}
      <tr>
        <td><b>KOGS</b><div style={{ fontSize: 11, color: "var(--faint)" }}>{T("월 수수료 (파견 인원 표 기준)")}</div></td>
        <td className="num">{yen(kogsLines(staff, month).reduce((s, l) => s + (l.amount ?? 0), 0))}</td>
        <td>{kogsRecs.length ? kogsRecs.map((x) => <div key={x.id} style={{ fontSize: 12 }}>{x.billingNo} <Pill cls={STATUS_PILL[x.status]}>{T(STATUS_LABEL[x.status])}</Pill></div>)
          : <span style={{ color: "var(--critical)", fontSize: 12 }}>{T("미기록")}</span>}</td>
        <td className="num">{kogsRecs.length ? yen(kogsRecs.reduce((s, x) => s + x.amountTotal, 0)) : "—"}</td>
        <td className="num" style={{ fontSize: 12 }}>{kogsRecs.filter((x) => x.status === "paid").map((x) => <div key={x.id}>{x.paidOn} · {yen(x.paidAmount ?? 0)}</div>)}</td>
        <td style={{ textAlign: "right" }}><button className="btn" style={sm} onClick={newKogs}>+ {T("KOGS 청구 만들기")}</button></td>
      </tr>
    </tbody></table></div>

    {/* ② 청구 기록 */}
    <div className="sec-h"><h2>{T("청구 기록")}</h2>
      <div className="filterbar" style={{ margin: 0 }}>
        <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="month">{T("이 달")}</option><option value="open">{T("미입금 전체")}</option><option value="all">{T("전체")}</option>
        </select>
      </div></div>
    {!list.length ? <div className="placeholder">{T("청구 기록이 없어요.")}</div> :
      <div className="tablewrap"><table><thead><tr>
        <th>{T("청구번호")}</th><th>{T("청구처")}</th><th>{T("귀속 월")}</th><th>{T("종류")}</th><th>{T("금액 (세금 포함)")}</th><th>{T("지급기한")}</th><th>{T("상태")}</th><th></th>
      </tr></thead><tbody>
        {list.map((b) => {
          const p = b.paymentId ? payById.get(b.paymentId) : null;
          const sup = b.billingNo && superseded.has(b.billingNo);
          return <tr key={b.id} style={b.status === "void" || sup ? { opacity: 0.55 } : undefined}>
            <td className="num"><b>{b.billingNo || "—"}</b>
              {b.mergedFromNos.length > 0 && <div style={{ fontSize: 10.5, color: "var(--faint)" }}>{T("합산")}: {b.mergedFromNos.join(", ")}</div>}
              {b.replacesNo && <div style={{ fontSize: 10.5, color: "var(--faint)" }}>{T("대체")}: {b.replacesNo}</div>}
              {sup && <div style={{ fontSize: 10.5, color: "var(--warning)" }}>{T("다른 청구로 합산·재발행됨")}</div>}</td>
            <td>{partyOf(b)}{b.payerKana && <div style={{ fontSize: 10.5, color: "var(--faint)" }}>{b.payerKana}</div>}</td>
            <td className="num">{b.yearMonth}</td>
            <td>{T(KIND_LABEL[b.kind])}{!b.taxApplicable && <div style={{ fontSize: 10.5, color: "var(--faint)" }}>{T("소비세 없음")}</div>}</td>
            <td className="num">{b.currency !== "JPY" ? `${b.currency} ${fmt(b.amountTotal)}` : yen(b.amountTotal)}</td>
            <td className="num">{b.dueOn ?? "—"}</td>
            <td><Pill cls={STATUS_PILL[b.status]}>{T(STATUS_LABEL[b.status])}</Pill>
              {b.status === "paid" && <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 2 }}>{b.paidOn} · {yen(b.paidAmount ?? 0)}</div>}
              {b.status === "needs_check" && p && <div style={{ fontSize: 10.5, color: "var(--critical)", marginTop: 2 }}>{T("입금")} {yen(p.amount)} ({T("차이")} {yen(p.diff ?? 0)})</div>}</td>
            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
              {(b.status === "issued" || b.status === "draft") && <button className="btn acc" style={{ ...sm, marginRight: 6 }} onClick={() => setPay(b)}>{T("입금 처리")}</button>}
              {b.status === "needs_check" && <>
                <button className="btn acc" style={{ ...sm, marginRight: 6 }} onClick={() => confirmDiff(b)}>{T("차이 확정")}</button>
                <button className="btn" style={{ ...sm, marginRight: 6 }} onClick={() => undo(b)}>{T("대조 취소")}</button></>}
              {b.status === "paid" && <button className="btn" style={{ ...sm, marginRight: 6 }} onClick={() => undo(b)}>{T("입금 취소")}</button>}
              <button className="btn" style={sm} onClick={() => setEdit({ isNew: false, b })}>{b.status === "paid" || b.status === "needs_check" ? T("보기") : T("수정")}</button>
            </td>
          </tr>;
        })}
      </tbody></table></div>}

    {/* ③ KOGS 파견 인원 */}
    <div className="sec-h"><h2>{T("KOGS 파견 인원")}</h2>
      <button className="btn" onClick={() => setStaffEdit({ isNew: true, s: { id: "", kind: "staff", name: "", monthlyFee: 0, startDate: null, endDate: null, note: null, sort: staff.length } })}>+ {T("인원 추가")}</button></div>
    <div className="tablewrap"><table><thead><tr>
      <th>{T("이름")}</th><th>{T("월 수수료")}</th><th>{T("시작일")}</th><th>{T("종료일")}</th><th>{monthLabel(month)} {T("청구액 (일할)")}</th><th></th>
    </tr></thead><tbody>
      {staff.map((s) => {
        const l = kogsLines([s], month)[0];
        return <tr key={s.id}>
          <td><b>{s.name}</b>{s.kind === "base" && <span className="chip" style={{ marginLeft: 6 }}>{T("기본")}</span>}{s.note && <div style={{ fontSize: 11, color: "var(--faint)" }}>{s.note}</div>}</td>
          <td className="num">{yen(s.monthlyFee)}</td>
          <td className="num">{s.startDate ?? "—"}</td><td className="num">{s.endDate ?? "—"}</td>
          <td className="num">{l ? yen(l.amount ?? 0) : <span style={{ color: "var(--faint)" }}>{T("해당 없음")}</span>}</td>
          <td style={{ textAlign: "right" }}><button className="btn" style={sm} onClick={() => setStaffEdit({ isNew: false, s })}>{T("수정")}</button></td>
        </tr>;
      })}
    </tbody></table></div>
    <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 8 }}>{T("일할 계산 = 월 수수료 × 해당 일수 ÷ 그 달 일수 (1엔 미만 반올림). 소비세 10%, 지급기한 익월 10일, GMO 계좌, 번호 No.YYYYMMDD-001.")}</div>

    {/* ④ 배분 대상 */}
    <div className="sec-h"><h2>{T("배분 대상 (CC 몫)")}</h2>
      <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {aSel.size > 0 && <button className="btn acc" onClick={() => setPayout(allocations.filter((a) => aSel.has(a.id)))}>{T("지급 완료 처리")} ({aSel.size})</button>}
        <button className="btn" onClick={() => downloadText(`二次利用料_配分台帳_${localDate().replace(/-/g, "")}.csv`, ledgerCsv(allocations, creators, (id) => (id ? brandById.get(id)?.name ?? null : null)))}>⬇ {T("台帳 형식 CSV")}</button>
      </span></div>
    <div className="grid-kpi" style={{ marginBottom: 12 }}>
      {(["not_billed", "awaiting_payment", "eligible", "paid_out"] as AllocStatus[]).map((s) => (
        <div key={s} className="kpi"><div className="lab">{T(ALLOC_LABEL[s])}</div><div className="val num" style={{ fontSize: 20 }}>{yen(sumBy(s))}</div></div>
      ))}
    </div>
    <div className="filterbar">
      <select value={aFilter} onChange={(e) => { setAFilter(e.target.value as typeof aFilter); setASel(new Set()); }}>
        <option value="todo">{T("미지급 전체")}</option><option value="all">{T("전체")}</option>
        {(Object.keys(ALLOC_LABEL) as AllocStatus[]).map((s) => <option key={s} value={s}>{T(ALLOC_LABEL[s])}</option>)}
      </select>
      <span className="count">{aList.length}{T("건")}</span>
    </div>
    {!aList.length ? <div className="placeholder">{T("배분 대상이 없어요.")}</div> :
      <div className="tablewrap"><table><thead><tr>
        <th style={{ width: 30 }}></th><th>{T("관리No")}</th><th>{T("크리에이터")}</th><th>{T("브랜드 · 청구번호")}</th><th>{T("내용")}</th>
        <th>{T("청구액 (세전)")}</th><th>{T("배분 (세전)")}</th><th>{T("소비세")}</th><th>{T("배분 (세금 포함)")}</th><th>{T("상태")}</th><th></th>
      </tr></thead><tbody>
        {aList.map((a) => {
          const c = creatorById.get(a.creatorId);
          return <tr key={a.id}>
            <td>{payable(a) && <input type="checkbox" checked={aSel.has(a.id)} onChange={() => setASel((s) => { const n = new Set(s); n.has(a.id) ? n.delete(a.id) : n.add(a.id); return n; })} />}</td>
            <td className="num" style={{ fontWeight: 600 }}>{a.ledgerNo}</td>
            <td>{c ? <>{c.code && <span style={{ color: "var(--faint)", fontSize: 11 }}>{c.code} </span>}{c.name}</> : "—"}</td>
            <td style={{ fontSize: 12 }}>{a.brandLabel ?? (a.brandId ? brandById.get(a.brandId)?.name : "—")}<div style={{ color: "var(--faint)" }}>{a.billingNo ?? T("미청구")}</div></td>
            <td className="wt-long" style={{ fontSize: 12, maxWidth: 220 }}><div className="clamp2" title={a.target ?? undefined}>{a.target}</div><div style={{ color: "var(--faint)", fontSize: 10.5 }}>{a.rule === "claim" ? T("청구액 기준 (第1回)") : T("입금액 기준")} · {a.ratio}%</div></td>
            <td className="num">{a.claimExTax != null ? yen(a.claimExTax) : "—"}</td>
            <td className="num">{yen(a.allocExTax)}</td><td className="num">{yen(a.tax)}</td>
            <td className="num" style={{ fontWeight: 700 }}>{yen(a.allocTotal)}</td>
            <td><Pill cls={ALLOC_PILL[a.status]}>{T(ALLOC_LABEL[a.status])}{a.settlementRound ? ` · 第${a.settlementRound}回` : ""}</Pill>
              {a.advance && <div style={{ fontSize: 10.5, color: "var(--warning)", marginTop: 2 }} title={a.advanceReason ?? ""}>{T("선지급 예외")}</div>}
              {a.paidOutOn && <div style={{ fontSize: 10.5, color: "var(--muted)" }}>{a.paidOutOn}</div>}</td>
            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
              {/* 줄마다 버튼 대신 「…」 메뉴 (선지급·대상 외·되돌리기) */}
              <RowMenu items={[
                a.status !== "paid_out" && a.status !== "excluded" && a.status !== "eligible" && !a.advance && { label: T("선지급"), onClick: () => setAdvance(a) },
                a.status !== "paid_out" && a.status !== "excluded" && { label: T("대상 외"), onClick: () => exclude(a) },
                a.status === "excluded" && { label: T("되돌리기"), onClick: () => unexclude(a) },
              ]} />
            </td>
          </tr>;
        })}
      </tbody></table></div>}
    <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 8 }}>{T("배분 규칙: 第1回(2026-12-10 지급)는 청구액(세전)×50%+소비세. 第2回부터는 입금액(세금 포함)×50%를 세전·소비세로 분할(세전 = 반올림(×10/11), 원천징수 없음). 입금 확인 전에는 지급할 수 없고, 선지급은 사유를 적어야 합니다.")}</div>

    {edit && <BillingEditModal init={edit.b} isNew={edit.isNew} brands={brands} creators={creators} allocations={allocations} billings={billings}
      onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    {pay && <PayModal target={pay} billings={billings.filter(isOpen)} partyOf={partyOf} onClose={() => setPay(null)} onDone={() => { setPay(null); load(); }} />}
    {staffEdit && <StaffModal init={staffEdit.s} isNew={staffEdit.isNew} onClose={() => setStaffEdit(null)} onSaved={() => { setStaffEdit(null); load(); }} />}
    {payout && <PayoutModal rows={payout} creators={creators} rounds={allocations.map((a) => a.settlementRound ?? 0)} onClose={() => setPayout(null)} onDone={() => { setPayout(null); setASel(new Set()); load(); }} />}
  </>);
}

/* ── 청구 기록 추가·수정 ── */
function BillingEditModal({ init, isNew, brands, creators, allocations, billings, onClose, onSaved }: {
  init: BrandBilling; isNew: boolean; brands: Brand[]; creators: Creator[]; allocations: Allocation[]; billings: BrandBilling[]; onClose: () => void; onSaved: () => void;
}) {
  const [f, setF] = useState<BrandBilling>({ ...init, lines: init.lines.map((l) => ({ ...l })) });
  const [busy, setBusy] = useState(false);
  const locked = f.status === "paid" || f.status === "needs_check";
  const up = <K extends keyof BrandBilling>(k: K, v: BrandBilling[K]) => setF((x) => ({ ...x, [k]: v }));
  const upLine = (i: number, p: Partial<BillingLine>) => setF((x) => ({ ...x, lines: x.lines.map((l, j) => (j === i ? { ...l, ...p } : l)) }));
  const ex = f.lines.reduce((s, l) => s + Math.round((l.qty || 0) * (l.unit || 0)), 0);
  const tax = f.taxApplicable ? Math.round(ex * f.taxRate) : 0;
  // 아직 청구와 연결 안 된 台帳 행 (예: SEC-011 23yearsold 청구 전)
  const linkable = allocations.filter((a) => !a.billingId && a.status === "not_billed");
  const actives = [...creators].filter((c) => c.status === "active" || f.lines.some((l) => l.creatorId === c.id)).sort((a, b) => (a.code ?? "").localeCompare(b.code ?? "", undefined, { numeric: true }));
  async function save() {
    if (!f.yearMonth.match(/^\d{4}-\d{2}$/)) { alert(T("귀속 월은 YYYY-MM 형식으로 입력해주세요")); return; }
    if (!f.brandId && !f.party?.trim()) { alert(T("브랜드 또는 청구처를 입력해주세요")); return; }
    if (f.status === "void" && !f.voidReason?.trim()) { alert(T("무효 사유를 입력해주세요")); return; }
    const no = f.billingNo?.trim();
    if (no && billings.some((b) => b.id !== f.id && b.billingNo === no)) { alert(T("같은 청구번호가 이미 있어요")); return; }
    if (f.lines.some((l) => l.allocate && !l.creatorId)) { alert(T("배분 대상 줄에는 크리에이터를 선택해주세요")); return; }
    setBusy(true);
    try { await saveBilling(f, isNew); onSaved(); } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  async function remove() {
    if (!confirm(T("이 청구 기록을 삭제할까요? 발행한 청구서라면 삭제 대신 ‘무효’로 바꾸세요."))) return;
    try { await deleteBilling(f.id); onSaved(); } catch (e) { alert(T("삭제 실패: ") + (e as Error).message); }
  }
  return (
    <Modal title={isNew ? T("청구 기록 추가") : `${T("청구 기록")} ${f.billingNo ?? ""}`} onClose={onClose} width={860}
      footer={<>
        {!isNew && !locked && <button className="btn" style={{ marginRight: "auto", color: "var(--critical)", borderColor: "var(--critical)" }} onClick={remove}>{T("삭제")}</button>}
        <button className="btn" onClick={onClose}>{T("닫기")}</button>
        <button className="btn acc" disabled={busy} onClick={save}>{T("저장")}</button></>}>
      {locked && <div className="callout" style={{ background: "var(--surface-2)", marginBottom: 12 }}><div className="s">{T("입금 처리된(또는 확인 필요) 청구는 줄·금액을 바꿀 수 없어요. 고치려면 먼저 입금 처리를 취소하세요. 메모·발송 수단 등은 저장됩니다.")}</div></div>}
      <div style={grid2}>
        <Field label={T("청구번호")}><input style={inp} value={f.billingNo ?? ""} placeholder="INV-20261211-001" onChange={(e) => up("billingNo", e.target.value)} /></Field>
        <Field label={T("브랜드")}><select style={inp} value={f.brandId ?? ""} onChange={(e) => {
          const id = e.target.value || null;
          if (!isNew || !id) { up("brandId", id); return; }
          const br = brands.find((x) => x.id === id);   // 새 기록: 브랜드를 고르면 그 브랜드 청구 기본값으로
          setF((x) => ({ ...x, brandId: id, party: x.party || br?.billingParty || null, ...brandDefaults(br, billings.find((y) => y.brandId === id)) }));
        }}>
          <option value="">{T("(브랜드 아님 · 청구처만)")}</option>{brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label={T("청구처 (브랜드와 다를 때)")}><input style={inp} value={f.party ?? ""} placeholder={T("예: KOGS, 팀크리투스")} onChange={(e) => up("party", e.target.value)} /></Field>
        <Field label={T("귀속 월")}><input style={inp} value={f.yearMonth} placeholder="2026-12" onChange={(e) => up("yearMonth", e.target.value)} /></Field>
        <Field label={T("종류")}><select style={inp} value={f.kind} onChange={(e) => up("kind", e.target.value as BillingKind)}>
          {(Object.keys(KIND_LABEL) as BillingKind[]).map((k) => <option key={k} value={k}>{T(KIND_LABEL[k])}</option>)}</select></Field>
        <Field label={T("상태")}><select style={inp} value={f.status} disabled={locked} onChange={(e) => up("status", e.target.value as BrandBilling["status"])}>
          {locked ? <option value={f.status}>{T(STATUS_LABEL[f.status])}</option> : (["draft", "issued", "void"] as const).map((s) => <option key={s} value={s}>{T(STATUS_LABEL[s])}</option>)}</select></Field>
        <Field label={T("발행일")}><input style={inp} type="date" value={f.issuedOn ?? ""} onChange={(e) => up("issuedOn", e.target.value || null)} /></Field>
        <Field label={T("지급기한")}><input style={inp} type="date" value={f.dueOn ?? ""} onChange={(e) => up("dueOn", e.target.value || null)} /></Field>
        <Field label={T("받을 계좌")}><select style={inp} value={f.bank ?? ""} onChange={(e) => up("bank", e.target.value || null)}>
          <option value="GMO">GMO</option><option value="SBJ">SBJ</option><option value="">—</option></select></Field>
        <Field label={T("통화")}><select style={inp} value={f.currency} onChange={(e) => up("currency", e.target.value)}>
          {["JPY", "KRW", "USD"].map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
        <Field label={T("청구서 언어")}><select style={inp} value={f.docLang} onChange={(e) => up("docLang", e.target.value as "ja" | "en")}>
          <option value="ja">{T("일문")}</option><option value="en">{T("영문")}</option></select></Field>
        <Field label={T("발송 수단")}><select style={inp} value={f.sendVia ?? ""} onChange={(e) => up("sendVia", (e.target.value || null) as BrandBilling["sendVia"])}>
          <option value="mail">{T("메일")}</option><option value="slack">Slack</option><option value="line">LINE</option><option value="">—</option></select></Field>
        <Field label={T("입금자 이름 — 은행 CSV 대조용 (여러 개면 ; 로 구분)")}><input style={inp} value={f.payerKana ?? ""} placeholder="ｶ)ｾﾓｶﾝﾊﾟﾆｰ" onChange={(e) => up("payerKana", e.target.value)} /></Field>
        <Field label={T("대체된 청구번호 (재발행 전 번호)")}><input style={inp} value={f.replacesNo ?? ""} onChange={(e) => up("replacesNo", e.target.value)} /></Field>
        <Field label={T("합산된 원본 청구번호 (쉼표로 구분)")}><input style={inp} value={f.mergedFromNos.join(", ")} placeholder="INV-20260901-001, INV-20261001-001"
          onChange={(e) => up("mergedFromNos", e.target.value.split(/[,\s、]+/).filter(Boolean))} /></Field>
      </div>
      {f.status === "void" && <Field label={T("무효 사유 (필수)")}><input style={inp} value={f.voidReason ?? ""} onChange={(e) => up("voidReason", e.target.value)} /></Field>}
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, marginBottom: 12 }}>
        <input type="checkbox" checked={f.taxApplicable} disabled={locked} onChange={(e) => up("taxApplicable", e.target.checked)} />
        {T("소비세 대상 (10%)")} <span style={{ color: "var(--faint)", fontSize: 12 }}>{T("— 해외 청구는 체크 해제 (CC 배분은 해외 입금도 세전+소비세로 분할)")}</span></label>

      <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", margin: "6px 0" }}>{T("줄 항목")}</div>
      <div className="tablewrap"><table><thead><tr>
        <th>{T("항목")}</th><th style={{ width: 60 }}>{T("수량")}</th><th style={{ width: 110 }}>{T("단가 (세전)")}</th><th>{T("금액")}</th>
        <th>{T("배분 대상")}</th><th>{T("크리에이터")}</th><th style={{ width: 60 }}>%</th><th>{T("台帳 연결")}</th><th></th>
      </tr></thead><tbody>
        {f.lines.map((l, i) => (
          <tr key={l.key ?? i}>
            <td><input style={{ ...inp, padding: "6px 8px", minWidth: 180 }} disabled={locked} value={l.label} onChange={(e) => upLine(i, { label: e.target.value })} /></td>
            <td><input style={{ ...inp, padding: "6px 8px" }} type="number" disabled={locked} value={l.qty} onChange={(e) => upLine(i, { qty: +e.target.value })} /></td>
            <td><input style={{ ...inp, padding: "6px 8px" }} type="number" disabled={locked} value={l.unit} onChange={(e) => upLine(i, { unit: +e.target.value })} /></td>
            <td className="num">{fmt(Math.round((l.qty || 0) * (l.unit || 0)))}</td>
            <td style={{ textAlign: "center" }}><input type="checkbox" disabled={locked} checked={!!l.allocate} onChange={(e) => upLine(i, { allocate: e.target.checked })} /></td>
            <td><select style={{ ...inp, padding: "6px 8px", minWidth: 120 }} disabled={locked || !l.allocate} value={l.creatorId ?? ""} onChange={(e) => upLine(i, { creatorId: e.target.value || null })}>
              <option value="">—</option>{actives.map((c) => <option key={c.id} value={c.id}>{c.code ? `${c.code} ` : ""}{c.name}</option>)}</select></td>
            <td><input style={{ ...inp, padding: "6px 8px" }} type="number" disabled={locked || !l.allocate} value={l.ratio ?? 50} onChange={(e) => upLine(i, { ratio: +e.target.value })} /></td>
            <td><select style={{ ...inp, padding: "6px 8px", minWidth: 100 }} disabled={locked || !l.allocate} value={l.ledgerNo ?? ""} onChange={(e) => upLine(i, { ledgerNo: e.target.value || null })}>
              <option value="">—</option>
              {[...linkable.filter((a) => !l.creatorId || a.creatorId === l.creatorId), ...(l.ledgerNo && !linkable.some((a) => a.ledgerNo === l.ledgerNo) ? [{ ledgerNo: l.ledgerNo, target: "" } as Allocation] : [])]
                .map((a) => <option key={a.ledgerNo} value={a.ledgerNo}>{a.ledgerNo} {a.target?.slice(0, 16)}</option>)}</select></td>
            <td>{!locked && <button className="iconbtn" onClick={() => setF((x) => ({ ...x, lines: x.lines.filter((_, j) => j !== i) }))}>✕</button>}</td>
          </tr>
        ))}
      </tbody></table></div>
      {!locked && <button className="btn" style={{ ...sm, marginTop: 8 }} onClick={() => setF((x) => ({ ...x, lines: [...x.lines, { label: "", qty: 1, unit: 0, allocate: false, ratio: 50 }] }))}>+ {T("줄 추가")}</button>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 18, marginTop: 10, fontSize: 13 }}>
        <span>{T("세전")} <b className="num">{fmt(ex)}</b></span><span>{T("소비세")} <b className="num">{fmt(tax)}</b></span>
        <span>{T("합계")} <b className="num" style={{ color: "var(--accent-ink)" }}>{f.currency} {fmt(ex + tax)}</b></span>
      </div>
      <div style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 6 }}>{T("‘배분 대상’에 체크한 줄만 크리에이터 몫(기본 50%)이 생깁니다. 예: ah!channel(미디어팀) 줄은 체크하지 않음. 입금 확인 전에는 ‘입금 대기’로 표시됩니다.")}</div>
      <Field label={T("메모")}><input style={inp} value={f.note ?? ""} onChange={(e) => up("note", e.target.value)} /></Field>
    </Modal>
  );
}

/* ── 입금 처리 (ccos_sync_billing_mark_paid) ── */
function PayModal({ target, billings, partyOf, onClose, onDone }: { target: BrandBilling; billings: BrandBilling[]; partyOf: (b: BrandBilling) => string; onClose: () => void; onDone: () => void }) {
  const candidates = billings.filter((b) => b.status !== "needs_check" && !b.paymentId);
  const [sel, setSel] = useState<Set<string>>(new Set([target.id]));
  const [paidOn, setPaidOn] = useState(localDate());
  const [amount, setAmount] = useState<string>(String(target.amountTotal));
  const [bank, setBank] = useState(target.bank ?? "GMO");
  const [payer, setPayer] = useState(target.payerKana ?? "");
  const [busy, setBusy] = useState(false);
  const chosen = candidates.filter((b) => sel.has(b.id));
  const expected = chosen.reduce((s, b) => s + b.amountTotal, 0);
  const amt = +amount || 0;
  const diff = amt - expected;
  const others = candidates.filter((b) => b.id !== target.id && (partyOf(b) === partyOf(target) || (target.payerKana && b.payerKana === target.payerKana)));
  async function go() {
    if (!amt || !paidOn) { alert(T("입금일과 실제 입금액을 입력해주세요")); return; }
    setBusy(true);
    try {
      const r = await markPaid({ billingIds: chosen.map((b) => b.id), paidOn, amount: amt, bank, payerName: payer || null });
      if (!r.ok) alert(r.error ?? T("처리 실패"));
      else { if (r.status === "needs_check") alert(T("입금액이 청구 합계와 달라 ‘확인 필요’로 남겼어요. 청구 기록에서 ‘차이 확정’ 또는 ‘대조 취소’를 하세요.")); onDone(); }
    } catch (e) { alert(T("처리 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (
    <Modal title={T("입금 처리")} onClose={onClose} width={560}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy || !chosen.length} onClick={go}>{diff === 0 ? T("입금 완료로 기록") : T("확인 필요로 기록")}</button></>}>
      <div style={{ fontSize: 12, color: "var(--faint)", marginBottom: 10 }}>{T("은행 입금내역(CSV)의 실제 금액을 그대로 적어주세요. 청구 합계와 다르면 자동 확정하지 않고 ‘확인 필요’로 남깁니다.")}</div>
      <div style={grid2}>
        <Field label={T("입금일")}><input style={inp} type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
        <Field label={T("실제 입금액")}><input style={inp} type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label={T("은행")}><select style={inp} value={bank} onChange={(e) => setBank(e.target.value)}><option value="GMO">GMO</option><option value="SBJ">SBJ</option></select></Field>
        <Field label={T("송금자 이름 (CSV 그대로)")}><input style={inp} value={payer} onChange={(e) => setPayer(e.target.value)} /></Field>
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", margin: "4px 0 6px" }}>{T("이 입금으로 갚은 청구")}</div>
      {[target, ...others].map((b) => (
        <label key={b.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, padding: "4px 0" }}>
          <input type="checkbox" checked={sel.has(b.id)} disabled={b.id === target.id} onChange={() => setSel((s) => { const n = new Set(s); n.has(b.id) ? n.delete(b.id) : n.add(b.id); return n; })} />
          <span className="num">{b.billingNo || "—"}</span><span style={{ color: "var(--muted)" }}>{partyOf(b)} · {b.yearMonth}</span><b className="num" style={{ marginLeft: "auto" }}>{yen(b.amountTotal)}</b>
        </label>
      ))}
      <div className="callout" style={{ marginTop: 10, background: diff === 0 ? "var(--success-weak)" : "var(--warning-weak)" }}><div style={{ width: "100%", fontSize: 13 }}>
        {T("청구 합계")} <b className="num">{yen(expected)}</b> · {T("입금액")} <b className="num">{yen(amt)}</b>
        {diff !== 0 && <> · {T("차이")} <b className="num" style={{ color: "var(--critical)" }}>{yen(diff)}</b> → {T("확인 필요")}</>}
      </div></div>
    </Modal>
  );
}

/* ── KOGS 파견 인원 ── */
function StaffModal({ init, isNew, onClose, onSaved }: { init: KogsStaff; isNew: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<KogsStaff>({ ...init });
  const up = <K extends keyof KogsStaff>(k: K, v: KogsStaff[K]) => setF((x) => ({ ...x, [k]: v }));
  async function save() {
    if (!f.name.trim()) { alert(T("이름을 입력해주세요")); return; }
    if (f.startDate && f.endDate && f.endDate < f.startDate) { alert(T("종료일이 시작일보다 빠릅니다")); return; }
    try { await saveKogsStaff(f, isNew); onSaved(); } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
  }
  async function remove() {
    if (!confirm(T("삭제할까요? 그만두는 경우에는 삭제 대신 종료일을 입력하세요 (지난 달 청구 계산에 필요)."))) return;
    try { await deleteKogsStaff(f.id); onSaved(); } catch (e) { alert(T("삭제 실패: ") + (e as Error).message); }
  }
  return (
    <Modal title={isNew ? T("KOGS 파견 인원 추가") : T("KOGS 파견 인원 수정")} onClose={onClose} width={480}
      footer={<>{!isNew && <button className="btn" style={{ marginRight: "auto", color: "var(--critical)", borderColor: "var(--critical)" }} onClick={remove}>{T("삭제")}</button>}
        <button className="btn" onClick={onClose}>{T("닫기")}</button><button className="btn acc" onClick={save}>{T("저장")}</button></>}>
      <Field label={T("구분")}><select style={inp} value={f.kind} onChange={(e) => up("kind", e.target.value as KogsStaff["kind"])}>
        <option value="staff">{T("파견 인원")}</option><option value="base">{T("기본 업무위탁수수료")}</option></select></Field>
      <Field label={T("이름")}><input style={inp} value={f.name} onChange={(e) => up("name", e.target.value)} /></Field>
      <Field label={T("월 수수료 (세전)")}><input style={inp} type="number" value={f.monthlyFee} onChange={(e) => up("monthlyFee", +e.target.value)} /></Field>
      <div style={grid2}>
        <Field label={T("시작일 (비우면 처음부터)")}><input style={inp} type="date" value={f.startDate ?? ""} onChange={(e) => up("startDate", e.target.value || null)} /></Field>
        <Field label={T("종료일 (비우면 계속)")}><input style={inp} type="date" value={f.endDate ?? ""} onChange={(e) => up("endDate", e.target.value || null)} /></Field>
      </div>
      <Field label={T("메모")}><input style={inp} value={f.note ?? ""} onChange={(e) => up("note", e.target.value)} /></Field>
    </Modal>
  );
}

/* ── 지급 완료 처리 (정산 회차) ── */
function PayoutModal({ rows, creators, rounds, onClose, onDone }: { rows: Allocation[]; creators: Creator[]; rounds: number[]; onClose: () => void; onDone: () => void }) {
  const [round, setRound] = useState(Math.max(1, ...rounds) + 1);
  const [date, setDate] = useState(localDate());
  const prevMonth = (() => { const d = new Date(+date.slice(0, 4), +date.slice(5, 7) - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; })();
  const [prefix, setPrefix] = useState(`INV-${prevMonth}-`);
  const [busy, setBusy] = useState(false);
  const code = (id: string) => creators.find((c) => c.id === id)?.code ?? "";
  const total = rows.reduce((s, a) => s + a.allocTotal, 0);
  async function go() {
    if (!confirm(`第${round}回 · ${date} · ${rows.length}${T("건")} ${yen(total)} — ${T("지급 완료로 기록할까요?")}`)) return;
    setBusy(true);
    try {
      for (const a of rows) await patchAllocation(a.id, { status: "paid_out", settlement_round: round, paid_out_on: date, payout_invoice_no: `${prefix}${code(a.creatorId)}` });
      onDone();
    } catch (e) { alert(T("처리 실패: ") + (e as Error).message); onDone(); }
    setBusy(false);
  }
  return (
    <Modal title={T("지급 완료 처리")} onClose={onClose} width={480}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy} onClick={go}>{T("지급 완료로 기록")}</button></>}>
      <div style={grid2}>
        <Field label={T("정산 회차 (第N回)")}><input style={inp} type="number" min={2} value={round} onChange={(e) => setRound(+e.target.value)} /></Field>
        <Field label={T("振込日")}><input style={inp} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      <Field label={T("合算先請求書 번호 앞부분 (뒤에 CC 번호가 붙음)")}><input style={inp} value={prefix} onChange={(e) => setPrefix(e.target.value)} /></Field>
      <div style={{ fontSize: 13 }}>{rows.length}{T("건")} · {T("합계")} <b className="num">{yen(total)}</b></div>
      {rows.some((a) => a.status !== "eligible") && <div style={{ fontSize: 12, color: "var(--warning)", marginTop: 6 }}>{T("입금 확인 전 선지급 예외 건이 포함되어 있어요.")}</div>}
    </Modal>
  );
}
