"use client";
import { useState, useEffect, useCallback, Fragment } from "react";
import type { Brand, BrandType, BrandWorkflow, BrandProduct, Creator, Content, ContentSched, Deal, DealType, BallHolder, Contract, Assignment, BestWork } from "@/lib/types";
import { Avatar } from "./Avatar";
import { Modal, Field, inp } from "./Modal";
import { ContentArchive } from "./ContentArchive";
import { TrendLine, MiniSpark, Donut, Bars } from "./charts";
import { fmt, kfmt, yen, engRate, monthOf, contentMonth, registerCreatorCodes, withCode, creatorCode, localDT, canonicalIgUrl } from "@/lib/format";
import { UNIT_PRICE, ALL_BRANDS, BRAND_COLOR, accounts as ACCOUNTS } from "@/lib/data/seed";
import { supabaseConfigured, getSupabase } from "@/lib/supabase/client";
import { saveCreator, deleteCreator, patchCreator, setCreatorDormant, saveDeal, deleteDeal, setDealStep, setAssignment, createDealContent, saveBrand, deleteBrand, getBrandProducts, addBrandProduct, deleteBrandProduct, getProductAssignments, setProductAssignment, getSecondaryRequests, createSecondaryRequest, setSecondaryStatus, setSecondaryAdCode, setCreatorConsent, tagContentBrand, getAccounts, type AccountRow, setBrandMonthly, createPlannedContent, updateContentSchedule, updateDealSchedule, deleteContent, uploadAttachment, patchContentFields, getOrientSheets, addOrientSheet, deleteOrientSheet, translateOrientSheet, translateAllOrientSheets, getFeedback, getFeedbackFull, saveFeedback, type FeedbackAttachment, bulkShip, getAccountSeries, getAudience, exportDealsXlsx, getDealShareUrl, logManualDealStep, autoAdvanceDealStep, setDealDropped } from "@/lib/data/writes";
import { audienceFromRow, type AudienceView } from "@/lib/ig/sync";
import { splitSegments, type FollowerPoint } from "@/lib/ig/rules";
import { DEAL_STEP, type StepTrigger } from "@/lib/deals/step";
import type { SecondaryReq, SecondaryScope, OrientSheet, Client } from "@/lib/types";
import { getClients, saveClient, deleteClient } from "@/lib/data/writes";
import { SECONDARY_SCOPE_LABEL } from "@/lib/types";
import { isMaster, displayId } from "@/lib/roles";
import { T, getLang } from "@/lib/i18n";
import { BrandBillingView } from "./BrandBilling";
import { RowMenu, type RowMenuItem } from "./RowMenu";
import { IgCard, InsightShotRequests, igBucket, startIgConnect, type IgBucket } from "./IgConnect";
import { loadMyAllocations, ALLOC_LABEL, type Allocation } from "@/lib/billing";
import { ScorecardView } from "./Scorecard";
import { OrientCard, orientText } from "./OrientCard";
import { CreatorContractCard, BrandContractCard, ContractStatePill } from "./ContractCard";
import type { ContractAlert } from "@/lib/contractRegistry/types";
import { CreatorStateBadge } from "./CreatorStateBadge";
import { creatorStateKey, isContractEnded, inContractMonth, isHiddenCreator, hideReason, splitCreators, planCopyLastMonth, canCreateCard, cardShortfall, noNewWorkReason } from "@/lib/creatorState";
import { HiddenToggle, hiddenSuffix } from "./HiddenToggle";
import { BrandSelect, splitBrands } from "./BrandSelect";
import { brandActiveIn } from "@/lib/contracts";

export interface Bundle {
  brands: Brand[]; creators: Creator[]; contents: Content[];
  deals: Deal[]; contracts: Contract[]; assignments: Assignment[];
}

function Kpi({ lab, val, unit, delta, dir, spark }: { lab: string; val: string | number; unit?: string; delta?: string; dir?: "up" | "down"; spark?: number[] }) {
  return (
    <div className="kpi">
      <div className="lab">{lab}</div>
      <div className="val">{val}{unit && <small> {unit}</small>}</div>
      {delta && <div className={`delta ${dir}`}>{dir === "up" ? "▲" : "▼"} {delta}</div>}
      {spark && <div className="spark"><MiniSpark data={spark} /></div>}
    </div>
  );
}
const Placeholder = ({ name }: { name: string }) => (
  <div className="placeholder">{name} — {T("화면 구현 예정 (프로토타입 참고)")}</div>
);
const md = (dt?: string) => dt ? `${+dt.slice(5, 7)}/${+dt.slice(8, 10)}` : "—";
const ymd = (dt?: string | null) => dt ? dt.slice(0, 10).replace(/-/g, "/") : "—"; // 2026/08/27
const md2 = (dt?: string | null) => dt ? `${+dt.slice(5, 7)}/${+dt.slice(8, 10)}` : "—"; // 12/10 (표에서 폭 절약, 전체 날짜는 마우스를 올리면)
// 팔로워 추이 실데이터(creator_account_snapshots) 로드 훅 — 일별 포인트
function useFollowerSeries(creatorId?: string | null): FollowerPoint[] {
  const [pts, setPts] = useState<FollowerPoint[]>([]);
  useEffect(() => { if (!creatorId) { setPts([]); return; } getAccountSeries(creatorId).then(setPts).catch(() => setPts([])); }, [creatorId]);
  return pts;
}
// 일/주/월 집계 — 주·월은 각 기간의 마지막(최신) 팔로워 값 사용
function aggFollowers(points: FollowerPoint[], gran: "d" | "w" | "m"): FollowerPoint[] {
  if (gran === "d") return points;
  const key = (d: string) => gran === "m" ? d.slice(0, 7) : String(Math.floor(new Date(d + "T00:00:00Z").getTime() / 86400000 / 7));
  const last = new Map<string, FollowerPoint>(); // points가 날짜 오름차순이라 마지막 값이 기간 대표
  for (const p of points) last.set(key(p.date), p);
  return [...last.values()];
}
// 작은 그래프용: 기록이 이어지는 마지막 구간만 (끊긴 기간을 이어 그리지 않음)
const recentRun = (points: FollowerPoint[]): number[] | undefined => {
  const seg = splitSegments(points).at(-1) ?? [];
  return seg.length > 1 ? seg.map((p) => p.followers / 1000) : undefined;
};
// 팔로워 추이 카드 (일/주/월 토글 + 스파크라인)
function FollowerTrend({ points, hint }: { points: FollowerPoint[]; hint?: string }) {
  const [gran, setGran] = useState<"d" | "w" | "m">("d");
  const series = aggFollowers(points, gran);
  const has = series.length > 1;
  return (
    <div className="card pad">
      <div className="sec-h" style={{ margin: "0 0 6px", alignItems: "center" }}><h2>{T("팔로워 추이")}</h2>
        <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
          {([["d", "일"], ["w", "주"], ["m", "월"]] as const).map(([g, l]) => (
            <button key={g} className={`chip ${gran === g ? "p-acc" : ""}`} style={{ cursor: "pointer", border: 0, fontSize: 11 }} onClick={() => setGran(g)}>{T(l)}</button>
          ))}
          {hint && <span className="hint" style={{ marginLeft: 6 }}>{hint}</span>}
        </span>
      </div>
      {has ? <div style={{ marginTop: 8 }}><TrendLine points={series.map((p) => ({ date: p.date, value: p.followers }))} gap={{ d: undefined, w: 13, m: 61 }[gran]} /></div> : <div className="note">{T("Instagram 연동·동기화 후 표시됩니다.")}</div>}
    </div>
  );
}
// 오디언스(성별·연령) 실데이터(audience_snapshots) 로드 훅
const EMPTY_AUD = audienceFromRow(null);
function useAudience(creatorId?: string | null): AudienceView {
  const [aud, setAud] = useState<AudienceView>(EMPTY_AUD);
  useEffect(() => { if (!creatorId) { setAud(EMPTY_AUD); return; } getAudience(creatorId).then(setAud).catch(() => setAud(EMPTY_AUD)); }, [creatorId]);
  return aud;
}
const hasAudience = (a?: AudienceView | null) => !!a && (a.female != null || a.ages.some((x) => x[1] > 0) || a.countries.length > 0);
// 성별 비율: 성별이 확인된 팔로워 기준. 미확인(보통 절반 이상)을 「남성」으로 보여 주지 않고 기준을 함께 적음
export function GenderSplit({ aud }: { aud: Pick<AudienceView, "female" | "unknown"> }) {
  if (aud.female == null) return <div className="note">{T("성별 데이터가 없어요.")}</div>;
  return <>
    <div className="donut-wrap"><Donut pct={aud.female} label={T("여성")} /><div className="legend"><div className="it"><span className="sw" style={{ background: "var(--accent)" }} />{T("여성")} <b className="num">{aud.female}%</b></div><div className="it"><span className="sw" style={{ background: "var(--surface-3)" }} />{T("남성")} <b className="num">{100 - aud.female}%</b></div></div></div>
    <div className="gender-basis">{T("성별이 확인된 팔로워 기준")}{aud.unknown != null && <> · {T("미확인")} {aud.unknown}%</>}</div>
  </>;
}
// 국가 코드 → 표시명(간단 매핑; 없으면 코드 그대로)
const COUNTRY_LABEL: Record<string, string> = { JP: "일본", KR: "한국", US: "미국", TW: "대만", CN: "중국", TH: "태국", VN: "베트남", HK: "홍콩", ID: "인도네시아", PH: "필리핀", SG: "싱가포르", GB: "영국", FR: "프랑스", DE: "독일", CA: "캐나다", AU: "호주" };
// 기본 제목(「브랜드 콘텐츠」「브랜드 콘텐츠 2」 등)을 화면 언어로 바꾸고,
// 같은 크리에이터×브랜드×월에 2건 이상이면 「(1/2)」 번호를 붙인다. 저장된 제목은 그대로(표시만).
const DEFAULT_TITLE_RE = /^(.+) (?:콘텐츠|コンテンツ)(?: (\d+))?$/;
function isDefaultTitle(c: Content) {
  const m = c.product?.match(DEFAULT_TITLE_RE);
  return !!m && (m[1] === c.brandName || m[1] === c.brandId);
}
const sameSlot = (a: Content, b: Content) => a.kind === b.kind && a.status !== "canceled" && b.status !== "canceled"
  && a.creatorName === b.creatorName && (a.brandName ?? a.brandId) === (b.brandName ?? b.brandId) && contentMonth(a) === contentMonth(b);
function contentLabel(c: Content, all: Content[]): string {
  if (!isDefaultTitle(c)) return c.product;
  const base = `${c.brandName ?? c.brandId ?? ""} ${T("콘텐츠")}`;
  if (c.status === "canceled") return base;
  const seq = (x: Content) => +(x.product?.match(DEFAULT_TITLE_RE)?.[2] ?? 0);
  const group = all.filter((x) => sameSlot(x, c)).sort((a, b) => seq(a) - seq(b) || (a.sched?.upload ?? "9999").localeCompare(b.sched?.upload ?? "9999") || a.id.localeCompare(b.id));
  return group.length >= 2 ? `${base} (${group.indexOf(c) + 1}/${group.length})` : base;
}
// 국가/도시 상위 목록 렌더 (막대)
function GeoList({ title, items }: { title: string; items: [string, number][] }) {
  if (!items?.length) return null;
  const max = Math.max(1, ...items.map((i) => i[1]));
  return (
    <div style={{ marginTop: 14 }}>
      <div className="sec-h" style={{ margin: "0 0 8px" }}><h2>{title}</h2></div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {items.map(([k, v]) => (
          <div key={k} style={{ display: "grid", gridTemplateColumns: "90px 1fr 42px", gap: 8, alignItems: "center", fontSize: 12.5 }}>
            <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{COUNTRY_LABEL[k] ? T(COUNTRY_LABEL[k]) : k}</span>
            <div style={{ height: 8, background: "var(--surface-3)", borderRadius: 5, overflow: "hidden" }}><div style={{ height: "100%", width: `${v / max * 100}%`, background: "var(--accent)", borderRadius: 5 }} /></div>
            <span className="num" style={{ textAlign: "right", color: "var(--muted)" }}>{v}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Ring({ p, label }: { p: number; label: string }) {
  return <div className="ring" style={{ ["--p" as string]: p }}><b>{label}</b></div>;
}

const STAGES: [keyof Content["sched"], string][] = [["plan", "기획"], ["shoot", "촬영"], ["edit", "편집"], ["upload", "업로드"]]; // 라벨=한국어 원문(키), 표시 시 T()로 번역(freeze 방지)
function ScheduleRows({ items }: { items: Content[] }) {
  if (!items.length) return <div className="placeholder">{T("예정된 제작 일정이 없어요.")}</div>;
  return (<>{items.map((c) => {
    let currentSet = false;
    return (
      <div className="schedrow" key={c.id}>
        <div className="hd">
          <Avatar name={c.creatorName} size={34} radius={9} />
          <div style={{ flex: 1, minWidth: 0 }}><div className="t">{contentLabel(c, items)}</div><div className="s">{withCode(c.creatorName)} · {c.brandName}</div></div>
          {(c.permalink || (c.views ?? 0) > 0) && <ContentActions c={c} />}
          {c.status === "uploaded" ? <span className="pill p-ok"><span className="d" />{T("완료")}</span> : <span className="pill p-warn"><span className="d" />{T("업로드")} {md(c.sched.upload)}</span>}
        </div>
        <div className="sgtrack">
          {STAGES.map(([k, label]) => {
            const dt = c.sched[k]; let cls = "";
            if (c.status === "uploaded") cls = "done";
            else if (dt && dt < "2026-08-23") cls = "done";
            else if (!currentSet && dt) { cls = "now"; currentSet = true; }
            return <span key={k} className={`sgstage ${cls}`}><span className="sgk">{cls === "done" ? "✓ " : ""}{T(label)}</span><span className="sgd">{md(dt)}</span></span>;
          })}
        </div>
      </div>
    );
  })}</>);
}

/* ── ADMIN ─────────────────────────────── */
// 크리에이터 번호순 정렬 헬퍼 (어드민 전반 통일)
const codeRank = (code?: string | null) => { const m = code?.match(/\d+/); return m ? +m[0] : Infinity; };
const cmpCreatorByCode = (a: Creator, b: Creator) => codeRank(a.code) - codeRank(b.code) || a.name.localeCompare(b.name);
const cmpNameByCode = (a: string, b: string) => codeRank(creatorCode(a)) - codeRank(creatorCode(b)) || a.localeCompare(b);

export function AdminView({ pane, d, month, email, onNav, contractAlerts }: { pane: string; d: Bundle; month: string; email?: string; onNav?: (pane: string) => void; contractAlerts?: ContractAlert[] }) {
  registerCreatorCodes(d.creators);
  // ah!channel 등 미디어 엔티티는 크리에이터 로스터·인사이트·급여·비용·배정·계정에서 제외(연동 관리에는 노출)
  const dNM: Bundle = { ...d, creators: d.creators.filter((c) => c.category !== "media") };
  if (pane === "a-matrix") {
    const active = dNM.creators.filter((c) => creatorStateKey(c) === "active").length; // 계약중만 (종료·휴면·준비·보류 제외)
    const issues = d.creators.filter((c) => c.ig?.status === "expired" || c.ig?.status === "revoked").length;
    const asg = d.assignments.filter((a) => a.yearMonth === month);
    const totQ = asg.reduce((s, a) => s + a.quota, 0);
    const totDone = asg.reduce((s, a) => s + d.contents.filter((c) => c.brandId === a.brandId && c.creatorName === a.creatorId && c.status === "uploaded" && monthOf(c) === month).length, 0);
    const crs = [...new Set(asg.map((a) => a.creatorId))].sort(cmpNameByCode);
    const cellStyle = (r: number) => r >= 1 ? ["var(--success-weak)", "var(--success)"] : r > 0 ? ["var(--warning-weak)", "var(--warning)"] : ["var(--critical-weak)", "var(--critical)"];
    const sched = d.contents.filter((c) => (c.kind === "pr" || c.kind === "deal") && c.status !== "canceled" && contentMonth(c) === month).sort((a, b) => (a.sched.upload ?? "9999").localeCompare(b.sched.upload ?? "9999"));
    return (
      <>
        {contractAlerts && contractAlerts.length > 0 && <ContractAlertBox alerts={contractAlerts} onOpen={onNav ? () => onNav("a-contracts") : undefined} />}
        <div className="grid-kpi">
          <Kpi lab={T("전체 이행률")} val={totQ ? Math.round(totDone / totQ * 100) : 0} unit="%" />
          <Kpi lab={T("활성 크리에이터")} val={active} unit={T("명")} />
          <Kpi lab={T("진행 PR 안건")} val={d.deals.filter((x) => !x.droppedAt && x.step < 8).length} unit={T("건")} />
          <Kpi lab={T("연동 이슈")} val={issues} unit={T("계정")} />
        </div>
        <div className="sec-h"><h2>{T("이행률 매트릭스")}</h2><span className="hint">{T("완료 / 배정")}</span></div>
        <div className="tablewrap"><table><thead><tr><th>{T("브랜드 \\ 크리에이터")}</th>{crs.map((c) => <th key={c} style={{ textAlign: "center" }}>{creatorCode(c) && <div style={{ fontSize: 10, color: "var(--faint)", fontWeight: 600 }}>{creatorCode(c)}</div>}{c}</th>)}</tr></thead><tbody>
          {(d.brands.length ? d.brands.map((x) => x.name) : ALL_BRANDS)
            // 그 달 배정 0 + 콘텐츠 0 인 브랜드는 숨김
            .filter((b) => asg.some((a) => a.brandId === b && a.quota > 0) || d.contents.some((c) => c.kind === "pr" && c.status !== "canceled" && (c.brandId === b || c.brandName === b) && contentMonth(c) === month))
            .map((b) => (<tr key={b}><td><span className="chip"><span className="sw" style={{ background: d.brands.find((x) => x.name === b)?.color ?? BRAND_COLOR[b] ?? "var(--surface-3)" }} />{b}</span></td>
            {crs.map((cName) => {
              const a = asg.find((x) => x.brandId === b && x.creatorId === cName);
              if (!a) return <td key={cName} className="mx" style={{ color: "var(--faint)" }}>·</td>;
              const done = d.contents.filter((c) => c.brandId === b && c.creatorName === cName && c.status === "uploaded" && monthOf(c) === month).length;
              const [bg, fg] = cellStyle(a.quota ? done / a.quota : 0);
              return <td key={cName} className="mx"><span className="cell" style={{ background: bg, color: fg }}>{done}/{a.quota}</span></td>;
            })}
          </tr>))}
        </tbody></table></div>
        <div className="sec-h"><h2>{T("제작 일정")}</h2>{onNav && <button className="btn sm" onClick={() => onNav("a-schedule")}>{T("전체 보기")} →</button>}</div>
        <ScheduleRows items={sched.slice(0, 6)} />
        {sched.length > 6 && onNav && <button className="btn" style={{ width: "100%", marginTop: 10 }} onClick={() => onNav("a-schedule")}>{T("제작 일정 전체 보기")} ({sched.length}) →</button>}
      </>
    );
  }
  if (pane === "a-roster") return <RosterView d={dNM} month={month} />;
  if (pane === "a-brands") return <BrandAdmin d={d} month={month} />;
  if (pane === "a-secondary") return <SecondaryView mode="admin" d={d} />;
  if (pane === "a-schedule") return <ScheduleEditor d={d} includeDeals month={month} />;
  if (pane === "a-orient") return <OrientSheets d={d} mode="admin" month={month} />;
  if (pane === "a-assign") return <AssignEditor d={dNM} month={month} />;
  // PR 안건 · ah!channel PR 안건 · PR 인박스 = 메뉴 1개, 화면 위 탭으로 전환 (각 탭은 기존 화면 그대로)
  if (pane === "a-deals" || pane === "a-deals-ah" || pane === "a-pr-inbox") return (<>
    <div className="subtabs" style={{ marginTop: 0 }}>
      {([["a-deals", "CC PR 안건"], ["a-deals-ah", "ah!channel PR 안건"], ["a-pr-inbox", "PR 인박스"]] as const).map(([k, l]) => (
        <button key={k} className={pane === k ? "active" : ""} onClick={() => onNav?.(k)}>{T(l)}</button>
      ))}
    </div>
    {pane === "a-deals" ? <DealList deals={d.deals.filter((x) => x.type !== "ahchannel")} contents={d.contents} creators={d.creators} channel="cc" />
      : pane === "a-deals-ah" ? <DealList deals={d.deals.filter((x) => x.type === "ahchannel")} contents={d.contents} creators={d.creators} channel="ahchannel" />
      : <PrInboxView />}
  </>);
  if (pane === "a-clients") return <ClientsTable d={d} />;
  if (pane === "a-revenue") return <RevenueTable d={d} month={month} />;
  if (pane === "a-billing") return <BrandBillingView brands={d.brands} creators={dNM.creators} contracts={d.contracts} month={month} />;
  if (pane === "a-payroll") return <PayrollView d={dNM} month={month} />;
  if (pane === "a-cost") return <CostTable creators={dNM.creators} />;
  if (pane === "a-insights") return <Insights creators={dNM.creators} contents={d.contents} onNav={onNav} />;
  if (pane === "a-feedback") return <FeedbackView d={d} month={month} />;
  if (pane === "a-score") return <ScorecardView d={d} />;
  if (pane === "a-accounts") return <AccountsTable creators={dNM.creators} brands={d.brands} email={email} />;
  if (pane === "a-archive") return <ContentArchive contents={d.contents} hiddenCreators={new Map(d.creators.flatMap((c) => { const r = hideReason(c); return r ? [[c.name, r] as [string, string]] : []; }))} strategicBrands={d.brands.map((b) => b.name)} tagBrands={d.brands.length ? d.brands.map((b) => b.name) : ALL_BRANDS} onTag={(c, bn) => tagContentBrand(c.id, bn, d.brands)} />;
  if (pane === "a-conn") return <ConnTable creators={d.creators} />;
  if (pane === "a-risk") return <RiskList d={d} />;
  return <Placeholder name={pane} />;
}

// ── PR Inbox (ah!channel DM 제안) ──────────────────────────────────────────
const PR_CAT_LABEL: Record<string, string> = { ad_pr: "광고·PR", seeding: "제품시딩", event: "이벤트", casting: "출연의뢰", application: "지원", fan: "팬", spam: "스팸" };
const PR_STATUS: { k: string; l: string }[] = [
  { k: "new", l: "신규" }, { k: "reviewing", l: "검토중" }, { k: "negotiating", l: "협상" },
  { k: "won", l: "수주" }, { k: "rejected", l: "거절" }, { k: "archived", l: "보관" },
];
const PR_GRADE_CLS: Record<string, string> = { A: "p-ok", B: "p-acc", C: "p-warn", X: "p-plan" };

interface PrProposal {
  id: string; pr_id: string; message_id: string | null; extracted_at: string;
  category: string; proposal_type: string | null; brand_name: string | null; org_type: string | null;
  contact_email: string | null; brand_country: string | null; industry: string | null; deliverables: string | null;
  product_offer: boolean | null; budget_mentioned: boolean | null; budget_amount: number | null; schedule: string | null;
  ko_summary: string | null; missing: string[]; score: number | null; grade: string | null; status: string; assignee: string | null; replied_at: string | null;
}

function PrInboxView() {
  const [rows, setRows] = useState<PrProposal[] | null>(null);
  const [q, setQ] = useState("");
  const [fStatus, setFStatus] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const [orig, setOrig] = useState<Record<string, string>>({});

  async function authHeader() { const { data } = await getSupabase().auth.getSession(); return { Authorization: "Bearer " + (data.session?.access_token ?? ""), "Content-Type": "application/json" }; }
  const load = useCallback(async () => {
    try { const r = await fetch("/api/pr-inbox/admin", { headers: await authHeader() }); setRows(r.ok ? (await r.json()).proposals : []); }
    catch { setRows([]); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function setStatus(id: string, status: string) {
    setRows((rs) => rs ? rs.map((x) => x.id === id ? { ...x, status } : x) : rs);
    try { await fetch("/api/pr-inbox/admin", { method: "PATCH", headers: await authHeader(), body: JSON.stringify({ id, status }) }); } catch { /* noop */ }
  }
  async function toggleDetail(p: PrProposal) {
    const next = open === p.id ? null : p.id;
    setOpen(next);
    if (next && p.message_id && !orig[p.message_id]) {
      const mid = p.message_id;
      try { const r = await fetch(`/api/pr-inbox/admin?msg=${mid}`, { headers: await authHeader() }); if (r.ok) { const j = await r.json(); setOrig((o) => ({ ...o, [mid]: j.message?.text_original || T("원문 없음") })); } } catch { /* noop */ }
    }
  }

  if (rows === null) return <div className="placeholder">{T("불러오는 중…")}</div>;
  const cnt = (k: string) => rows.filter((r) => r.status === k).length;
  const list = rows.filter((r) => {
    if (fStatus !== "all" && r.status !== fStatus) return false;
    if (q) { const s = `${r.brand_name || ""}${r.ko_summary || ""}${r.pr_id}${r.industry || ""}`.toLowerCase(); if (!s.includes(q.toLowerCase())) return false; }
    return true;
  });

  return (
    <>
      <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("PR 인박스")} <small style={{ color: "var(--faint)", fontWeight: 400 }}>({rows.length})</small></h2></div>
      <div style={{ padding: "10px 12px", marginBottom: 12, borderRadius: 10, background: "var(--accent-weak)", borderLeft: "3px solid var(--accent)", fontSize: 12.5 }}>
        📥 {T("ah!channel로 들어온 협업 제안을 AI가 분류·추출한 목록입니다. 상태를 바꿔 진행 상황을 관리하세요. (실시간 DM 수신은 Meta 승인 후 연결)")}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        <button className={`chip ${fStatus === "all" ? "p-acc" : ""}`} style={{ cursor: "pointer", border: 0 }} onClick={() => setFStatus("all")}>{T("전체")} {rows.length}</button>
        {PR_STATUS.map((s) => (<button key={s.k} className={`chip ${fStatus === s.k ? "p-acc" : ""}`} style={{ cursor: "pointer", border: 0 }} onClick={() => setFStatus(fStatus === s.k ? "all" : s.k)}>{T(s.l)} {cnt(s.k)}</button>))}
      </div>
      <div className="filterbar">
        <input placeholder={T("브랜드·요약·PR번호 검색")} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="count">{list.length}{T("건")}</span>
      </div>
      {!list.length ? <div className="placeholder">{T("조건에 맞는 제안이 없어요.")}</div> :
      <div className="tablewrap"><table><thead><tr>
        <th>{T("번호")}</th><th>{T("브랜드")}</th><th>{T("분류")}</th><th>{T("유형")}</th><th>{T("예산")}</th><th>{T("등급")}</th><th>{T("상태")}</th><th></th>
      </tr></thead><tbody>
        {list.map((p) => (
          <Fragment key={p.id}>
            <tr>
              <td className="num" style={{ color: "var(--faint)", whiteSpace: "nowrap", fontWeight: 600 }}>{p.pr_id}</td>
              <td><b>{p.brand_name || "—"}</b>{p.org_type === "agency" && <small style={{ color: "var(--faint)" }}> ({T("대행사")})</small>}</td>
              <td style={{ color: "var(--muted)" }}>{PR_CAT_LABEL[p.category] || p.category}</td>
              <td>{p.proposal_type || "—"}</td>
              <td className="num">{p.budget_amount != null ? "¥" + Number(p.budget_amount).toLocaleString() : (p.budget_mentioned ? "?" : "—")}</td>
              <td>{p.grade ? <span className={`pill ${PR_GRADE_CLS[p.grade] || "p-plan"}`}><span className="d" />{p.grade}</span> : <small style={{ color: "var(--faint)" }}>—</small>}</td>
              <td><select value={p.status} onChange={(e) => setStatus(p.id, e.target.value)} style={{ fontSize: 12 }}>{PR_STATUS.map((s) => <option key={s.k} value={s.k}>{T(s.l)}</option>)}</select></td>
              <td><button className="btn" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => toggleDetail(p)}>{open === p.id ? T("접기") : T("상세")}</button></td>
            </tr>
            {open === p.id && <tr><td colSpan={8} style={{ background: "var(--surface-2)", padding: 0 }}>
              <div style={{ padding: "10px 14px", display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
                {p.ko_summary && <div style={{ whiteSpace: "pre-wrap" }}>{p.ko_summary}</div>}
                <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", color: "var(--muted)", fontSize: 12 }}>
                  {p.industry && <span>{T("업종")}: {p.industry}</span>}
                  {p.deliverables && <span>{T("산출물")}: {p.deliverables}</span>}
                  {p.schedule && <span>{T("일정")}: {p.schedule}</span>}
                  {p.contact_email && <span>{T("연락처")}: {p.contact_email}</span>}
                  {p.brand_country && <span>{T("국적")}: {p.brand_country}</span>}
                  {p.product_offer && <span>· {T("제품제공")}</span>}
                </div>
                {!!(p.missing && p.missing.length) && <div style={{ fontSize: 12 }}><b style={{ color: "var(--warning)" }}>⚠ {T("확인 필요")}</b> : {p.missing.join(" · ")}</div>}
                {p.message_id && <div>
                  <div style={{ fontSize: 11, color: "var(--faint)", marginBottom: 3 }}>{T("원문")}</div>
                  <div style={{ whiteSpace: "pre-wrap", padding: 8, background: "var(--surface-3)", borderRadius: 8, fontSize: 12.5, color: "var(--muted)" }}>{orig[p.message_id] ?? T("불러오는 중…")}</div>
                </div>}
              </div>
            </td></tr>}
          </Fragment>
        ))}
      </tbody></table></div>}
    </>
  );
}

function RosterTable({ creators, full, contents }: { creators: Creator[]; full?: boolean; contents?: Content[] }) {
  const [, setTick] = useState(0);
  const [edit, setEdit] = useState<Creator | null | undefined>(undefined); // undefined=닫힘, null=추가
  const [detail, setDetail] = useState<Creator | null>(null);
  const [bulk, setBulk] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [sortBy, setSortBy] = useState<"code" | "followers" | "name" | "status">("code");
  const [showDormant, setShowDormant] = useState(false);
  const [showEnded, setShowEnded] = useState(false);
  const codeNum = (c: Creator) => { const m = c.code?.match(/\d+/); return m ? +m[0] : Infinity; };
  // 기본은 휴면·계약종료 숨김. 「휴면 포함」「종료 포함」으로 각각 보이기 (계약종료가 휴면보다 우선)
  const visible = creators.filter((c) => {
    const k = creatorStateKey(c);
    return k === "ended" ? showEnded : k === "dormant" ? showDormant : true;
  });
  const STATE_ORDER: Record<string, number> = { active: 0, preparing: 1, on_hold: 2, dormant: 3, ended: 4 };
  const list = [...visible].sort((a, b) => {
    if (sortBy === "followers") return (b.followers ?? 0) - (a.followers ?? 0);
    if (sortBy === "name") return a.name.localeCompare(b.name);
    if (sortBy === "status") return STATE_ORDER[creatorStateKey(a)] - STATE_ORDER[creatorStateKey(b)] || codeNum(a) - codeNum(b);
    return codeNum(a) - codeNum(b) || (a.pic ?? 0) - (b.pic ?? 0); // code
  });
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allChecked = list.length > 0 && list.every((c) => sel.has(c.id));
  const toggleAll = () => setSel(allChecked ? new Set() : new Set(list.map((c) => c.id)));
  async function bulkDelete() {
    const targets = list.filter((c) => sel.has(c.id));
    if (!targets.length) return;
    if (!confirm(`${T("선택한")} ${targets.length}${T("명의 크리에이터를 삭제할까요? 되돌릴 수 없습니다.")}`)) return;
    try {
      for (const c of targets) { await deleteCreator(c.id); const i = creators.indexOf(c); if (i >= 0) creators.splice(i, 1); }
      setSel(new Set()); setTick((t) => t + 1);
    } catch (e) { alert(T("삭제 실패: ") + (e as Error).message); setTick((t) => t + 1); }
  }
  const nState = (k: string) => creators.filter((c) => creatorStateKey(c) === k).length;
  const nActive = nState("active"), nPreparing = nState("preparing"), nHold = nState("on_hold"), nDormant = nState("dormant"), nEnded = nState("ended");
  async function toggleDormant(c: Creator) {
    const next = !c.dormant;
    if (next && !confirm(`${c.name} ${T("님을 휴면 처리할까요? 목록에서 숨겨지지만 제작 일정 등 이력·연동 데이터는 그대로 보존됩니다.")}`)) return;
    try { await setCreatorDormant(c.id, next); c.dormant = next; c.dormantAt = next ? new Date().toISOString() : null; setTick((t) => t + 1); }
    catch (e) { alert(T("처리 실패: ") + (e as Error).message); }
  }
  return (<>
    {full && <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("크리에이터 관리")}</h2>
      <span style={{ display: "flex", gap: 8 }}>
        {sel.size > 0 && <button className="btn" style={{ color: "var(--critical)", borderColor: "var(--critical)" }} onClick={bulkDelete}>{T("선택 삭제")} ({sel.size})</button>}
        <button className="btn" onClick={() => setBulk(true)}>{T("일괄 등록")}</button>
        <button className="btn acc" onClick={() => setEdit(null)}>+ {T("크리에이터 추가")}</button>
      </span></div>}
    {full && <div className="grid-kpi" style={{ marginBottom: 16 }}>
      <Kpi lab={T("전체")} val={String(creators.length)} />
      <Kpi lab={T("계약중")} val={String(nActive)} />
      <Kpi lab={T("휴면")} val={String(nDormant)} />
      <Kpi lab={T("계약종료")} val={String(nEnded)} />
      {nPreparing + nHold > 0 && <Kpi lab={T("계약준비 · 보류")} val={String(nPreparing + nHold)} />}
    </div>}
    {full && <div className="filterbar">
      <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
        <option value="code">{T("번호순")}</option>
        <option value="followers">{T("팔로워순")}</option>
        <option value="name">{T("이름순")}</option>
        <option value="status">{T("상태순")}</option>
      </select>
      <button className={`chip ${showDormant ? "p-acc" : ""}`} style={{ cursor: "pointer", border: 0 }} aria-pressed={showDormant} onClick={() => setShowDormant((v) => !v)}>{showDormant ? "☑" : "☐"} {T("휴면 포함")}{nDormant ? ` (${nDormant})` : ""}</button>
      <button className={`chip ${showEnded ? "p-acc" : ""}`} style={{ cursor: "pointer", border: 0 }} aria-pressed={showEnded} onClick={() => setShowEnded((v) => !v)}>{showEnded ? "☑" : "☐"} {T("종료 포함")}{nEnded ? ` (${nEnded})` : ""}</button>
      <span className="count">{list.length}{T("명")}</span>
    </div>}
    <div className="tablewrap"><table><thead><tr>
      {full && <th style={{ width: 34 }}><input type="checkbox" checked={allChecked} onChange={toggleAll} aria-label={T("전체 선택")} /></th>}
      <th>{T("번호")}</th><th>{T("크리에이터")}</th><th>SNS</th><th>{T("팔로워")}</th><th>{T("상태")}</th><th>{T("카테고리")}</th>{full && <><th>{T("월 계약수량")}</th><th>{T("계약서")}</th><th></th></>}
    </tr></thead><tbody>
      {list.map((c) => (
        <tr key={c.id} style={{ ...(full && sel.has(c.id) ? { background: "var(--accent-weak)" } : {}), ...(c.dormant || isContractEnded(c) ? { opacity: 0.55 } : {}) }}>
          {full && <td><input type="checkbox" checked={sel.has(c.id)} onChange={() => toggle(c.id)} aria-label={`${c.name} ${T("선택")}`} /></td>}
          <td className="num" style={{ color: "var(--faint)", fontWeight: 600 }}>{c.code ?? "—"}</td>
          <td><span style={{ display: "flex", alignItems: "center", gap: 9 }}><Avatar creator={c} size={28} radius={8} />
            {full ? <b style={{ cursor: "pointer", color: "var(--accent-ink)", textDecoration: "underline", textUnderlineOffset: 2 }} onClick={() => setDetail(c)}>{c.name}</b> : <b>{c.name}</b>}</span></td>
          <td><SnsBadges c={c} /></td>
          <td className="num">{fmt(c.followers)}</td>
          <td><CreatorStateBadge c={c} /></td>
          <td>{c.category ?? "—"}</td>
          {full && <><td className="num">{c.monthlyQuota ?? "—"}</td>
            <td style={{ cursor: "pointer" }} onClick={() => setDetail(c)}><ContractStatePill x={{}} end={c.contractEnd} /></td>
            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
              <button className="btn" style={{ padding: "6px 11px", fontSize: 12, marginRight: 2 }} onClick={() => setDetail(c)}>{T("상세")}</button>
              <RowMenu items={[
                { label: T("수정"), onClick: () => setEdit(c) },
                // 계약종료 CC는 휴면 전환이 의미 없으므로 숨김
                ...(isContractEnded(c) ? [] : [{ label: c.dormant ? T("휴면 해제") : T("휴면 처리"), onClick: () => toggleDormant(c) }]),
              ]} /></td></>}
        </tr>
      ))}
    </tbody></table></div>
    {edit !== undefined && <CreatorEditModal creator={edit} all={creators} onClose={() => setEdit(undefined)} onSaved={() => setTick((t) => t + 1)} />}
    {detail && <CreatorDetailModal creator={detail} contents={contents ?? []} onClose={() => setDetail(null)} onEdit={() => { setEdit(detail); setDetail(null); }} onSaved={() => setTick((t) => t + 1)} />}
    {bulk && <BulkCreatorModal all={creators} onClose={() => setBulk(false)} onSaved={() => setTick((t) => t + 1)} />}
  </>);
}

function BulkCreatorModal({ all, onClose, onSaved }: { all: Creator[]; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState(0);
  const rows = text.split("\n").map((l) => l.trim()).filter(Boolean)
    .map((l) => (l.includes("\t") ? l.split("\t") : l.split(",")).map((s) => s.trim()));
  const valid = rows.filter((r) => r[0]);
  async function run() {
    if (!valid.length) { setErr(T("등록할 행이 없습니다")); return; }
    setBusy(true); setErr(""); setOk(0);
    let n = Math.max(0, ...all.map((c) => { const m = c.code?.match(/\d+/); return m ? +m[0] : 0; }));
    let pic = Math.max(0, ...all.map((c) => c.pic ?? 0));
    try {
      for (const r of valid) {
        n++; pic++;
        const followers = +(r[2] ?? "").replace(/[^0-9]/g, "") || 0;
        const c: Creator = {
          id: "", code: "CC" + String(n).padStart(3, "0"), pic, name: r[0], aliases: [], handle: r[1] || "",
          followers, status: "active", category: r[3] || undefined,
          sns: {}, rates: { reels: 0, secondary: 0, offline: 0, etc: 0 }, monthlyQuota: null,
        };
        const saved = await saveCreator({ ...c, id: c.name || "new-" + pic }, true);
        all.push(saved); setOk((v) => v + 1);
      }
      onSaved(); onClose();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  return (
    <Modal title={T("크리에이터 일괄 등록")} onClose={onClose} width={560}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button>
        <button className="btn acc" disabled={busy || !valid.length} onClick={run}>{busy ? `${T("등록 중…")} (${ok}/${valid.length})` : `${valid.length}${T("명 등록")}`}</button></>}>
      <div style={{ fontSize: 12.5, color: "var(--faint)", marginBottom: 8 }}>
        {T("스프레드시트에서 복사해 붙여넣으세요 (한 줄에 한 명, 탭 또는 콤마 구분). 고유번호(CC)는 자동 부여됩니다.")}<br />
        {T("순서:")} <b>{T("이름 · 인스타핸들 · 팔로워 · 카테고리")}</b> {T("— 이름 외에는 비워도 됩니다. (보수는 「계약 관리」에서 입력)")}
      </div>
      <textarea style={{ ...inp, minHeight: 180, fontFamily: "var(--mono)", fontSize: 12.5 }}
        placeholder={T("merumi\t@merumichandayo\t50000\t뷰티\t250000\nrico\t@rico\t32000\t라이프\t200000")}
        value={text} onChange={(e) => setText(e.target.value)} />
      <div className="note" style={{ marginTop: 8 }}>{T("인식된 행:")} <b className="num">{valid.length}</b>{T("명")}</div>
      {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 10 }}>{err}</div>}
    </Modal>
  );
}

function DRow({ k, v }: { k: string; v?: React.ReactNode }) {
  return <div style={{ display: "flex", gap: 10, padding: "6px 0", borderBottom: "1px solid var(--border)", fontSize: 13 }}>
    <span style={{ color: "var(--faint)", minWidth: 128, flexShrink: 0 }}>{k}</span>
    <span style={{ flex: 1, wordBreak: "break-word" }}>{v ?? "—"}</span></div>;
}
function CreatorDetailModal({ creator: c, contents, onClose, onEdit, onSaved }: { creator: Creator; contents: Content[]; onClose: () => void; onEdit: () => void; onSaved?: () => void }) {
  const [tab, setTab] = useState<"info" | "insight">("info");
  const [ai, setAi] = useState<{ t: string; s: string }[] | null>(null);
  const mine = contents.filter((x) => x.creatorName === c.name);
  const uploaded = mine.filter((x) => x.status === "uploaded");
  const totalViews = uploaded.reduce((s, x) => s + (x.views || 0), 0);
  const points = useFollowerSeries(c.id);
  const series = points.map((p) => p.followers);
  const hasTrend = series.length > 1;
  const pct = hasTrend ? ((series[series.length - 1] - series[0]) / series[0]) * 100 : 0;
  const ups = uploaded.filter((x) => x.views > 0);
  const avgEng = ups.length ? ups.reduce((s, x) => s + parseFloat(engRate(x)), 0) / ups.length : 0;
  function runAI() {
    const cards: { t: string; s: string }[] = [];
    if (hasTrend) cards.push({ t: pct >= 15 ? T("성장 중") : T("성장 정체"), s: `+${pct.toFixed(0)}${T("% 성장.")}` });
    if (ups.length) {
      const best = [...ups].sort((a, b) => parseFloat(engRate(b)) - parseFloat(engRate(a)))[0];
      cards.push({ t: T("베스트 콘텐츠"), s: `'${best.product}'${T("가 참여율")} ${engRate(best)}${T("로 최고. 유사 포맷 반복 추천.")}` });
      cards.push({ t: T("활동 요약"), s: `${T("업로드")} ${ups.length}${T("건 · 평균 참여율")} ${avgEng.toFixed(1)}% · ${T("총 조회수")} ${fmt(totalViews)}` });
    } else cards.push({ t: T("데이터 없음"), s: T("Instagram 연동·동기화 후 분석이 가능합니다.") });
    setAi(cards);
  }
  return (
    <Modal title={T("크리에이터 상세")} onClose={onClose} width={620}
      footer={<><button className="btn" onClick={onClose}>{T("닫기")}</button><button className="btn acc" onClick={onEdit}>{T("수정")}</button></>}>
      <CreatorContractCard creator={c} onSaved={onSaved} />
      <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 16 }}>
        <Avatar creator={c} name={c.name} size={56} radius={15} />
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 17 }}>{c.code ? <span style={{ color: "var(--faint)", fontWeight: 600, marginRight: 6 }}>{c.code}</span> : null}{c.name} <CreatorStateBadge c={c} /></div>
          <div style={{ color: "var(--faint)", fontSize: 12.5, marginTop: 3 }}>{c.handle} · {T("팔로워")} {fmt(c.followers)} · {c.category ?? "—"}</div>
          <div style={{ marginTop: 6 }}><SnsBadges c={c} /></div>
        </div>
      </div>
      {c.intro && <div className="note" style={{ marginBottom: 14 }}>{c.intro}</div>}
      <div className="segmented" style={{ display: "flex", gap: 6, marginBottom: 16 }}>
        <button className={`btn sm ${tab === "info" ? "acc" : ""}`} onClick={() => setTab("info")}>{T("정보")}</button>
        <button className={`btn sm ${tab === "insight" ? "acc" : ""}`} onClick={() => setTab("insight")}>{T("인사이트")}</button>
      </div>
      {tab === "info" ? <>
        <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", margin: "0 0 4px" }}>{T("기본 정보")}</div>
        <DRow k={T("한자 이름")} v={c.nameKanji} />
        <DRow k={T("영문 이름")} v={c.nameEn} />
        <DRow k={T("영문 주소")} v={c.addressEn} />
        <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", margin: "14px 0 4px" }}>{T("계약·정산 정보")}</div>
        <DRow k={T("구분")} v={c.entityType === "corporation" ? T("법인") : T("개인")} />
        <DRow k={T("이메일")} v={c.email} />
        <DRow k={T("전화번호")} v={c.phone} />
        <DRow k={T("주소")} v={c.address} />
        <DRow k={T("은행계좌")} v={c.bankAccount} />
        <DRow k={T("인보이스 등록번호")} v={c.invoiceRegNo} />
        <DRow k={T("원천징수")} v={c.withholding == null ? "—" : c.withholding ? T("대상 (10.21%)") : T("대상외")} />
        {/* 계약 기간·월 게시 건수·지급일은 위 「계약 카드」에 표시 */}
        <DRow k={T("월 보수")} v={c.fixedCost != null ? yen(c.fixedCost) : undefined} />
        <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", margin: "14px 0 4px" }}>{T("PR 단가")}</div>
        <DRow k={T("릴스 1건당")} v={yen(c.rates.reels)} />
        <DRow k={T("2차 활용")} v={yen(c.rates.secondary)} />
        <DRow k={T("오프라인 PR")} v={yen(c.rates.offline)} />
      </> : <>
        <div className="grid-kpi" style={{ marginBottom: 14 }}>
          <Kpi lab={T("팔로워")} val={fmt(c.followers)} delta={hasTrend ? `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%` : undefined} dir={hasTrend ? (pct >= 0 ? "up" : "down") : undefined} spark={recentRun(points)} />
          <Kpi lab={T("총 조회수")} val={ups.length ? fmt(totalViews) : "—"} />
          <Kpi lab={T("평균 참여율")} val={ups.length ? avgEng.toFixed(1) : "—"} unit={ups.length ? "%" : ""} />
          <Kpi lab={T("업로드")} val={uploaded.length} unit={T("건")} />
        </div>
        {hasTrend && <div style={{ marginBottom: 14 }}><FollowerTrend points={points} hint={c.handle} /></div>}
        <div className="card pad" style={{ marginBottom: 14 }}>
          <div className="sec-h" style={{ margin: "0 0 12px" }}><h2>✨ {T("AI 성장 코치")}</h2><button className="btn acc" onClick={runAI}>{T("분석 실행")}</button></div>
          {!ai ? <div className="note">{T("'분석 실행'을 누르면 성장률·아카이브 콘텐츠를 분석해 피드백과 추천을 제공합니다.")}</div>
            : ai.map((f, i) => <div key={i} className="ai-card"><span className="ic">★</span><div><div className="t">{f.t}</div><div className="s">{f.s}</div></div></div>)}
        </div>
        <div className="sec-h" style={{ margin: "0 0 10px" }}><h2>{T("콘텐츠 아카이브")}</h2><span className="hint">{c.handle}</span></div>
        <ContentArchive contents={mine} showCreator={false} />
      </>}
    </Modal>
  );
}

/* 브랜드 로고 아이콘 (색상 + 이니셜) — REQ-001 */
function BrandBadge({ b, size = 26 }: { b: Brand; size?: number }) {
  const color = b.color ?? BRAND_COLOR[b.name] ?? "#3B7DD8";
  const radius = Math.round(size * 0.28);
  if (b.logoUrl) return <span style={{ width: size, height: size, borderRadius: radius, background: `center/cover no-repeat url(${b.logoUrl})`, flexShrink: 0, border: "1px solid var(--border)", display: "inline-block" }} />;
  return <span style={{ width: size, height: size, borderRadius: radius, background: color, color: "#fff", display: "inline-grid", placeItems: "center", fontWeight: 800, fontSize: Math.round(size * 0.42), flexShrink: 0, letterSpacing: "-.02em" }}>{b.name.slice(0, 2).toUpperCase()}</span>;
}

/* ── 브랜드 관리 ───── */
const BRAND_TYPE_LABEL: Record<BrandType, string> = { paid: "유상", kogs: "KOGS", spot: "단건" };
const BRAND_TYPE_COLOR: Record<BrandType, string> = { paid: "var(--accent-ink)", kogs: "#8a5cf6", spot: "#d97706" };
function BrandTypeTag({ b }: { b: Brand }) {
  const ty = b.brandType ?? "paid";
  return <span style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 6px", borderRadius: 6, border: `1px solid ${BRAND_TYPE_COLOR[ty]}`, color: BRAND_TYPE_COLOR[ty], marginLeft: 6 }}>
    {T(BRAND_TYPE_LABEL[ty])}{b.workflow === "strict" ? ` · ${T("정예부대")}` : ""}</span>;
}

function BrandAdmin({ d, month }: { d: Bundle; month: string }) {
  const [, setTick] = useState(0);
  const [edit, setEdit] = useState<Brand | null | undefined>(undefined);
  const [products, setProducts] = useState<Brand | null>(null);
  const [monthly, setMonthly] = useState<Brand | null>(null);
  const [orient, setOrient] = useState<Brand | null>(null);
  const [detail, setDetail] = useState<Brand | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [sortBy, setSortBy] = useState<"code" | "name" | "period" | "amount">("code");
  const codeNum = (b: Brand) => { const m = b.code?.match(/\d+/); return m ? +m[0] : Infinity; };
  const list = [...d.brands].sort((a, b) => {
    if (sortBy === "name") return a.name.localeCompare(b.name);
    if (sortBy === "period") return (a.contractStart ?? "9999").localeCompare(b.contractStart ?? "9999");
    if (sortBy === "amount") return (b.monthlyAmount ?? 0) - (a.monthlyAmount ?? 0);
    return codeNum(a) - codeNum(b) || a.name.localeCompare(b.name); // code
  });
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allChecked = list.length > 0 && list.every((b) => sel.has(b.id));
  async function bulkDelete() {
    const targets = list.filter((b) => sel.has(b.id));
    if (!targets.length || !confirm(`${T("선택한")} ${targets.length}${T("개 브랜드를 삭제할까요? 되돌릴 수 없습니다.")}`)) return;
    try { for (const b of targets) { await deleteBrand(b.id); const i = d.brands.indexOf(b); if (i >= 0) d.brands.splice(i, 1); } setSel(new Set()); setTick((t) => t + 1); }
    catch (e) { alert(T("삭제 실패: ") + (e as Error).message); setTick((t) => t + 1); }
  }
  const period = (b: Brand) => b.contractStart || b.contractEnd ? `${b.contractStart ?? "—"} ~ ${b.contractEnd ?? "—"}` : "—";
  return (<>
    <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("브랜드 관리")}</h2>
      <span style={{ display: "flex", gap: 8 }}>
        {sel.size > 0 && <button className="btn" style={{ color: "var(--critical)", borderColor: "var(--critical)" }} onClick={bulkDelete}>{T("선택 삭제")} ({sel.size})</button>}
        <button className="btn acc" onClick={() => setEdit(null)}>+ {T("브랜드 추가")}</button>
      </span></div>
    <div className="filterbar">
      <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
        <option value="code">{T("번호순")}</option>
        <option value="name">{T("알파벳순")}</option>
        <option value="period">{T("계약기간순")}</option>
        <option value="amount">{T("월 계약금액순")}</option>
      </select>
      <span className="count">{list.length}{T("개")}</span>
    </div>
    {!list.length ? <div className="placeholder">{T("등록된 브랜드가 없어요. ‘+ 브랜드 추가’로 시작하세요.")}</div> :
      <div className="tablewrap"><table><thead><tr>
        <th style={{ width: 34 }}><input type="checkbox" checked={allChecked} onChange={() => setSel(allChecked ? new Set() : new Set(list.map((b) => b.id)))} aria-label={T("전체 선택")} /></th>
        <th>{T("번호")}</th><th>{T("브랜드")}</th><th>{T("월 수량")}</th><th>{T("월 계약금액")}</th><th>{T("계약기간")}</th><th>{T("계약서")}</th><th>{T("도메인")}</th><th></th>
      </tr></thead><tbody>
        {list.map((b) => {
          const mc = d.contracts.find((c) => c.brandId === b.name && c.yearMonth === month);
          const inP = (!b.contractStart || b.contractStart <= month) && (!b.contractEnd || b.contractEnd >= month);
          const mQuota = mc?.quota ?? (inP ? b.monthlyQuota : null);
          const mAmount = mc?.monthlyAmount ?? (inP ? b.monthlyAmount : null);
          return (
          <tr key={b.id} style={sel.has(b.id) ? { background: "var(--accent-weak)" } : undefined}>
            <td><input type="checkbox" checked={sel.has(b.id)} onChange={() => toggle(b.id)} aria-label={`${b.name} ${T("선택")}`} /></td>
            <td className="num" style={{ color: "var(--faint)", fontWeight: 600 }}>{b.code ?? "—"}</td>
            <td><span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><BrandBadge b={b} /><b style={{ cursor: "pointer", color: "var(--accent-ink)", textDecoration: "underline", textUnderlineOffset: 2 }} onClick={() => setDetail(b)}>{b.name}</b><BrandTypeTag b={b} /></span>{b.billingParty && <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 2 }}>{T("청구처")}: {b.billingParty}</div>}</td>
            <td className="num">{mQuota != null ? `${mQuota}${T("건")}` : "—"}{mc && <span style={{ color: "var(--accent-ink)", fontSize: 10, marginLeft: 4 }}>●</span>}</td>
            <td className="num">{b.brandType === "kogs" ? <span style={{ color: "var(--faint)" }}>{T("KOGS 무상")}</span> : mAmount != null ? yen(mAmount) : "—"}</td>
            <td className="num" style={{ color: "var(--muted)" }}>{period(b)}</td>
            <td style={{ cursor: "pointer" }} onClick={() => setDetail(b)}><ContractStatePill x={b} end={b.contractEnd} /></td>
            <td className="wt-long" style={{ color: "var(--muted)", maxWidth: 200 }}><div className="clamp2" title={b.domainAllowlist?.join(", ")}>{b.domainAllowlist?.length ? b.domainAllowlist.join(", ") : "—"}</div></td>
            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
              <button className="btn" style={{ padding: "5px 10px", fontSize: 12, marginRight: 2 }} onClick={() => setMonthly(b)}>{T("월별")}</button>
              <RowMenu items={[
                { label: `📄 ${T("상세 · 계약 카드")}`, onClick: () => setDetail(b) },
                { label: T("상품"), onClick: () => setProducts(b) },
                { label: `📋 ${T("오리엔시트")}`, onClick: () => setOrient(b) },
                { label: T("수정"), onClick: () => setEdit(b) },
              ]} /></td>
          </tr>
        ); })}
      </tbody></table></div>}
    <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 10 }}>{T("브랜드를 추가하면 배정 관리·PR 안건·계정 초대의 브랜드 선택에도 자동 반영됩니다. ‘상품’에서 월별 PR 상품 리스트를 관리하세요.")}</div>
    {edit !== undefined && <BrandEditModal brand={edit} all={d.brands} onClose={() => setEdit(undefined)} onSaved={() => setTick((t) => t + 1)} />}
    {products && <BrandProductsModal brand={products} brands={d.brands} onClose={() => setProducts(null)} />}
    {monthly && <BrandMonthlyModal brand={monthly} d={d} onClose={() => setMonthly(null)} onSaved={() => setTick((t) => t + 1)} />}
    {orient && <Modal title={`${orient.name} · ${T("오리엔시트")}`} width={640} onClose={() => setOrient(null)}><OrientSheets d={d} mode="brand" scope={orient.name} month={month} /></Modal>}
    {detail && <Modal title={T("브랜드 상세")} width={620} onClose={() => setDetail(null)}
      footer={<><button className="btn" onClick={() => setDetail(null)}>{T("닫기")}</button><button className="btn acc" onClick={() => { setEdit(detail); setDetail(null); }}>{T("수정")}</button></>}>
      <BrandContractCard brand={detail} onSaved={() => setTick((t) => t + 1)} onMonthly={() => { setMonthly(detail); setDetail(null); }} />
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
        <BrandBadge b={detail} size={40} /><div><div style={{ fontWeight: 700, fontSize: 16 }}>{detail.code ? <span style={{ color: "var(--faint)", fontWeight: 600, marginRight: 6 }}>{detail.code}</span> : null}{detail.name}<BrandTypeTag b={detail} /></div>
          {detail.aliases?.length ? <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 2 }}>{detail.aliases.join(", ")}</div> : null}</div>
      </div>
      <DRow k={T("청구 회사명")} v={detail.billCompany} />
      <DRow k={T("도메인")} v={detail.domainAllowlist?.length ? detail.domainAllowlist.join(", ") : undefined} />
    </Modal>}
  </>);
}

// 「인보이스」 버튼·화면은 실제 운영(번호 체계·은행)과 맞지 않아 3단계에서 숨김 → 청구 기록은 「브랜드 청구 현황」에서 관리

function BrandMonthlyModal({ brand, d, onClose, onSaved }: { brand: Brand; d: Bundle; onClose: () => void; onSaved: () => void }) {
  const [, setT2] = useState(0);
  const [note, setNote] = useState("");
  const cOf = (m: string) => d.contracts.find((c) => c.brandId === brand.name && c.yearMonth === m);
  // 빈칸 = 브랜드 기본값 사용(월별 기록 삭제), 0 = 그 달 없음(0건으로 저장)
  const num = (v: string): number | null => v.trim() === "" ? null : Math.max(0, +v || 0);
  async function set(m: string, quota: number | null, amount: number | null) {
    const existing = cOf(m);
    const same = existing ? existing.quota === (quota ?? 0) && (existing.monthlyAmount ?? 0) === (amount ?? 0) : quota == null && amount == null;
    if (same) return;
    if (!note.trim()) { alert(T("변경 사유를 먼저 입력해주세요")); setT2((t) => t + 1); return; }
    if (quota == null && amount == null) { if (existing) d.contracts.splice(d.contracts.indexOf(existing), 1); }
    else if (existing) { existing.quota = quota ?? 0; existing.monthlyAmount = amount ?? 0; existing.note = note; }
    else d.contracts.push({ id: `${brand.name}|${m}`, brandId: brand.name, yearMonth: m, quota: quota ?? 0, unitPrice: 0, monthlyAmount: amount ?? 0, note });
    setT2((t) => t + 1); onSaved();
    setBrandMonthly(brand.name, m, quota, amount, d.brands, note.trim()).catch((e) => alert(T("저장 실패: ") + (e as Error).message));
  }
  return (
    <Modal title={`${brand.name} · ${T("월별 계약 수량")}`} onClose={onClose} width={560}
      footer={<button className="btn acc" onClick={onClose}>{T("완료")}</button>}>
      <div style={{ fontSize: 12, color: "var(--faint)", marginBottom: 10 }}>{T("월마다 계약 수량·금액이 다르면 여기서 지정하세요. 빈칸은 브랜드 기본값, 0은 그 달 없음(예: 일시 중단)입니다.")}</div>
      <Field label={T("변경 사유 (필수 · 이력에 남음)")}><input style={inp} value={note} placeholder={T("예: 12/7 브랜드 요청으로 20→10건")} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="tablewrap"><table><thead><tr><th>{T("월")}</th><th>{T("수량")}</th><th>{T("월 계약금액 (¥)")}</th><th>{T("메모")}</th></tr></thead><tbody>
        {ASSIGN_MONTHS.map((m) => {
          const c = cOf(m);
          return <tr key={m + (c ? `${c.quota}|${c.monthlyAmount}` : "-")}>
            <td className="num">{m.slice(0, 4)}. {+m.slice(5)}{T("월")}</td>
            <td><input className="rate-in" type="number" min={0} style={{ width: 70 }} defaultValue={c?.quota ?? ""} placeholder={String(brand.monthlyQuota ?? "")}
              onBlur={(e) => { const q = num(e.target.value); set(m, q, q == null && !c ? null : (c?.monthlyAmount ?? (brand.brandType === "kogs" ? 0 : brand.monthlyAmount ?? 0))); }} /></td>
            <td><input className="rate-in" type="number" min={0} style={{ width: 120 }} defaultValue={c?.monthlyAmount ?? ""} placeholder={String(brand.monthlyAmount ?? "")}
              onBlur={(e) => { const a = num(e.target.value); set(m, a == null && !c ? null : (c?.quota ?? brand.monthlyQuota ?? 0), a); }} /></td>
            <td style={{ fontSize: 11.5, color: "var(--muted)", maxWidth: 160 }}>{c?.note ?? ""}</td>
          </tr>;
        })}
      </tbody></table></div>
    </Modal>
  );
}

function BrandEditModal({ brand, all, onClose, onSaved }: { brand: Brand | null; all: Brand[]; onClose: () => void; onSaved: () => void }) {
  const isNew = !brand;
  const nextCode = "BR" + String(Math.max(0, ...all.map((b) => { const m = b.code?.match(/\d+/); return m ? +m[0] : 0; })) + 1).padStart(3, "0");
  const [f, setF] = useState<Brand>(brand ? { ...brand } : { id: "", code: nextCode, name: "", aliases: [], color: "#22B24E", domainAllowlist: [] });
  const [logoBusy, setLogoBusy] = useState(false);
  const up = (k: keyof Brand, v: unknown) => setF((s) => ({ ...s, [k]: v } as Brand));
  const toList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  async function save() {
    if (!f.name.trim()) { alert(T("브랜드명을 입력해주세요")); return; }
    try {
      const ff = { ...f, code: normalizeCode(f.code, "BR") };
      if (brand) { const saved = await saveBrand(ff, false); Object.assign(brand, saved); }
      else { const saved = await saveBrand({ ...ff, id: ff.name }, true); all.push(saved); }
      onSaved(); onClose();
    } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
  }
  async function del() {
    if (!brand) return;
    if (!confirm(`'${brand.name}' ${T("브랜드를 삭제할까요? 연결된 계약/배정이 있으면 영향이 있을 수 있습니다.")}`)) return;
    try { await deleteBrand(brand.id); const i = all.indexOf(brand); if (i >= 0) all.splice(i, 1); onSaved(); onClose(); }
    catch (e) { alert(T("삭제 실패: ") + (e as Error).message); }
  }
  return (
    <Modal title={isNew ? T("브랜드 추가") : T("브랜드 수정")} onClose={onClose}
      footer={<>{!isNew && <button className="btn" style={{ color: "var(--critical)", borderColor: "var(--critical)", marginRight: "auto" }} onClick={del}>{T("삭제")}</button>}
        <button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" onClick={save}>{T("저장")}</button></>}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: "0 14px", alignItems: "end" }}>
        <Field label={T("고유번호 (BR번호)")}><input style={inp} placeholder="BR001" value={f.code ?? ""} onChange={(e) => up("code", e.target.value)} onBlur={(e) => up("code", normalizeCode(e.target.value, "BR"))} /></Field>
        <Field label={T("브랜드명")}><input style={inp} placeholder={T("예: abib")} value={f.name} onChange={(e) => up("name", e.target.value)} /></Field>
        <Field label={T("색상")}><input type="color" style={{ ...inp, width: 56, padding: 4, height: 40 }} value={f.color ?? "#22B24E"} onChange={(e) => up("color", e.target.value)} /></Field>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.4fr", gap: "0 14px" }}>
        <Field label={T("유형")}><select style={inp} value={f.brandType ?? "paid"} onChange={(e) => up("brandType", e.target.value as BrandType)}>
          <option value="paid">{T("유상 (브랜드에 청구)")}</option><option value="kogs">{T("KOGS (무상 제작)")}</option><option value="spot">{T("단건 (이벤트)")}</option></select></Field>
        <Field label={T("진행 방식")}><select style={inp} value={f.workflow ?? "normal"} onChange={(e) => up("workflow", e.target.value as BrandWorkflow)}>
          <option value="normal">{T("일반")}</option><option value="strict">{T("정예부대 (전원·단계 필수)")}</option></select></Field>
        <Field label={T("실제 청구처 (브랜드와 다를 때)")}><input style={inp} placeholder={T("예: 팀크리투스")} value={f.billingParty ?? ""} onChange={(e) => up("billingParty", e.target.value)} /></Field>
      </div>
      <Field label={T("브랜드 로고 (아이콘)")}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 48, height: 48, borderRadius: 10, border: "1px solid var(--border)", background: f.logoUrl ? `center/cover url(${f.logoUrl})` : (f.color ?? "var(--surface-3)"), display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 800, flex: "none" }}>{!f.logoUrl && (f.name?.[0]?.toUpperCase() ?? "?")}</div>
          <label className="btn sm" style={{ cursor: logoBusy ? "default" : "pointer", opacity: logoBusy ? .6 : 1 }}>
            {logoBusy ? T("업로드 중…") : (f.logoUrl ? T("이미지 변경") : T("＋ 이미지 첨부"))}
            <input type="file" accept="image/*" style={{ display: "none" }} disabled={logoBusy} onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; setLogoBusy(true); try { const url = await uploadAttachment(file, "brand-logo"); up("logoUrl", url); } catch (err) { alert(T("업로드 실패: ") + (err as Error).message); } setLogoBusy(false); e.currentTarget.value = ""; }} />
          </label>
          {f.logoUrl && <button type="button" className="btn sm" style={{ color: "var(--critical)" }} onClick={() => up("logoUrl", null)}>{T("제거")}</button>}
        </div>
      </Field>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "6px 0 8px" }}>{T("계약 정보")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        <Field label={T("계약 시작월")}><input style={inp} type="month" value={f.contractStart ?? ""} onChange={(e) => up("contractStart", e.target.value)} /></Field>
        <Field label={T("계약 종료월")}><input style={inp} type="month" value={f.contractEnd ?? ""} onChange={(e) => up("contractEnd", e.target.value)} /></Field>
        <Field label={T("월 콘텐츠 계약 수량")}><input style={inp} type="number" value={f.monthlyQuota ?? ""} onChange={(e) => up("monthlyQuota", e.target.value === "" ? null : +e.target.value)} /></Field>
        <Field label={T("월간 계약 금액 (¥)")}><input style={inp} type="number" value={f.monthlyAmount ?? ""} onChange={(e) => up("monthlyAmount", e.target.value === "" ? null : +e.target.value)} /></Field>
      </div>
      <Field label={T("별칭 (쉼표로 구분)")}><input style={inp} placeholder={T("아비브, ABIB")} value={f.aliases?.join(", ") ?? ""} onChange={(e) => up("aliases", toList(e.target.value))} /></Field>
      <Field label={T("로그인 이메일 도메인 (쉼표로 구분)")}><input style={inp} placeholder="abib.com" value={f.domainAllowlist?.join(", ") ?? ""} onChange={(e) => up("domainAllowlist", toList(e.target.value))} /></Field>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "6px 0 8px" }}>{T("인보이스 정보 (BILL TO)")}</div>
      <Field label={T("청구 회사명")}><input style={inp} placeholder="Four Company Inc." value={f.billCompany ?? ""} onChange={(e) => up("billCompany", e.target.value)} /></Field>
      <Field label={T("주소")}><input style={inp} placeholder="538, Eonju-ro, Gangnam-gu, Seoul, Korea 5F" value={f.billAddress ?? ""} onChange={(e) => up("billAddress", e.target.value)} /></Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        <Field label={T("전화")}><input style={inp} placeholder="070-4131-5906" value={f.billTel ?? ""} onChange={(e) => up("billTel", e.target.value)} /></Field>
        <Field label={T("대표자/담당자")}><input style={inp} placeholder="Kim Minwoo" value={f.billRep ?? ""} onChange={(e) => up("billRep", e.target.value)} /></Field>
      </div>
      <Field label={T("사업자 등록번호")}><input style={inp} placeholder="232-88-00610" value={f.billRegNo ?? ""} onChange={(e) => up("billRegNo", e.target.value)} /></Field>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "6px 0 8px" }}>{T("청구 기본값")} <span style={{ color: "var(--faint)", fontWeight: 400 }}>{T("(브랜드 청구 현황의 「+ 청구」가 이 값으로 시작)")}</span></div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0 14px" }}>
        <Field label={T("받을 계좌")}><select style={inp} value={f.billBank ?? ""} onChange={(e) => up("billBank", e.target.value || null)}>
          <option value="">—</option><option value="GMO">{T("GMO (국내)")}</option><option value="SBJ">{T("SBJ (해외)")}</option></select></Field>
        <Field label={T("소비세")}><select style={inp} value={f.billTaxApplicable == null ? "" : f.billTaxApplicable ? "y" : "n"} onChange={(e) => up("billTaxApplicable", e.target.value === "" ? null : e.target.value === "y")}>
          <option value="">—</option><option value="y">{T("대상 (10%)")}</option><option value="n">{T("없음 (해외)")}</option></select></Field>
        <Field label={T("청구서 언어")}><select style={inp} value={f.billDocLang ?? ""} onChange={(e) => up("billDocLang", e.target.value || null)}>
          <option value="">—</option><option value="ja">{T("일문")}</option><option value="en">{T("영문")}</option></select></Field>
      </div>
      <Field label={T("입금 명의 (은행 입금내역 표기 · 여러 개면 한 줄에 하나씩)")}>
        <textarea style={{ ...inp, minHeight: 58, resize: "vertical" }} placeholder={"FOURCOMPANY CO., LTD.\nｶ)ﾌｫｰｶﾝﾊﾟﾆｰ"} value={(f.billPayerKana ?? []).join("\n")}
          onChange={(e) => up("billPayerKana", e.target.value.split("\n"))} onBlur={(e) => up("billPayerKana", e.target.value.split("\n").map((x) => x.trim()).filter(Boolean))} /></Field>
      <div style={{ fontSize: 12, color: "var(--faint)" }}>{T("도메인을 넣으면 해당 브랜드 담당자가 그 이메일로 가입/로그인 시 자동으로 이 브랜드에 매칭됩니다.")}</div>
    </Modal>
  );
}

function BrandProductsModal({ brand, brands, onClose }: { brand: Brand; brands: Brand[]; onClose: () => void }) {
  const [month, setMonth] = useState(defaultMonth());
  const [items, setItems] = useState<BrandProduct[]>([]);
  const [name, setName] = useState(""); const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { getBrandProducts(brand.name, month, brands).then(setItems).catch(() => setItems([])); }, [brand.name, month, brands]);
  useEffect(() => { load(); }, [load]);
  async function add() {
    if (!name.trim()) return;
    setBusy(true);
    try { await addBrandProduct(brand.name, month, name.trim(), url.trim(), brands); setName(""); setUrl(""); load(); }
    catch (e) { alert(T("추가 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  async function del(id: string) { try { await deleteBrandProduct(id); load(); } catch (e) { alert(T("삭제 실패: ") + (e as Error).message); } }
  return (
    <Modal title={`${brand.name} · ${T("PR 상품 리스트")}`} onClose={onClose} width={560}
      footer={<button className="btn acc" onClick={onClose}>{T("완료")}</button>}>
      <div className="filterbar" style={{ marginBottom: 12 }}>
        <select value={month} onChange={(e) => setMonth(e.target.value)}>{ASSIGN_MONTHS.map((m) => <option key={m} value={m}>{m.replace("-", ". ")}</option>)}</select>
        <span className="count">{items.length}{T("개")}</span>
      </div>
      {!items.length ? <div className="placeholder" style={{ padding: "18px 0" }}>{T("이 달 등록된 상품이 없어요.")}</div> :
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
          {items.map((p) => (
            <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", background: "var(--surface-2)", borderRadius: 9 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                {p.url && <a href={p.url} target="_blank" rel="noopener" style={{ fontSize: 11.5, color: "var(--accent-ink)", wordBreak: "break-all" }}>{p.url}</a>}
              </div>
              <button className="btn" style={{ padding: "5px 9px", fontSize: 11.5, color: "var(--critical)", borderColor: "var(--critical)" }} onClick={() => del(p.id)}>{T("삭제")}</button>
            </div>
          ))}
        </div>}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8, alignItems: "center" }}>
        <input style={inp} placeholder={T("상품명")} value={name} onChange={(e) => setName(e.target.value)} />
        <input style={inp} placeholder={T("상품 URL (선택)")} value={url} onChange={(e) => setUrl(e.target.value)} />
        <button className="btn acc" disabled={busy || !name.trim()} onClick={add}>{T("추가")}</button>
      </div>
    </Modal>
  );
}

const SNS_URL: Record<string, (h: string) => string> = {
  ig: (h) => "https://instagram.com/" + h.replace(/^@/, ""),
  youtube: (h) => "https://youtube.com/@" + h.replace(/^@/, ""),
  tiktok: (h) => "https://tiktok.com/@" + h.replace(/^@/, ""),
  x: (h) => "https://x.com/" + h.replace(/^@/, ""),
  line: (h) => "https://line.me/ti/p/~" + h.replace(/^@/, ""),
};
function SnsBadge({ k, disp, val }: { k: string; disp: string; val?: string }) {
  if (!val) return null;
  return <a href={SNS_URL[k](val)} target="_blank" rel="noopener" title={val}
    style={{ fontSize: 9.5, fontWeight: 700, padding: "2px 5px", borderRadius: 5, background: k === "ig" ? "var(--accent-weak)" : "var(--surface-3)", color: k === "ig" ? "var(--accent-ink)" : "var(--muted)", textDecoration: "none", marginRight: 4, display: "inline-block" }}>{disp}</a>;
}
function SnsBadges({ c }: { c: Creator }) {
  return (<span style={{ whiteSpace: "nowrap" }}>
    <SnsBadge k="ig" disp="IG" val={c.handle} />
    <SnsBadge k="youtube" disp="YT" val={c.sns.youtube} />
    <SnsBadge k="tiktok" disp="TT" val={c.sns.tiktok} />
    <SnsBadge k="x" disp="X" val={c.sns.x} />
    <SnsBadge k="line" disp="LINE" val={c.sns.line} />
  </span>);
}

// 고유번호 형식 통일: 숫자만/소문자 입력 → prefix + 3자리 (예: "2" → "CC002", brand는 "BR002")
function normalizeCode(v?: string | null, prefix = "CC"): string | null {
  if (!v || !v.trim()) return null;
  const m = v.match(/\d+/);
  return m ? prefix + m[0].padStart(3, "0") : v.trim().toUpperCase();
}
function CreatorEditModal({ creator, all, onClose, onSaved }: { creator: Creator | null; all: Creator[]; onClose: () => void; onSaved: () => void }) {
  const isNew = !creator;
  const nextCode = "CC" + String(Math.max(0, ...all.map((c) => { const m = c.code?.match(/\d+/); return m ? +m[0] : 0; })) + 1).padStart(3, "0");
  const [f, setF] = useState<Creator>(creator ? { ...creator, sns: { ...creator.sns }, rates: { ...creator.rates } } : {
    id: "", code: nextCode, pic: Math.max(0, ...all.map((c) => c.pic ?? 0)) + 1, name: "", aliases: [], handle: "", followers: 0,
    status: "active", sns: {}, rates: { reels: 0, secondary: 0, offline: 0, etc: 0 }, monthlyQuota: null,
  });
  const up = (k: keyof Creator, v: unknown) => setF((s) => ({ ...s, [k]: v } as Creator));
  function pickPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return;
    const rd = new FileReader(); rd.onload = () => up("photoUrl", rd.result as string); rd.readAsDataURL(file);
  }
  async function save() {
    try {
      const ff = { ...f, code: normalizeCode(f.code) };
      if (creator) { const saved = await saveCreator(ff, false); Object.assign(creator, saved); }
      else { const saved = await saveCreator({ ...ff, id: ff.name || "new-" + ff.pic }, true); all.push(saved); }
      onSaved(); onClose();
    } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
  }
  async function del() {
    if (!creator) return;
    try { await deleteCreator(creator.id); const i = all.indexOf(creator); if (i >= 0) all.splice(i, 1); onSaved(); onClose(); }
    catch (e) { alert(T("삭제 실패: ") + (e as Error).message); }
  }
  return (
    <Modal title={isNew ? T("크리에이터 추가") : T("크리에이터 수정")} onClose={onClose}
      footer={<>
        {!isNew && <button className="btn" style={{ color: "var(--critical)", borderColor: "var(--critical)", marginRight: "auto" }} onClick={del}>{T("삭제")}</button>}
        <button className="btn" onClick={onClose}>{T("취소")}</button>
        <button className="btn acc" onClick={save}>{T("저장")}</button>
      </>}>
      <Field label={T("프로필 사진")}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Avatar creator={f} name={f.name} size={56} radius={15} />
          <label className="btn" style={{ cursor: "pointer" }}>{T("사진 업로드")}<input type="file" accept="image/*" style={{ display: "none" }} onChange={pickPhoto} /></label>
          {f.photoUrl && <button className="btn" onClick={() => up("photoUrl", null)}>{T("제거")}</button>}
        </div>
      </Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        <Field label={T("고유번호 (CC번호)")}><input style={inp} placeholder={T("CC001 (숫자만 입력해도 자동 변환)")} value={f.code ?? ""} onChange={(e) => up("code", e.target.value)} onBlur={(e) => up("code", normalizeCode(e.target.value))} /></Field>
        <Field label={T("크리에이터명")}><input style={inp} value={f.name} onChange={(e) => up("name", e.target.value)} /></Field>
        <Field label={T("한자(일본어) 이름")}><input style={inp} placeholder="瀬戸川芽瑠" value={f.nameKanji ?? ""} onChange={(e) => up("nameKanji", e.target.value)} /></Field>
        <Field label={T("영문 이름")}><input style={inp} placeholder="Merumi Setokawa" value={f.nameEn ?? ""} onChange={(e) => up("nameEn", e.target.value)} /></Field>
        <Field label={T("인스타 핸들")}><input style={inp} value={f.handle ?? ""} onChange={(e) => up("handle", e.target.value)} /></Field>
        <Field label={T("소통 슬랙 채널 ID")}><input style={inp} placeholder="C0XXXXXXXXX" value={f.slackChannel ?? ""} onChange={(e) => up("slackChannel", e.target.value)} /></Field>
        <Field label={T("팔로워")}><input style={inp} type="number" value={f.followers} onChange={(e) => up("followers", +e.target.value)} /></Field>
        <Field label={T("상태")}><select style={inp} value={f.status} onChange={(e) => up("status", e.target.value)}><option value="active">{T("계약중")}</option><option value="preparing">{T("계약준비")}</option><option value="on_hold">{T("보류")}</option></select></Field>
        <Field label={T("주력 카테고리")}><input style={inp} value={f.category ?? ""} onChange={(e) => up("category", e.target.value)} /></Field>
        <Field label={T("콘텐츠 톤")}><input style={inp} value={f.tone ?? ""} onChange={(e) => up("tone", e.target.value)} /></Field>
        <Field label={T("월 계약 수량")}><input style={inp} type="number" value={f.monthlyQuota ?? ""} onChange={(e) => up("monthlyQuota", e.target.value === "" ? null : +e.target.value)} /></Field>
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "4px 0 8px" }}>{T("추가 SNS")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        {(["youtube", "tiktok", "x", "line"] as const).map((k) => (
          <Field key={k} label={k === "x" ? "X" : k}><input style={inp} value={f.sns[k] ?? ""} onChange={(e) => setF((s) => ({ ...s, sns: { ...s.sns, [k]: e.target.value } }))} /></Field>
        ))}
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "4px 0 8px" }}>{T("PR 단가 (¥)")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        {(["reels", "secondary", "offline", "etc"] as const).map((k) => (
          <Field key={k} label={{ reels: T("릴스 1건당"), secondary: T("2차 활용"), offline: T("오프라인 PR"), etc: T("기타") }[k]}>
            <input style={inp} type="number" value={f.rates[k]} onChange={(e) => setF((s) => ({ ...s, rates: { ...s.rates, [k]: +e.target.value } }))} /></Field>
        ))}
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "4px 0 8px" }}>{T("계약·정산 정보")} <span style={{ color: "var(--faint)", fontWeight: 400 }}>{T("(민감정보)")}</span></div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        <Field label={T("이메일")}><input style={inp} type="email" value={f.email ?? ""} onChange={(e) => up("email", e.target.value)} /></Field>
        <Field label={T("전화번호")}><input style={inp} value={f.phone ?? ""} onChange={(e) => up("phone", e.target.value)} /></Field>
      </div>
      <Field label={T("주소")}><input style={inp} value={f.address ?? ""} onChange={(e) => up("address", e.target.value)} /></Field>
      <Field label={T("영문 주소")}><input style={inp} placeholder="English address" value={f.addressEn ?? ""} onChange={(e) => up("addressEn", e.target.value)} /></Field>
      <Field label={T("은행계좌")}><input style={inp} value={f.bankAccount ?? ""} onChange={(e) => up("bankAccount", e.target.value)} /></Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        <Field label={T("인보이스 등록번호 (T번호)")}><input style={inp} placeholder="T0000000000000" value={f.invoiceRegNo ?? ""} onChange={(e) => up("invoiceRegNo", e.target.value)} /></Field>
        <Field label={T("구분")}><select style={inp} value={f.entityType ?? "individual"} onChange={(e) => up("entityType", e.target.value)}><option value="individual">{T("개인")}</option><option value="corporation">{T("법인")}</option></select></Field>
        <Field label={T("계약 시작일")}><input style={inp} type="date" value={f.contractDate ?? ""} onChange={(e) => up("contractDate", e.target.value)} /></Field>
        <Field label={T("계약 종료일")}><input style={inp} type="date" value={f.contractEnd ?? ""} onChange={(e) => up("contractEnd", e.target.value)} /></Field>
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, margin: "2px 0 4px" }}>
        <input type="checkbox" checked={f.withholding ?? false} onChange={(e) => up("withholding", e.target.checked)} /> {T("원천징수 대상 (개인사업자, 10.21%)")}
      </label>
    </Modal>
  );
}

// ── 인스타 공개 데이터 수집 (회사 계정 1개 · Business Discovery) — 관리자 「연동 상태」 화면 ──
type DiscStatus = { creator_id: string; username: string | null; ok: boolean | null; error_code: string | null; error_message: string | null; last_attempt_at: string | null; last_success_at: string | null; backfill_done_at: string | null };
type DiscInfo = { configured: boolean; tableReady: boolean; targets: string[]; byCreator: Map<string, DiscStatus> } | null;
const DISC_REASON: Record<string, string> = {
  not_found: "계정을 찾을 수 없음 (사용자명 변경 또는 비즈니스·크리에이터 계정 아님)",
  rate_limit: "호출 제한 — 다음 회차에 재시도",
  token: "회사 계정 토큰 오류",
  not_configured: "미설정",
  other: "조회 실패",
};
async function discFetch(path: string, init?: RequestInit) {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) throw new Error(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)"));
  return fetch(path, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` } });
}
function useDiscovery() {
  const [info, setInfo] = useState<DiscInfo>(null);
  const load = useCallback(async () => {
    const empty = { configured: false, tableReady: false, targets: [], byCreator: new Map<string, DiscStatus>() };
    if (!supabaseConfigured) { setInfo(empty); return; }
    try {
      const res = await discFetch("/api/ig/discovery");
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setInfo(empty); return; }
      setInfo({ configured: !!j.configured, tableReady: !!j.tableReady, targets: j.targets ?? [], byCreator: new Map((j.statuses ?? []).map((r: DiscStatus) => [r.creator_id, r])) });
    } catch { setInfo(empty); }
  }, []);
  useEffect(() => { load(); }, [load]);
  return { info, reload: load };
}

// IG 연결 상세 (운영진 전용 API: 오류 기록·계정명 불일치 보류). 토큰은 받지 않음.
type IgAcctDetail = {
  creator_id: string; status: string; expires_at?: string | null; last_synced_at?: string | null; ig_username?: string | null;
  fail_count?: number | null; last_error?: string | null; last_error_at?: string | null;
  backfill_done_at?: string | null; last_periodic_at?: string | null; last_account_month?: string | null; audience_error?: string | null; audience_error_at?: string | null;
  last_recent_at?: string | null; last_daily_at?: string | null; daily_backfill_date?: string | null; daily_backfill_done?: boolean | null; last_story_at?: string | null; story_error?: string | null;
  last_audience?: string | null; engaged_timeframe?: string | null;
};
type IgPending = { creator_id: string; ig_username?: string | null; registered_handle?: string | null; created_at?: string | null };
type IgAttempt = { creator_id: string; started_at: string; finished_at?: string | null; result?: string | null; detail?: string | null; device?: string | null; messaging?: boolean | null };
type IgDetail = { dbReady: boolean; collectReady: boolean; v4Ready?: boolean; byCreator: Map<string, IgAcctDetail>; pending: Map<string, IgPending>; attempts: Map<string, IgAttempt>; attemptsReady: boolean } | null;
function useIgDetail() {
  const [info, setInfo] = useState<IgDetail>(null);
  const load = useCallback(async () => {
    const empty = { dbReady: false, collectReady: false, byCreator: new Map<string, IgAcctDetail>(), pending: new Map<string, IgPending>(), attempts: new Map<string, IgAttempt>(), attemptsReady: true };
    if (!supabaseConfigured()) { setInfo(empty); return; }
    try {
      const res = await discFetch("/api/ig/status");
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setInfo(empty); return; }
      setInfo({
        dbReady: !!j.dbReady, collectReady: !!j.collectReady, v4Ready: !!j.v4Ready,
        byCreator: new Map((j.accounts ?? []).map((r: IgAcctDetail) => [r.creator_id, r])),
        pending: new Map((j.pending ?? []).map((r: IgPending) => [r.creator_id, r])),
        attempts: new Map((j.attempts ?? []).map((r: IgAttempt) => [r.creator_id, r])), attemptsReady: j.attemptsReady !== false,
      });
    } catch { setInfo(empty); }
  }, []);
  useEffect(() => { load(); }, [load]);
  return { info, reload: load };
}
// 핸들 비교용: "@Abc" / "instagram.com/abc/" → "abc"
const normH = (h?: string | null) => { let s = (h ?? "").trim().toLowerCase(); const m = s.match(/instagram\.com\/([^/?#]+)/); if (m) s = m[1]; return s.replace(/^@+/, "").replace(/\/+$/, ""); };
// last_error("종류: 원문") → 사람이 읽는 문장
const IG_ERR: Record<string, string> = {
  token_invalid: "토큰 무효 (비밀번호 변경·권한 해제 등) — 재연결 필요",
  permission: "권한 부족 (인사이트 권한 해제 또는 계정 종류 변경)",
  rate_limit: "Instagram 호출 한도 초과 — 자동으로 다시 시도",
  network: "Instagram 서버 응답 없음 — 자동으로 다시 시도",
  unknown: "Instagram 오류",
};
// 마지막 연결 시도(ig_connect_attempts) → 원인 표시. 결과 없이 20분 지나면 Instagram 화면에서 막힌 것(테스터 미승인·앱으로 넘어감)으로 봄
const IG_TRY: Record<string, [string, string]> = {
  connected: ["p-ok", "연결 성공"], pending: ["p-warn", "계정명 확인 대기"], mismatch: ["p-warn", "계정명 불일치"],
  denied: ["p-plan", "사용자가 취소"], tester: ["p-crit", "테스터 미승인"], not_pro: ["p-crit", "프로 계정 아님"],
  forbidden: ["p-crit", "권한 없음"], invalid: ["p-warn", "다시 시도 필요(만료)"], failed: ["p-crit", "실패"],
};
function igTryView(a?: IgAttempt | null): { cls: string; text: string } | null {
  if (!a) return null;
  if (a.result) { const [cls, text] = IG_TRY[a.result] ?? IG_TRY.failed; return { cls, text: T(text) }; }
  return Date.now() - new Date(a.started_at).getTime() > 20 * 60000
    ? { cls: "p-crit", text: T("돌아오지 않음 (테스터 미승인·앱으로 이동 가능성)") }
    : { cls: "p-plan", text: T("진행 중") };
}
function igErrText(raw?: string | null): { text: string; detail: string } | null {
  if (!raw) return null;
  const i = raw.indexOf(": ");
  const kind = i > 0 ? raw.slice(0, i) : "unknown";
  return { text: T(IG_ERR[kind] ?? IG_ERR.unknown), detail: i > 0 ? raw.slice(i + 2) : raw };
}

function ConnTable({ creators }: { creators: Creator[] }) {
  const [, setTick] = useState(0);
  const [conn, setConn] = useState<Creator | null>(null);
  const [colOf, setColOf] = useState<Creator | null>(null); // 수집 상세 창
  const [syncing, setSyncing] = useState<string>("");
  const [fConn, setFConn] = useState<"" | IgBucket | "mismatch" | "disc_fail">("");
  const { info: disc, reload: reloadDisc } = useDiscovery();
  const { info: igd, reload: reloadIgd } = useIgDetail();
  const [backfill, setBackfill] = useState<string>(""); // 진행 표시 (예: "3/40")
  const [copiedId, setCopiedId] = useState("");
  const discTargets = new Set(disc?.targets ?? []);
  const allBase = creators.filter((c) => c.status === "active" || c.ig || discTargets.has(c.id) || igd?.pending.has(c.id));
  // 종료·휴면 CC는 기본 숨김 (월이 없는 화면). 위 요약 숫자와 「○명」도 보이는 CC 기준
  const [showHidden, setShowHidden] = useState(false);
  const hiddenN = allBase.filter((c) => isHiddenCreator(c)).length;
  const base = showHidden ? allBase : allBase.filter((c) => !isHiddenCreator(c));
  const discFailed = (c: Creator) => disc?.byCreator.get(c.id)?.ok === false;
  // 상태 구분: 곧 만료(expiring)는 요약에서 '끊김' 쪽에 포함(조치 필요)
  const bucketOf = (c: Creator): IgBucket => { const b = igBucket(c.ig?.status); return b === "expiring" ? "disconnected" : b; };
  const counts = { connected: 0, disconnected: 0, none: 0, mismatch: 0 } as Record<string, number>;
  for (const c of base) { counts[bucketOf(c)]++; if (igd?.pending.has(c.id)) counts.mismatch++; }
  const list = base
    .filter((c) => fConn === "" || (fConn === "disc_fail" ? discFailed(c) : fConn === "mismatch" ? igd?.pending.has(c.id) : bucketOf(c) === fConn))
    .sort(cmpCreatorByCode);
  function copyConnectLink(c: Creator) {
    const full = `${window.location.origin}/?ig_connect=${c.id}`;
    navigator.clipboard?.writeText(full).then(() => { setCopiedId(c.id); setTimeout(() => setCopiedId(""), 2000); });
  }
  async function decide(c: Creator, action: "approve" | "reject") {
    const p = igd?.pending.get(c.id);
    const q = action === "approve"
      ? `${c.name}: ${T("연결을 승인하고 등록 핸들을")} @${p?.ig_username ?? ""} ${T("(으)로 바꿀까요?")}`
      : `${c.name}: ${T("보류된 연결을 거절할까요?")}`;
    if (!confirm(q)) return;
    try {
      const res = await discFetch("/api/ig/status", { method: "POST", body: JSON.stringify({ creatorId: c.id, action }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { alert(j.error || res.status); return; }
      if (action === "approve") { window.location.reload(); return; }
      reloadIgd();
    } catch (e) { alert((e as Error).message); }
  }
  async function sync(c: Creator) {
    setSyncing(c.id);
    try {
      const { data: { session } } = await getSupabase().auth.getSession();
      if (!session) { alert(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)")); setSyncing(""); return; }
      const res = await fetch("/api/ig/sync", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ creatorId: c.id }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { alert(T("동기화 실패: ") + (j.error || res.status)); }
      else { alert(`${T("동기화 완료")} · ${T("팔로워")} ${fmt(j.followers)} · ${T("콘텐츠")} ${j.contents}${T("건")}`); window.location.reload(); return; }
    } catch (e) { alert(T("동기화 실패: ") + (e as Error).message); }
    setSyncing(""); setTick((t) => t + 1);
  }
  // 연결 수집의 과거분 채우기(계약일 이후, 지표가 없는 게시물만) — CC 1명. 시간이 모자라면 최대 3번 이어서.
  async function igBackfillOne(c: Creator): Promise<{ ok: boolean; added: number; complete: boolean; error?: string }> {
    let added = 0;
    for (let round = 0; round < 3; round++) {
      const res = await discFetch("/api/ig/sync", { method: "POST", body: JSON.stringify({ creatorId: c.id, mode: "backfill" }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, added, complete: false, error: j.error || String(res.status) };
      added += j.added ?? 0;
      if (j.complete) return { ok: true, added, complete: true };
    }
    return { ok: true, added, complete: false };
  }
  const [igFill, setIgFill] = useState(""); // 진행 표시: CC id 또는 "2/5"
  async function igBackfill(c: Creator) {
    if (!confirm(`${c.name}: ${T("계약일 이후 게시물 중 지표가 없는 것을 채웁니다. 몇 분 걸릴 수 있어요. 진행할까요?")}`)) return;
    setIgFill(c.id);
    try {
      const r = await igBackfillOne(c);
      alert(r.ok ? `${T("과거분 채우기")} · ${T("추가")} ${r.added}${T("건")}${r.complete ? "" : ` · ${T("다시 누르면 이어서 채웁니다")}`}` : `${T("실패")}: ${r.error}`);
    } catch (e) { alert((e as Error).message); }
    setIgFill(""); reloadIgd();
  }
  async function igBackfillAll() {
    const targets = creators.filter((c) => bucketOf(c) === "connected").sort(cmpCreatorByCode);
    let todo = targets.filter((c) => !igd?.byCreator.get(c.id)?.backfill_done_at);
    if (!todo.length) {
      if (!confirm(T("연결된 CC 모두 과거분 채우기가 끝났습니다. 처음부터 다시 확인할까요?"))) return;
      todo = targets;
    } else if (!confirm(`${todo.length}${T("명의 과거분(계약일 이후)을 차례로 채웁니다. 몇 분 걸릴 수 있어요. 진행할까요?")}`)) return;
    const lines: string[] = [];
    for (let i = 0; i < todo.length; i++) {
      setIgFill(`${i + 1}/${todo.length}`);
      try {
        const r = await igBackfillOne(todo[i]);
        lines.push(`${todo[i].name}: ${r.ok ? `+${r.added}${r.complete ? "" : ` (${T("이어서 필요")})`}` : `${T("실패")} ${r.error}`}`);
      } catch (e) { lines.push(`${todo[i].name}: ${(e as Error).message}`); }
    }
    setIgFill(""); reloadIgd();
    alert(`${T("과거분 채우기")}\n${lines.join("\n")}`);
  }
  // 과거분(2026-09-01~) 일괄 수집 — CC를 한 명씩 차례로, 사이에 간격. 토큰·호출 제한이면 멈춤(다시 누르면 남은 CC부터).
  async function runBackfill() {
    if (!disc) return;
    const ordered = creators.filter((c) => discTargets.has(c.id)).sort(cmpCreatorByCode);
    let todo = ordered.filter((c) => !disc.byCreator.get(c.id)?.backfill_done_at);
    if (!todo.length) {
      if (!confirm(T("모든 CC의 과거분 수집이 끝났습니다. 처음부터 다시 수집할까요?"))) return;
      todo = ordered;
    } else if (!confirm(`${todo.length}${T("명의 과거분(2026-09-01 이후 게시물)을 수집합니다. 몇 분 걸릴 수 있어요. 진행할까요?")}`)) return;
    let ok = 0, failed = 0, stopMsg = "";
    for (let i = 0; i < todo.length; i++) {
      setBackfill(`${i + 1}/${todo.length}`);
      try {
        const res = await discFetch("/api/ig/discovery-backfill", { method: "POST", body: JSON.stringify({ creatorId: todo[i].id }) });
        const j = await res.json().catch(() => ({}));
        if (j.stop) { stopMsg = T(DISC_REASON[j.code] ?? DISC_REASON.other); break; }
        if (res.ok && j.ok) ok++; else failed++;
      } catch (e) { stopMsg = (e as Error).message; break; }
      if (i < todo.length - 1) await new Promise((r) => setTimeout(r, 1500));
    }
    setBackfill("");
    alert(`${T("과거분 수집")} · ${T("성공")} ${ok} · ${T("조회 실패")} ${failed}` + (stopMsg ? `\n${T("중단")}: ${stopMsg}\n${T("다시 누르면 남은 CC부터 이어서 수집합니다.")}` : ""));
    reloadDisc();
  }
  const SUMMARY: [typeof fConn, string, string][] = [
    ["connected", "연결됨", "var(--success)"], ["disconnected", "끊김", "var(--critical)"],
    ["none", "미연결", "var(--muted)"], ["mismatch", "계정명 불일치", "var(--warning)"],
  ];
  return (<>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, marginBottom: 18 }}>
      {SUMMARY.map(([k, lab, color]) => (
        <button key={k} className="card pad" onClick={() => setFConn(fConn === k ? "" : k)}
          style={{ textAlign: "left", cursor: "pointer", border: fConn === k ? `2px solid ${color}` : undefined }}>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>{T(lab)}</div>
          <div className="num" style={{ fontSize: 24, fontWeight: 700, color: counts[k as string] && k !== "connected" && k !== "none" ? color : undefined }}>{counts[k as string] ?? 0}</div>
        </button>
      ))}
    </div>
    <div className="card pad" style={{ marginBottom: 18 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontWeight: 700, fontSize: 14 }}>{T("공개 데이터 수집 (회사 계정)")}</div>
        {disc === null ? <span className="hint">{T("확인 중…")}</span>
          : disc.configured ? <span className="pill p-ok"><span className="d" />{T("설정됨")}</span>
          : <span className="pill p-plan"><span className="d" />{T("미설정")}</span>}
        {disc?.configured && !disc.tableReady && <span className="pill p-warn"><span className="d" />{T("DB 준비 필요 (ig_discovery.sql 실행)")}</span>}
        {disc?.configured && disc.tableReady && <button className="btn acc" style={{ marginLeft: "auto", padding: "6px 11px", fontSize: 12 }} disabled={!!backfill} onClick={runBackfill}>{backfill ? `${T("수집 중…")} ${backfill}` : T("과거분 수집 (2026-09-01~)")}</button>}
      </div>
      <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 8 }}>
        {T("CC 로그인 없이, 회사 인스타 계정으로 CC의 공개 데이터(팔로워·게시물·좋아요·댓글)를 매일 1회 자동 수집합니다. 대상: 휴면이 아니고 IG 핸들이 있는 CC.")}
        {disc && !disc.configured && <> {T("Vercel 환경변수 IG_DISCOVERY_USER_ID · IG_DISCOVERY_TOKEN 을 넣으면 시작됩니다.")}</>}
      </div>
    </div>
    {igd && !igd.dbReady && <div className="note" style={{ marginBottom: 12, fontSize: 12.5, color: "var(--warning)" }}>{T("DB 준비 필요: supabase/ig_insights_v2.sql 실행 전에는 오류 기록·계정명 불일치 확인이 표시되지 않습니다.")}</div>}
    {igd && !igd.attemptsReady && <div className="note" style={{ marginBottom: 12, fontSize: 12.5, color: "var(--warning)" }}>{T("DB 준비 필요: supabase/ig_connect_attempts.sql 실행 전에는 ‘마지막 연결 시도’가 표시되지 않습니다.")}</div>}
    {igd?.collectReady && !igd.v4Ready && <div className="note" style={{ marginBottom: 12, fontSize: 12.5, color: "var(--warning)" }}>{T("DB 준비 필요: supabase/ig_insights_v4.sql 실행 전에는 계정 일별 지표와 수집 상세가 동작하지 않습니다.")}</div>}
    {igd?.dbReady && !igd.collectReady && <div className="note" style={{ marginBottom: 12, fontSize: 12.5, color: "var(--warning)" }}>{T("DB 준비 필요: supabase/ig_insights_v3.sql 실행 전에는 D+7·D+30, 월간 계정 지표, 과거분 채우기, 스크린샷 요청이 동작하지 않습니다.")}</div>}
    <div style={{ display: "flex", gap: 10, alignItems: "flex-start", flexWrap: "wrap", margin: "0 0 10px" }}>
      <div style={{ fontSize: 12, color: "var(--faint)", flex: "1 1 320px" }}>
        {T("연결 토큰은 매일 자동으로 연장됩니다. 끊김·미연결 CC에게는 ‘연결 링크 복사’로 링크를 보내 주세요 (CC 본인 계정으로 로그인해야 진행됩니다).")}
        <br />{T("자동 수집(매일 04시): 최근 14일 게시물 · 계정 일별 지표(최근 3일) · PR 게시물 D+7·D+30 · 1일·16일 최근 60일 게시물 · 매월 1일 지난달 계정 지표·팔로워 구성 · 과거분은 남는 시간에. 계약종료 CC는 이미 올린 PR의 D+30까지만")}
      </div>
      {igd?.collectReady && <button className="btn acc" style={{ padding: "6px 11px", fontSize: 12 }} disabled={!!igFill} onClick={igBackfillAll}>
        {igFill && igFill.includes("/") ? `${T("채우는 중…")} ${igFill}` : T("연결된 CC 과거분 채우기 (계약일 이후)")}</button>}
    </div>
    <div className="filterbar">
      <select value={fConn} onChange={(e) => setFConn(e.target.value as typeof fConn)}>
        <option value="">{T("전체")}</option>
        <option value="connected">{T("연결됨")}</option>
        <option value="disconnected">{T("끊김")}</option>
        <option value="none">{T("미연결")}</option>
        <option value="mismatch">{T("계정명 불일치")}</option>
        <option value="disc_fail">{T("공개 데이터 조회 실패")}</option>
      </select>
      <HiddenToggle n={hiddenN} on={showHidden} onChange={setShowHidden} />
      <span className="count">{list.length}{T("명")}</span>
    </div>
    <div className="tablewrap"><table><thead><tr>
      <th>CC</th><th>{T("상태")}</th><th>{T("연결 수집")}</th><th>{T("공개 데이터 수집")}</th><th>{T("마지막 연결 시도")}</th><th>{T("마지막 오류")}</th><th></th>
    </tr></thead><tbody>
      {list.map((c) => {
        const s = c.ig?.status;
        const det = igd?.byCreator.get(c.id);
        const pend = igd?.pending.get(c.id);
        const failDays = det?.fail_count ?? 0;
        const [cls, lab] = s === "active" ? ["p-ok", T("연결됨")]
          : s === "error" ? [failDays >= 3 ? "p-crit" : "p-warn", `${T("일시 오류")}${failDays ? ` ${failDays}${T("일째")}` : ""}`]
          : s === "expiring" ? ["p-warn", T("곧 만료")]
          : s === "disconnected" || s === "expired" || s === "revoked" ? ["p-crit", T("끊김")]
          : ["p-plan", T("미연결")];
        const synced = localDT(c.ig?.lastSyncedAt);
        const err = s === "active" ? null : igErrText(det?.last_error);
        const needLink = bucketOf(c) !== "connected";
        const fillOn = bucketOf(c) === "connected" && igd?.collectReady;
        const sub = { fontSize: 11.5, color: "var(--faint)" } as const;
        return (<tr key={c.id} style={isHiddenCreator(c) ? { opacity: 0.6 } : undefined}>
          {/* CC: 번호 + 이름, 아래에 IG 핸들 */}
          <td style={{ whiteSpace: "nowrap" }}>
            <div><span className="num" style={{ color: "var(--faint)", fontWeight: 600, marginRight: 6 }}>{c.code ?? "—"}</span><b>{c.name}</b>{isHiddenCreator(c) && <span style={{ marginLeft: 6 }}><CreatorStateBadge c={c} small /></span>}</div>
            <div className="num" style={{ ...sub, color: "var(--muted)" }}>{c.handle}</div>
            {det?.ig_username && normH(det.ig_username) !== normH(c.handle) && <div style={{ fontSize: 11, color: "var(--warning)" }}>{T("연결 계정")} @{det.ig_username}</div>}
          </td>
          {/* 상태: 상태 표시, 아래에 만료일. 계정명 불일치도 여기 */}
          <td style={{ fontSize: 12 }}><div style={{ display: "grid", gap: 4, justifyItems: "start" }}>
            <span className={`pill ${cls}`}><span className="d" />{lab}</span>
            {c.ig?.expiresAt && <span className="num" style={sub}>{T("만료일")} {String(c.ig.expiresAt).slice(0, 10)}</span>}
            {pend && <span className="pill p-warn" style={{ whiteSpace: "normal", maxWidth: 220 }}><span className="d" />{T("계정명 불일치")}: {T("등록")} {pend.registered_handle || "—"} / {T("연결 시도")} @{pend.ig_username}</span>}
          </div></td>
          {/* 연결 수집: 마지막 수집일, 아래에 과거분 완료·대기 */}
          <td style={{ fontSize: 12 }}><div style={{ display: "grid", gap: 3 }}>
            <span className="num" style={{ color: synced ? "var(--accent-ink)" : "var(--faint)" }}>{synced ? `✓ ${synced}` : "—"}</span>
            {fillOn && <span style={sub}>{det?.backfill_done_at ? `${T("과거분 완료")} ${localDT(det.backfill_done_at)}` : T("과거분 채우기 대기 (자동)")}</span>}
          </div></td>
          {/* 공개 데이터 수집 */}
          <td style={{ fontSize: 12 }}>{(() => {
            const ds = disc?.byCreator.get(c.id);
            if (!disc?.configured) return <span style={{ color: "var(--faint)" }}>{T("미설정")}</span>;
            if (!ds) return <span style={{ color: "var(--faint)" }}>{discTargets.has(c.id) ? T("수집 전") : T("대상 아님")}</span>;
            const last = localDT(ds.last_success_at);
            return (<div style={{ display: "grid", gap: 3 }}>
              {ds.ok === false
                ? <span className="pill p-warn" title={ds.error_message ?? ""}><span className="d" />{T("조회 실패")}</span>
                : <span className="num" style={{ color: "var(--accent-ink)" }}>✓ {last ?? "—"}</span>}
              {ds.ok === false && <span style={{ color: "var(--muted)", maxWidth: 200, whiteSpace: "normal" }}>{T(DISC_REASON[ds.error_code ?? ""] ?? DISC_REASON.other)}{last ? ` · ${T("마지막 성공")} ${last}` : ""}</span>}
              {ds.backfill_done_at && <span style={sub}>{T("과거분 수집 완료")}</span>}
            </div>);
          })()}</td>
          {/* 마지막 연결 시도 */}
          <td style={{ fontSize: 12, maxWidth: 200, whiteSpace: "normal" }}>{(() => {
            const a = igd?.attempts.get(c.id);
            const v = igTryView(a);
            if (!a || !v) return <span style={{ color: "var(--faint)" }}>—</span>;
            return (<div style={{ display: "grid", gap: 3, justifyItems: "start" }}>
              <span className={`pill ${v.cls}`} style={{ whiteSpace: "normal" }}><span className="d" />{v.text}</span>
              <span style={{ color: "var(--faint)" }}>{localDT(a.started_at)}{a.device ? ` · ${a.device}` : ""}{a.messaging ? " · DM" : ""}</span>
              {a.detail && a.result !== "connected" && a.result !== "pending" && <span title={a.detail} style={{ color: "var(--muted)", wordBreak: "break-all" }}>{a.detail.slice(0, 80)}</span>}
            </div>);
          })()}</td>
          {/* 마지막 오류: 실제 오류만. 없으면 — */}
          <td style={{ fontSize: 12, maxWidth: 220, whiteSpace: "normal" }}><div style={{ display: "grid", gap: 3 }}>
            {err && <span title={err.detail} style={{ color: "var(--muted)" }}>{err.text}{det?.last_error_at ? <span style={{ color: "var(--faint)" }}> · {localDT(det.last_error_at)}</span> : null}</span>}
            {det?.audience_error && <span title={det.audience_error} style={{ color: "var(--warning)" }}>{T("팔로워 구성 수집 실패")}: {det.audience_error.slice(0, 80)}</span>}
            {!err && !det?.audience_error && <span style={{ color: "var(--faint)" }}>—</span>}
          </div></td>
          {/* 버튼: 주요 버튼 1개 + 「⋯」. 계정명 불일치면 승인·거절을 바로 */}
          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}><span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            {pend && <><button className="btn acc" style={{ padding: "6px 11px", fontSize: 12 }} onClick={() => decide(c, "approve")}>{T("승인")}</button>
              <button className="btn" style={{ padding: "6px 11px", fontSize: 12 }} onClick={() => decide(c, "reject")}>{T("거절")}</button></>}
            {s === "active"
              ? <button className="btn" style={{ padding: "6px 11px", fontSize: 12 }} disabled={syncing === c.id} onClick={() => sync(c)}>{syncing === c.id ? T("동기화 중…") : T("동기화")}</button>
              : needLink && <button className="btn acc" style={{ padding: "6px 11px", fontSize: 12 }} onClick={() => copyConnectLink(c)}>{copiedId === c.id ? T("복사됨 ✓") : T("연결 링크 복사")}</button>}
            <RowMenu items={[
              fillOn && { label: igFill === c.id ? T("채우는 중…") : T("과거분 채우기"), disabled: !!igFill, onClick: () => igBackfill(c) },
              fillOn && { label: T("수집 상세"), onClick: () => setColOf(c) },
              { label: bucketOf(c) === "none" ? T("연동하기") : T("재연동"), onClick: () => setConn(c) },
            ]} />
          </span></td></tr>);
      })}
    </tbody></table></div>
    {igd?.collectReady && <InsightShotAdmin creators={creators} />}
    {colOf && <CollectModal creator={colOf} det={igd?.byCreator.get(colOf.id)} v4Ready={!!igd?.v4Ready} onClose={() => setColOf(null)} />}
    {conn && <ConnModal creator={conn} onClose={() => setConn(null)} onDone={() => setTick((t) => t + 1)} />}
  </>);
}

// 수집 상세 (연동 상태 화면 「⋯」): 종류별 마지막 수집일 + 일별 지표를 며칠 전까지 받을 수 있는지 시험
function CollectModal({ creator: c, det, v4Ready, onClose }: { creator: Creator; det?: IgAcctDetail; v4Ready: boolean; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState<{ daysAgo: number; date: string; got: string[]; errors: string[] }[] | null>(null);
  const latest = [det?.last_recent_at, det?.last_periodic_at].filter(Boolean).sort().at(-1);
  const rows: [string, string | null, string][] = [
    [T("게시물"), localDT(latest) ?? null, T("최근 14일은 매일, 최근 60일은 1일·16일")],
    [T("일별"), localDT(det?.last_daily_at) ?? null, det?.daily_backfill_date ? `${T("과거분")} ${det.daily_backfill_date}~ ${det.daily_backfill_done ? T("완료") : T("진행 중")}` : T("매일 최근 3일을 다시 받음")],
    [T("월간"), det?.last_account_month ?? null, T("매월 1일에 지난달분")],
    [T("구성"), det?.last_audience ?? null, det?.engaged_timeframe ? T("반응한 사람 구성 포함") : T("반응한 사람 구성 없음 (반응이 적거나 미지원)")],
    [T("스토리"), localDT(det?.last_story_at) ?? null, det?.story_error ? `${T("수집 실패")}: ${det.story_error.slice(0, 120)}` : T("6시간마다")],
  ];
  async function runProbe() {
    setBusy(true);
    try {
      const res = await discFetch("/api/ig/sync", { method: "POST", body: JSON.stringify({ creatorId: c.id, mode: "daily_probe" }) });
      const j = await res.json().catch(() => ({}));
      if (res.ok) setProbe(j.days ?? []); else alert(j.error || res.status);
    } catch (e) { alert((e as Error).message); }
    setBusy(false);
  }
  return (<Modal title={`${withCode(c.name)} · ${T("수집 상세")}`} onClose={onClose} width={560}
    footer={v4Ready ? <button className="btn" disabled={busy} onClick={runProbe}>{busy ? T("확인 중…") : T("일별 지표 조회 가능 기간 시험")}</button> : undefined}>
    <table className="kv-table" style={{ width: "100%", fontSize: 13, borderCollapse: "collapse" }}><tbody>
      {rows.map(([k, v, note]) => (<tr key={k} style={{ borderBottom: "1px solid var(--border)" }}>
        <th style={{ textAlign: "left", padding: "9px 8px 9px 0", whiteSpace: "nowrap", fontWeight: 600 }}>{k}</th>
        <td className="num" style={{ padding: "9px 8px", whiteSpace: "nowrap" }}>{v ?? "—"}</td>
        <td style={{ padding: "9px 0", color: "var(--muted)", fontSize: 12, wordBreak: "break-word" }}>{note}</td></tr>))}
    </tbody></table>
    {probe && <div style={{ marginTop: 14, fontSize: 12.5 }}>
      <b>{T("시험 결과 (저장하지 않음)")}</b>
      {probe.map((p) => (<div key={p.daysAgo} style={{ padding: "4px 0", color: p.got.length ? "var(--ink)" : "var(--faint)", wordBreak: "break-word" }}>
        <span className="num">{p.date}</span> ({p.daysAgo}{T("일 전")}) — {p.got.length ? p.got.join(", ") : p.errors[0] ? `${T("실패")}: ${p.errors[0].slice(0, 140)}` : T("값 없음")}</div>))}
    </div>}
  </Modal>);
}

// 스크린샷 예비 수단 — 운영진 화면: 입력 대기(업로드됨) / 미제출(건너뜀·기한 지남) / 요청 중
type ShotItem = {
  content_id: string; creator_id: string; requested_at: string; due_until: string; status: string;
  uploaded_at?: string | null; imageUrl?: string | null;
  content?: { product?: string | null; permalink?: string | null; thumbnail_url?: string | null; published_at?: string | null } | null;
};
function InsightShotAdmin({ creators }: { creators: Creator[] }) {
  const [items, setItems] = useState<ShotItem[] | null>(null);
  const [startDate, setStartDate] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, Record<string, string>>>({});
  const [saving, setSaving] = useState("");
  const load = useCallback(async () => {
    try {
      const res = await discFetch("/api/ig/insight-shot");
      const j = await res.json().catch(() => ({}));
      setItems(res.ok ? (j.items ?? []) : []); setStartDate(res.ok ? (j.startDate ?? null) : null);
    } catch { setItems([]); }
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!items) return null;
  const nameOf = (id: string) => { const c = creators.find((x) => x.id === id); return c ? withCode(c.name) : "—"; };
  const waiting = items.filter((i) => i.status === "uploaded");
  const missing = items.filter((i) => i.status === "skipped" || i.status === "expired");
  const open = items.filter((i) => i.status === "requested");
  const set = (id: string, k: string, v: string) => setForm((f) => ({ ...f, [id]: { ...(f[id] ?? {}), [k]: v } }));
  async function save(i: ShotItem) {
    setSaving(i.content_id);
    try {
      const res = await discFetch("/api/ig/insight-shot", { method: "POST", body: JSON.stringify({ contentId: i.content_id, action: "enter", ...(form[i.content_id] ?? {}) }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) alert(j.error || res.status); else await load();
    } catch (e) { alert((e as Error).message); }
    setSaving("");
  }
  const FIELDS: [string, string][] = [["views", "조회수"], ["reach", "도달"], ["saved", "저장"], ["shares", "공유"]];
  const post = (i: ShotItem) => (<>
    <b>{nameOf(i.creator_id)}</b> · {i.content?.product ?? "—"}
    {i.content?.published_at && <span style={{ color: "var(--faint)" }}> · {T("게시")} {String(i.content.published_at).slice(0, 10)}</span>}
    {i.content?.permalink && <> · <a href={canonicalIgUrl(i.content.permalink)} target="_blank" rel="noreferrer">{T("게시물")}</a></>}
  </>);
  const inputs = (i: ShotItem) => (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 6 }}>
      {FIELDS.map(([k, l]) => (
        <input key={k} style={{ ...inp, width: 96, padding: "6px 8px" }} inputMode="numeric" placeholder={T(l)}
          value={form[i.content_id]?.[k] ?? ""} onChange={(e) => set(i.content_id, k, e.target.value)} />
      ))}
      <button className="btn acc" style={{ padding: "6px 11px", fontSize: 12 }} disabled={saving === i.content_id} onClick={() => save(i)}>{saving === i.content_id ? T("저장 중…") : T("저장")}</button>
    </div>
  );
  return (
    <div className="card pad" style={{ marginTop: 18 }}>
      <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>{T("스크린샷 예비 수단 (연결 안 된 CC의 전략 PR D+7)")}</div>
      <div style={{ fontSize: 12, color: "var(--faint)", marginBottom: 12 }}>
        <span className={`pill ${startDate ? "p-ok" : "p-plan"}`} style={{ marginRight: 6 }}><span className="d" />{startDate ? `${T("요청 켜짐")} · ${startDate} ${T("이후 게시물")}` : T("요청 꺼짐 (IG_SHOT_START_DATE 미설정)")}</span>
        {T("입력한 숫자는 ‘직접 입력’으로 표시됩니다.")} {T("요청 중")} {open.length}{T("건")}
      </div>
      <div style={{ fontWeight: 600, fontSize: 13, margin: "6px 0" }}>{T("입력 대기")} ({waiting.length})</div>
      {!waiting.length && <div className="note" style={{ fontSize: 12.5 }}>—</div>}
      {waiting.map((i) => (
        <div key={i.content_id} style={{ display: "flex", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border)" }}>
          {i.imageUrl && <a href={i.imageUrl} target="_blank" rel="noreferrer"><img src={i.imageUrl} alt="" style={{ width: 72, height: 128, objectFit: "cover", borderRadius: 8 }} /></a>}
          <div style={{ fontSize: 12.5, flex: 1, minWidth: 0 }}>{post(i)}{inputs(i)}</div>
        </div>
      ))}
      <div style={{ fontWeight: 600, fontSize: 13, margin: "14px 0 6px" }}>{T("미제출")} ({missing.length})</div>
      {!missing.length && <div className="note" style={{ fontSize: 12.5 }}>—</div>}
      {missing.map((i) => (
        <div key={i.content_id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)", fontSize: 12.5 }}>
          <span className="pill p-warn" style={{ marginRight: 6 }}><span className="d" />{i.status === "skipped" ? T("건너뜀") : T("기한 지남")}</span>{post(i)}
          <details style={{ marginTop: 4 }}><summary style={{ cursor: "pointer", color: "var(--muted)", fontSize: 12 }}>{T("직접 받은 숫자 입력")}</summary>{inputs(i)}</details>
        </div>
      ))}
    </div>
  );
}

function ConnModal({ creator, onClose }: { creator: Creator; onClose: () => void; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  function copyLink() {
    // CC 본인용 링크: 열면 사이트 로그인 → 본인 확인 후에만 Instagram으로 진행
    const full = `${window.location.origin}/?ig_connect=${creator.id}`;
    navigator.clipboard?.writeText(full).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  }
  async function start() {
    setBusy(true);
    const e = await startIgConnect(creator.id);
    if (e) { alert(e); setBusy(false); }
  }
  return (
    <Modal title={T("Instagram 계정 연동")} onClose={onClose} width={440}
      footer={<><button className="btn" onClick={copyLink}>{copied ? T("복사됨 ✓") : T("연동 링크 복사")}</button>
        <button className="btn acc" disabled={busy} onClick={start}>{busy ? T("이동 중…") : T("Instagram 연동 시작")}</button></>}>
      <div className="note" style={{ color: "var(--faint)", fontSize: 12.5, marginBottom: 14 }}>{withCode(creator.name)} · {creator.handle}</div>
      <div style={{ textAlign: "center", padding: "6px 0 12px" }}>
        <div style={{ width: 54, height: 54, borderRadius: 15, margin: "0 auto 12px", background: "linear-gradient(135deg,#F58529,#DD2A7B,#8134AF)" }} />
        <b style={{ fontSize: 15 }}>{T("Instagram 프로페셔널 계정 연동")}</b>
      </div>
      <div style={{ background: "var(--surface-2)", borderRadius: 11, padding: "14px 16px", fontSize: 13 }}>
        <b style={{ display: "block", marginBottom: 8 }}>{T("요청 권한")}</b>
        {[T("프로필·팔로워 정보 조회"), T("게시물(릴스)·미디어 조회"), T("인사이트(조회·도달·저장) 조회")].map((p) => (
          <div key={p} style={{ display: "flex", gap: 8, padding: "4px 0", fontSize: 12.5 }}><span style={{ color: "var(--accent-ink)" }}>✓</span>{p}</div>
        ))}
      </div>
      <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 12 }}>
        {T("‘연동 시작’을 누르면 Instagram 로그인·동의 화면으로 이동합니다. 크리에이터 본인이 연동하려면 ‘연동 링크 복사’로 링크를 전달하세요. (링크는 CC 본인 계정으로 로그인해야 진행됩니다)")}
      </div>
    </Modal>
  );
}

// 브랜드 계약 단가(월금액/월수량) — 없으면 UNIT_PRICE 폴백. 브랜드가 매출·배정의 단일 원본.
export function brandUnitPrice(brand: Brand | undefined): number {
  return brand?.monthlyQuota && brand?.monthlyAmount ? brand.monthlyAmount / brand.monthlyQuota : UNIT_PRICE;
}
// 크리에이터 월 인건비 = 계약 관리의 월 보수 (열람자에게만 채워짐 — 아니면 0으로 계산하고 화면은 「—」)
export const monthlyCost = (c: Creator): number => c.fixedCost ?? 0;
// 이 화면을 보는 사람이 보수를 볼 수 있는가 (계약 관리 열람자면 보수가 채워져 들어옴)
const feeVisible = (creators: Creator[]) => creators.some((c) => c.fixedCost !== undefined);

function RevenueTable({ d, month }: { d: Bundle; month: string }) {
  const [secReqs, setSecReqs] = useState<SecondaryReq[]>([]);
  useEffect(() => { getSecondaryRequests().then(setSecReqs).catch(() => setSecReqs([])); }, []);
  const dealMonth = (x: Deal) => (x.uploadDate || x.dueDate || "").slice(0, 7);
  const inMonth = (x: Deal) => !dealMonth(x) || dealMonth(x) === month; // 날짜 없으면 포함
  const secApproved = secReqs.filter((r) => r.status === "approved");
  const secByCreator = (name: string) => secApproved.filter((r) => r.creatorName === name).reduce((s, r) => s + r.fee, 0);
  const secFees = secApproved.reduce((s, r) => s + r.fee, 0);
  const live = d.deals.filter((x) => x.step >= 4 && inMonth(x));
  const comp = (x: Deal) => Math.round(x.fee * x.shareCompany / 100);
  const ah = live.filter((x) => x.type === "ahchannel").reduce((s, x) => s + comp(x), 0);
  const cr = live.filter((x) => x.type !== "ahchannel").reduce((s, x) => s + comp(x), 0);
  const unitOf = (brandName: string) => brandUnitPrice(d.brands.find((b) => b.name === brandName));
  // ② 브랜드 월계약 = 이 달 브랜드 계약금액 합 (월별 계약 우선, 없으면 기본값·계약기간 내)
  const brandActive = (b: Brand) => (!b.contractStart || b.contractStart <= month) && (!b.contractEnd || b.contractEnd >= month);
  const brandMonthAmount = (b: Brand) => {
    const mc = d.contracts.find((c) => c.brandId === b.name && c.yearMonth === month);
    if (mc?.monthlyAmount != null) return mc.monthlyAmount;
    return brandActive(b) ? (b.monthlyAmount || 0) : 0;
  };
  const brandRev = d.brands.reduce((s, b) => s + brandMonthAmount(b), 0);
  const fixed = d.creators.reduce((s, c) => s + monthlyCost(c), 0);
  const showFee = feeVisible(d.creators);
  const total = ah + brandRev + cr + secFees;
  // 크리에이터별 기여 (이 달 배정 기준)
  const per = d.creators.map((c) => {
    const ds = live.filter((x) => x.creatorName === c.name);
    const prComp = ds.reduce((s, x) => s + comp(x), 0);
    const brandAlloc = d.assignments.filter((a) => a.creatorId === c.name && a.yearMonth === month).reduce((s, a) => s + a.quota * unitOf(a.brandId), 0);
    const sec = secByCreator(c.name);
    const cost = monthlyCost(c);
    return { name: c.name, prComp, brandAlloc, sec, fixed: cost, contrib: prComp + brandAlloc + sec - cost };
  }).filter((p) => p.prComp || p.brandAlloc || p.sec || p.fixed).sort((a, b) => cmpNameByCode(a.name, b.name));
  return (<>
    <div className="grid-kpi">
      <Kpi lab="① ah!channel PR" val={yen(ah)} /><Kpi lab={T("② 브랜드 월계약")} val={yen(brandRev)} />
      <Kpi lab={T("③ 개별 PR")} val={yen(cr)} /><Kpi lab={T("④ 2차 활용")} val={yen(secFees)} /><Kpi lab={T("총 매출")} val={yen(total)} /><Kpi lab={T("순이익 (−인건비)")} val={showFee ? yen(total - fixed) : "—"} />
    </div>
    <div className="sec-h"><h2>{T("크리에이터별 기여 손익")}</h2><span className="hint">{T("브랜드계약 배분 + PR 회사매출 − 월 보수")}</span></div>
    <div className="tablewrap"><table><thead><tr>
      <th>{T("크리에이터")}</th><th>{T("브랜드계약 배분")}</th><th>{T("PR 회사매출")}</th><th>{T("2차 활용")}</th><th>{T("월 보수")}</th><th>{T("기여이익")}</th>
    </tr></thead><tbody>
      {per.map((p) => (
        <tr key={p.name}><td><b>{withCode(p.name)}</b></td><td className="num">{yen(p.brandAlloc)}</td><td className="num">{yen(p.prComp)}</td>
          <td className="num">{p.sec ? yen(p.sec) : "—"}</td>
          <td className="num" style={{ color: "var(--muted)" }}>{showFee ? yen(p.fixed) : "—"}</td>
          <td className="num" style={{ fontWeight: 600, color: !showFee ? "var(--faint)" : p.contrib >= 0 ? "var(--accent-ink)" : "var(--critical)" }}>{showFee ? yen(p.contrib) : "—"}</td></tr>
      ))}
    </tbody></table></div>
  </>);
}

/* 배정 관리 (월 · 브랜드별 크리에이터 배분) */
// 2026-08부터 현재+6개월까지 자동 생성 (하드코딩 없이 매달 확장)
function genMonths(): string[] {
  const out: string[] = [];
  try {
    const cur = new Date(2026, 7, 1); // 2026-08
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth() + 6, 1);
    while (cur <= end) { out.push(cur.toLocaleDateString("sv-SE").slice(0, 7)); cur.setMonth(cur.getMonth() + 1); }
  } catch { /* fallback below */ }
  return out.length ? out : ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"];
}
const ASSIGN_MONTHS = genMonths();
// 현재 월 기본값 (범위 밖이면 최근접으로 클램프) — 매달 자동으로 이번 달로 세팅
function defaultMonth(): string {
  let m = ASSIGN_MONTHS[0];
  try { m = new Date().toLocaleDateString("sv-SE").slice(0, 7); } catch { }
  if (ASSIGN_MONTHS.includes(m)) return m;
  return m < ASSIGN_MONTHS[0] ? ASSIGN_MONTHS[0] : ASSIGN_MONTHS[ASSIGN_MONTHS.length - 1];
}
function AssignEditor({ d, month }: { d: Bundle; month: string }) {
  const [, setTick] = useState(0);
  // 브랜드 선택: 선택 월에 계약 중인 브랜드 + 그 달 배정이 있는 브랜드 (종료 브랜드는 목록 맨 아래 「종료된 브랜드도 표시」로)
  const asgBrands = new Set(d.assignments.filter((a) => a.yearMonth === month && a.quota > 0).map((a) => a.brandId));
  const firstActive = () => splitBrands(d.brands, month, asgBrands).active[0]?.name ?? d.brands[0]?.name ?? "abib";
  const [brand, setBrand] = useState(firstActive);
  useEffect(() => { // 월을 바꿨을 때 고른 브랜드가 그 달에 계약·배정이 없으면 첫 브랜드로
    const b = d.brands.find((x) => x.name === brand);
    if (b && !brandActiveIn(b, month) && !asgBrands.has(b.name)) setBrand(firstActive());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);
  const [saved, setSaved] = useState(false);
  const [sortBy, setSortBy] = useState<"code" | "name" | "assigned">("code");
  const [prods, setProds] = useState<BrandProduct[]>([]);
  const [pa, setPa] = useState<Record<string, number>>({}); // `${productId}|${creatorName}` → qty
  const codeNum = (c: Creator) => { const m = c.code?.match(/\d+/); return m ? +m[0] : Infinity; };
  const qOf = (name: string) => d.assignments.find((a) => a.brandId === brand && a.creatorId === name && a.yearMonth === month)?.quota ?? 0;
  // 선택 월 기준 숨김 규칙 (계약종료는 종료한 달까지 보임, 휴면은 숨김). 이 달 배정이 있는 CC는 숨김 대상이어도 남김
  const [showHidden, setShowHidden] = useState(false);
  const hasAsgThisMonth = (name: string) => d.assignments.some((a) => a.creatorId === name && a.yearMonth === month && a.quota > 0);
  const pool = d.creators.filter((c) => c.status === "active");
  const hiddenN = pool.filter((c) => isHiddenCreator(c, month) && !hasAsgThisMonth(c.name)).length;
  const actives = pool.filter((c) => showHidden || !isHiddenCreator(c, month) || hasAsgThisMonth(c.name)).sort((a, b) => {
    if (sortBy === "name") return a.name.localeCompare(b.name);
    if (sortBy === "assigned") return qOf(b.name) - qOf(a.name);
    return codeNum(a) - codeNum(b); // code
  });
  // 목표 수량: 월별 계약(contracts) 우선 → 없으면 브랜드 기본값(계약기간 내)
  const brandObj = d.brands.find((b) => b.name === brand);
  const inPeriod = (!brandObj?.contractStart || brandObj.contractStart <= month) && (!brandObj?.contractEnd || brandObj.contractEnd >= month);
  const monthContract = d.contracts.find((c) => c.brandId === brand && c.yearMonth === month);
  const target = monthContract?.quota ?? (inPeriod ? (brandObj?.monthlyQuota ?? 0) : 0);
  const totalFor = (name: string) => d.assignments.filter((a) => a.creatorId === name && a.yearMonth === month).reduce((s, a) => s + a.quota, 0);
  const capOf = (name: string) => d.creators.find((c) => c.name === name)?.monthlyQuota ?? 0;
  const sum = actives.reduce((s, c) => s + qOf(c.name), 0);
  // 브랜드 월별 PR 상품 + 상품별 배정 로드 (브랜드/월 변경 시)
  useEffect(() => { getBrandProducts(brand, month, d.brands).then(setProds).catch(() => setProds([])); }, [brand, month, d.brands]);
  useEffect(() => {
    getProductAssignments(brand, month, d.brands).then((rows) => {
      const map: Record<string, number> = {};
      for (const r of rows) map[`${r.productId}|${r.creatorName}`] = r.qty;
      setPa(map);
    }).catch(() => setPa({}));
  }, [brand, month, d.brands]);
  const paKey = (pid: string, name: string) => `${pid}|${name}`;
  function setProdQty(pid: string, name: string, qty: number) {
    setPa((m) => { const n = { ...m }; if (qty > 0) n[paKey(pid, name)] = qty; else delete n[paKey(pid, name)]; return n; });
    setProductAssignment(pid, name, qty, d.creators).catch((e) => console.warn(e.message));
  }
  const prodTotalFor = (name: string) => prods.reduce((s, p) => s + (pa[paKey(p.id, name)] ?? 0), 0);
  const prodRowTotal = (pid: string) => actives.reduce((s, c) => s + (pa[paKey(pid, c.name)] ?? 0), 0);
  // 배정 수량만큼 제작 일정(계획 콘텐츠) 자동 생성 — 이미 있는 만큼은 건너뜀
  // 지금 종료·휴면인 CC의 카드는 과거 달이라도 만들지 않음 (기존 카드는 그대로)
  async function generateSchedule() {
    let created = 0;
    const skipped = new Set<string>();
    const targets = actives.filter((c) => { const ok = canCreateCard(d.creators, c.name, month); if (!ok && qOf(c.name) > 0) skipped.add(c.name); return ok; });
    try {
      if (prods.length) {
        for (const p of prods) for (const c of targets) {
          const qty = pa[paKey(p.id, c.name)] ?? 0;
          const existing = d.contents.filter((x) => x.creatorName === c.name && (x.brandName === brand || x.brandId === brand) && x.product === p.name && x.status !== "canceled" && contentMonth(x) === month).length;
          for (let i = existing; i < qty; i++) { const nc = await createPlannedContent(brand, c.name, p.name, d.brands, d.creators, month); d.contents.push(nc); created++; }
        }
      } else {
        for (const c of targets) {
          const qty = qOf(c.name);
          const label = `${brand} ${T("콘텐츠")}`;
          const existing = d.contents.filter((x) => x.creatorName === c.name && (x.brandName === brand || x.brandId === brand) && x.status !== "canceled" && contentMonth(x) === month).length;
          for (let i = existing; i < qty; i++) { const nc = await createPlannedContent(brand, c.name, label, d.brands, d.creators, month); d.contents.push(nc); created++; }
        }
      }
      setTick((t) => t + 1);
      const skipNote = skipped.size ? `\n${T("제외")}: ${[...skipped].map((n) => `${n}${hiddenSuffix(d.creators.find((c) => c.name === n))}`).join(", ")}` : "";
      alert((created ? `${created}${T("건의 제작 일정을 생성했습니다.")}` : T("이미 최신 상태입니다.")) + skipNote);
    } catch (e) { alert(T("생성 실패: ") + (e as Error).message); }
  }
  function set(name: string, delta: number) {
    const a = d.assignments.find((x) => x.brandId === brand && x.creatorId === name && x.yearMonth === month);
    let finalQ = 0;
    if (a) { a.quota = Math.max(0, a.quota + delta); finalQ = a.quota; if (!a.quota) d.assignments.splice(d.assignments.indexOf(a), 1); }
    else if (delta > 0) { finalQ = delta; d.assignments.push({ id: `${brand}|${name}`, brandId: brand, creatorId: name, yearMonth: month, quota: delta }); }
    setTick((t) => t + 1);
    setAssignment(brand, name, month, finalQ, d.brands, d.creators).catch((e) => console.warn(e.message));
  }
  // 지난달 배정 복사 — 매월 수작업 절감. 이 달에 계약이 없거나 휴면인 CC는 복사하지 않음
  async function copyLastMonth() {
    const [y, m] = month.split("-").map(Number);
    const prev = new Date(y, m - 2, 1).toLocaleDateString("sv-SE").slice(0, 7);
    const prevAsg = d.assignments.filter((a) => a.brandId === brand && a.yearMonth === prev);
    if (!prevAsg.length) { alert(`${prev} ${T("배정이 없습니다.")}`); return; }
    const { copy, excluded } = planCopyLastMonth(prevAsg, d.creators, month);
    const exNote = excluded.length ? `\n${T("제외")}: ${excluded.map((e) => `${e.name}(${T(e.reason)})`).join(", ")}` : "";
    if (!copy.length) { alert(`${prev} ${T("배정")} ${prevAsg.length}${T("건 모두 복사 대상이 아닙니다.")}${exNote}`); return; }
    if (!confirm(`${prev} ${T("배정")} ${copy.length}${T("건을")} ${month}${T("로 복사할까요?")}${exNote}`)) return;
    try {
      for (const a of copy) {
        const ex = d.assignments.find((x) => x.brandId === brand && x.creatorId === a.creatorId && x.yearMonth === month);
        if (ex) ex.quota = a.quota; else d.assignments.push({ id: `${brand}|${a.creatorId}|${month}`, brandId: brand, creatorId: a.creatorId, yearMonth: month, quota: a.quota });
        await setAssignment(brand, a.creatorId, month, a.quota, d.brands, d.creators);
      }
      setTick((t) => t + 1); setSaved(true); setTimeout(() => setSaved(false), 1600);
    } catch (e) { alert(T("복사 실패: ") + (e as Error).message); }
  }
  // 배정 저장(전체 재적용) — 실제 반영 확인용. 숨김 대상 CC는 이미 배정이 있는 것만 다시 저장 (새로 0건을 쓰지 않음)
  async function saveAll() {
    try {
      for (const c of actives) if (!isHiddenCreator(c, month) || qOf(c.name) > 0) await setAssignment(brand, c.name, month, qOf(c.name), d.brands, d.creators);
      setSaved(true); setTimeout(() => setSaved(false), 1600);
    } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
  }
  const diff = sum - target;
  return (<>
    <div className="filterbar">
      <BrandSelect brands={d.brands.length ? d.brands : ALL_BRANDS.map((n) => ({ name: n }))} month={month} keep={asgBrands} value={brand} onChange={setBrand} />
      <span className="num" style={{ alignSelf: "center", color: "var(--faint)", fontSize: 12.5 }}>{month.slice(0, 4)}. {+month.slice(5)}{T("월")}</span>
      <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
        <option value="code">{T("번호순")}</option>
        <option value="name">{T("이름순")}</option>
        <option value="assigned">{T("배정 많은순")}</option>
      </select>
      <HiddenToggle n={hiddenN} on={showHidden} onChange={setShowHidden} style={{ alignSelf: "center" }} />
      <button className="btn" style={{ marginLeft: "auto" }} onClick={copyLastMonth} title={T("지난달 배정을 이번 달로 복사")}>{T("지난달 복사")}</button>
      <button className="btn" style={{ minWidth: 88 }} onClick={saveAll}>{saved ? "✓ " + T("저장됨") : T("배정 저장")}</button>
      <button className="btn acc" onClick={generateSchedule}>{T("제작 일정 생성")}</button>
    </div>
    <div className={`assign-target ${diff === 0 ? "ok" : "over"}`}>
      <b>{brand}</b> · {month.slice(0, 4)}{T("년")} {+month.slice(5)}{T("월 계약")} <b>{target}</b>{T("건")} · {T("배정 합계")} <b>{sum}</b>{T("건")} — {diff === 0 ? T("계약과 일치") : diff > 0 ? `${diff}${T("건 초과")}` : `${-diff}${T("건 미배정")}`}
    </div>
    {(() => {
      // 이 달 전체 매칭 이상 감지 (계약과 어긋난 브랜드·크리에이터)
      const alerts: { level: "warning" | "critical"; t: string; s: string }[] = [];
      for (const b of d.brands) {
        const mc = d.contracts.find((c) => c.brandId === b.name && c.yearMonth === month);
        const inP = (!b.contractStart || b.contractStart <= month) && (!b.contractEnd || b.contractEnd >= month);
        const q = mc?.quota ?? (inP ? b.monthlyQuota : null);
        if (q == null) continue;
        const assigned = d.assignments.filter((a) => a.brandId === b.name && a.yearMonth === month).reduce((s, a) => s + a.quota, 0);
        if (assigned < q) alerts.push({ level: "warning", t: `${b.name} — ${T("배정")} ${assigned}/${q}`, s: `${q - assigned}${T("건 미배정")}` });
        else if (assigned > q) alerts.push({ level: "critical", t: `${b.name} — ${T("배정")} ${assigned}/${q}`, s: `${T("계약 수량")} ${assigned - q}${T("건 초과")}` });
      }
      for (const c of actives) {
        const cap = c.monthlyQuota; const tot = totalFor(c.name);
        if (cap && tot > cap) alerts.push({ level: "critical", t: `${withCode(c.name)} — ${T("월 배정")} ${tot}/${cap}`, s: `${T("계약 수량")} ${tot - cap}${T("건 초과")}` });
      }
      if (!alerts.length) return null;
      const color = { warning: "var(--warning)", critical: "var(--critical)" };
      return <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--muted)" }}>⚠ {T("계약과 어긋난 매칭")} ({alerts.length})</div>
        {alerts.map((a, i) => <div key={i} style={{ display: "flex", gap: 8, alignItems: "center", padding: "7px 10px", borderRadius: 8, background: "var(--surface-2)", borderLeft: `3px solid ${color[a.level]}`, fontSize: 12.5 }}>
          <b>{a.t}</b><span style={{ color: "var(--faint)" }}>· {a.s}</span></div>)}
      </div>;
    })()}
    {prods.length > 0 && <div className="callout" style={{ background: "var(--surface-2)", marginBottom: 12 }}><div style={{ width: "100%" }}>
      <div className="t" style={{ fontSize: 12 }}>{T("이 달")} {brand} PR {T("상품")} {prods.length}{T("개")}</div>
      <div className="s" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
        {prods.map((p) => p.url
          ? <a key={p.id} href={p.url} target="_blank" rel="noopener" className="chip" style={{ textDecoration: "none" }}>{p.name} ↗</a>
          : <span key={p.id} className="chip">{p.name}</span>)}
      </div></div></div>}
    <div className="tablewrap"><table><thead><tr><th>{T("크리에이터")}</th><th>{brand} {T("배정")}</th><th>{T("완료")}</th><th>{T("월 총배정/계약수량")}</th></tr></thead><tbody>
      {actives.map((c) => {
        const q = qOf(c.name); const tot = totalFor(c.name); const cap = capOf(c.name);
        const done = d.contents.filter((ct) => ct.brandId === brand && ct.creatorName === c.name && ct.status === "uploaded" && monthOf(ct) === month).length;
        const over = tot > cap;
        const blocked = noNewWorkReason(c, month); // 종료·휴면: 새 배정(+)은 막고 줄이기(−)만 허용
        return (<tr key={c.id} style={isHiddenCreator(c, month) ? { opacity: 0.6 } : undefined}><td><b>{withCode(c.name)}</b>{isHiddenCreator(c, month) && <span style={{ marginLeft: 6 }}><CreatorStateBadge c={c} small /></span>}</td>
          <td><span className="qstep">
            <button onClick={() => set(c.name, -1)}>−</button>
            <input value={q} readOnly />
            <button onClick={() => set(c.name, 1)} disabled={!!blocked} title={blocked ? T(blocked) : undefined}>+</button>
          </span></td>
          <td className="num">{done}</td>
          <td className="num" style={{ color: over ? "var(--critical)" : "var(--muted)", fontWeight: over ? 600 : 400 }}>{tot}/{cap || "—"}{over ? " ⚠" : ""}</td></tr>);
      })}
    </tbody></table></div>

    {prods.length > 0 && <>
      <div className="sec-h"><h2>{T("상품별 배정")}</h2><span className="hint">{T("상품 × 크리에이터 콘텐츠 수량")}</span></div>
      <div className="tablewrap"><table><thead><tr>
        <th style={{ minWidth: 160 }}>{T("상품 \\ 크리에이터")}</th>
        {actives.map((c) => <th key={c.id} style={{ textAlign: "center" }}>{creatorCode(c.name) ?? c.name}</th>)}
        <th style={{ textAlign: "center" }}>{T("합계")}</th>
      </tr></thead><tbody>
        {prods.map((p) => (
          <tr key={p.id}>
            <td>{p.url ? <a href={p.url} target="_blank" rel="noopener" style={{ color: "var(--accent-ink)" }}>{p.name}</a> : <b>{p.name}</b>}</td>
            {actives.map((c) => {
              const v = pa[paKey(p.id, c.name)] ?? 0;
              return <td key={c.id} style={{ textAlign: "center" }}>
                <input className="rate-in" style={{ width: 46, textAlign: "center", background: v ? "var(--accent-weak)" : undefined }} type="number" min={0} disabled={!v && !!noNewWorkReason(c, month)}
                  value={v || ""} onChange={(e) => setProdQty(p.id, c.name, Math.max(0, +e.target.value || 0))} />
              </td>;
            })}
            <td className="num" style={{ textAlign: "center", fontWeight: 600 }}>{prodRowTotal(p.id)}</td>
          </tr>
        ))}
        <tr style={{ borderTop: "2px solid var(--border-strong)" }}>
          <td style={{ fontWeight: 600, color: "var(--muted)" }}>{T("크리에이터 합계")}</td>
          {actives.map((c) => <td key={c.id} className="num" style={{ textAlign: "center", fontWeight: 600 }}>{prodTotalFor(c.name)}</td>)}
          <td className="num" style={{ textAlign: "center", fontWeight: 700 }}>{prods.reduce((s, p) => s + prodRowTotal(p.id), 0)}</td>
        </tr>
      </tbody></table></div>
      <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 8 }}>{T("상품별로 크리에이터가 만들 콘텐츠 수량을 입력하세요. 셀에 숫자를 넣으면 자동 저장됩니다.")}</div>
    </>}
  </>);
}

/* 제작 일정 (기획/촬영/편집/업로드) — 관리자/크리에이터 편집, 브랜드 열람 */
const SCHED_STAGES: { k: string; label: string }[] = [
  { k: "plan", label: "기획" }, { k: "shoot", label: "촬영" }, { k: "edit", label: "편집" }, { k: "upload", label: "업로드" },
];
// 오늘(로컬) YYYY-MM-DD — 지연 판정용
function localToday(): string {
  try { return new Date().toLocaleDateString("sv-SE"); } catch { return "9999-12-31"; }
}

/* ── 휴대폰(860px 이하) 카드형 제작 일정 공용 부품 — PC 표에는 쓰지 않음. 저장 로직은 각 화면의 기존 함수를 그대로 받아 씀 ── */
const schedMD = (s?: string | null) => (s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}` : "");
const schedDayDiff = (a: string, b: string) => Math.round((Date.parse(a.slice(0, 10) + "T00:00:00") - Date.parse(b.slice(0, 10) + "T00:00:00")) / 86400000);
const openDatePicker = (e: React.MouseEvent<HTMLInputElement>) => { try { (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.(); } catch { /* noop */ } };
// ② 다음에 할 일 한 줄 (지연이면 빨간색, 샘플 미수령 지연이면 주황색)
function SchedNextLine({ sched, uploaded, sampleWaiting }: { sched: ContentSched; uploaded: boolean; sampleWaiting?: boolean }) {
  const today = localToday();
  const get = (k: string) => (sched[k as keyof ContentSched] ?? "").slice(0, 10);
  const up = get("upload");
  let text: string; let color = "var(--ink)";
  if (uploaded) { text = `✓ ${T("업로드 완료")}${up ? " · " + schedMD(up) : ""}`; color = "#3fb984"; }
  else if (up && up < today) {
    if (sampleWaiting) { text = `📦 ${T("샘플 미수령으로 지연")} · ${T("업로드")} ${schedMD(up)}`; color = "#d98a4a"; }
    else { text = `${T("지연:")} ${T("업로드")} · ${schedMD(up)} (${schedDayDiff(today, up)}${T("일 지남")})`; color = "var(--critical)"; }
  } else {
    const nx = SCHED_STAGES.find((s) => { const v = get(s.k); return !!v && v >= today; });
    if (nx) { const v = get(nx.k); const n = schedDayDiff(v, today); text = `${T("다음:")} ${T(nx.label)} · ${schedMD(v)} (${n === 0 ? T("오늘") : "D-" + n})`; }
    else {
      const empty = SCHED_STAGES.find((s) => !get(s.k));
      if (!SCHED_STAGES.some((s) => get(s.k)) || !empty) { text = T("일정 미정"); color = "var(--faint)"; }
      else text = `${T("다음:")} ${T(empty.label)} · ${T("날짜 미정")}`;
    }
  }
  return <div className="sc-next" style={{ color }}>{text}</div>;
}
// ③ 날짜 4개 2칸×2줄 (기획·촬영 / 편집·업로드). onChange가 없으면 보기 전용
function SchedDates({ sched, onChange }: { sched: ContentSched; onChange?: (k: string, v: string) => void }) {
  return (<div className="sc-dates">
    {SCHED_STAGES.map((s) => {
      const v = sched[s.k as keyof ContentSched] ?? "";
      return (<div key={s.k} className="sc-date">
        <span className="sc-lab">{T(s.label)}</span>
        {onChange ? <input type="date" className="sc-in" value={v} onClick={openDatePicker} onChange={(e) => onChange(s.k, e.target.value)} aria-label={T(s.label)} />
          : <span className="num" style={{ fontSize: 14, fontWeight: 600, color: v ? "var(--ink)" : "var(--faint)" }}>{v || "—"}</span>}
      </div>);
    })}
  </div>);
}
// 카드 1장. 업로드 끝난 콘텐츠는 처음에 한 줄로 접혀 있고 누르면 펼쳐짐
function SchedCard({ title, uploaded, uploadDate, children }: { title: string; uploaded: boolean; uploadDate?: string; children: React.ReactNode }) {
  const [folded, setFolded] = useState(uploaded);
  if (folded) return (
    <button type="button" className="sc-fold" onClick={() => setFolded(false)} aria-expanded={false}>
      <span style={{ color: "#3fb984", fontWeight: 800 }}>✓</span>
      <span className="sc-title">{title}</span>
      {uploadDate && <span className="num" style={{ fontSize: 12.5, color: "var(--muted)", flex: "none" }}>{schedMD(uploadDate)}</span>}
      <span style={{ color: "var(--muted)", flex: "none" }}>▾</span>
    </button>);
  return (<div className="sc-card">
    {uploaded && <button type="button" className="sc-foldbtn" onClick={() => setFolded(true)} aria-expanded={true}>▴ {T("접기")}</button>}
    {children}
  </div>);
}

/* 공통: 업로드 영상 보기 + 인게이지먼트 확인 (관리자/브랜드/크리에이터 공용) */
function ContentActions({ c }: { c?: Content | null }) {
  const [open, setOpen] = useState(false);
  if (!c) return <span style={{ color: "var(--faint)", fontSize: 12 }}>—</span>;
  const hasMetrics = (c.views ?? 0) > 0 || (c.likes ?? 0) > 0 || (c.comments ?? 0) > 0;
  if (!c.permalink && !hasMetrics) return <span style={{ color: "var(--faint)", fontSize: 12 }}>—</span>;
  const link = canonicalIgUrl(c.permalink); // 공유토큰 제거 → 관리자·브랜드가 크리에이터가 올린 그 게시물을 그대로 봄
  const rate = engRate(c);
  const cells: [string, number][] = [["조회수", c.views], ["도달", c.reach], ["좋아요", c.likes], ["댓글", c.comments], ["저장", c.saves], ["공유", c.shares]];
  return (<span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
    {c.permalink && <a className="btn sm" href={link} target="_blank" rel="noreferrer" style={{ padding: "4px 9px", fontSize: 11.5 }}>▶ {T("영상")}</a>}
    {hasMetrics ? <button className="btn sm" style={{ padding: "4px 9px", fontSize: 11.5 }} onClick={() => setOpen(true)}>📊 {rate}%</button>
      : c.permalink ? <span style={{ fontSize: 11, color: "var(--faint)" }} title={T("Instagram 연동·동기화 후 지표가 표시됩니다.")}>{T("지표 대기")}</span> : null}
    {open && <Modal title={T("인게이지먼트")} width={440} onClose={() => setOpen(false)}>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", marginBottom: 14 }}>
        {c.thumbnailUrl ? <img src={c.thumbnailUrl} alt="" style={{ width: 72, height: 96, objectFit: "cover", borderRadius: 8, flexShrink: 0 }} /> : null}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 14 }}>{contentLabel(c, [c])}{c.manualMetrics && <span className="pill p-plan" style={{ marginLeft: 6 }}>{T("직접 입력")}</span>}</div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{withCode(c.creatorName)}{c.brandName ? ` · ${c.brandName}` : ""}</div>
          {c.permalink && <a className="btn sm" href={link} target="_blank" rel="noreferrer" style={{ marginTop: 8, display: "inline-block" }}>▶ {T("영상 열기")}</a>}
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 8 }}>
        {cells.map(([lab, v]) => (
          <div key={lab} style={{ background: "var(--surface-2)", borderRadius: 9, padding: "9px 10px" }}>
            <div style={{ fontSize: 10.5, color: "var(--muted)" }}>{T(lab)}</div>
            <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>{fmt(v ?? 0)}</div>
          </div>
        ))}
        <div style={{ background: "color-mix(in srgb,var(--accent) 14%,transparent)", borderRadius: 9, padding: "9px 10px" }}>
          <div style={{ fontSize: 10.5, color: "var(--accent)" }}>{T("참여율")}</div>
          <div className="num" style={{ fontSize: 15, fontWeight: 700, color: "var(--accent)" }}>{rate}%</div>
        </div>
      </div>
    </Modal>}
  </span>);
}
// 통합 제작 보드 행 (전략 브랜드 콘텐츠 + 외부 PR 안건)
interface ProdRow {
  key: string; type: "brand" | "pr"; creatorName: string; label: string; target: string;
  sched: ContentSched; uploaded: boolean; permalink?: string | null; stepLabel?: string;
  month: string | null; content?: Content; deal?: Deal;
}
// CSV 한 줄 파싱 (따옴표·콤마 처리)
function parseCsvLine(line: string): string[] {
  const out: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else { if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; }
  }
  out.push(cur); return out;
}

/* REQ-015: 배송정보(택배사·송장번호) 일괄 등록 — 템플릿 CSV 다운로드 → 채워서 업로드 */
function ShipImport({ rows, onApplied }: { rows: ProdRow[]; onApplied: () => void }) {
  const [busy, setBusy] = useState(false);
  const targets = rows.filter((r) => r.type === "brand" && r.content);
  function downloadTemplate() {
    const header = ["content_id", "크리에이터", "콘텐츠", "택배사", "송장번호"];
    const body = targets.map((r) => [r.content!.id, r.creatorName, r.label, r.content!.sampleCourier ?? "", r.content!.sampleTracking ?? ""]);
    const csv = [header, ...body].map((cols) => cols.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = `배송정보_일괄등록_템플릿.csv`; document.body.appendChild(a); a.click(); a.remove();
  }
  async function onFile(f: File) {
    setBusy(true);
    try {
      const text = (await f.text()).replace(/^﻿/, "");
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      const parsed: { contentId: string; courier: string; tracking: string }[] = [];
      for (let i = 1; i < lines.length; i++) { // 1행=헤더
        const c = parseCsvLine(lines[i]);
        const id = (c[0] ?? "").trim(); if (!id) continue;
        parsed.push({ contentId: id, courier: (c[3] ?? "").trim(), tracking: (c[4] ?? "").trim() });
      }
      if (!parsed.length) { alert(T("등록할 배송정보가 없어요. 템플릿의 택배사·송장번호를 채워주세요.")); setBusy(false); return; }
      const res = await bulkShip(parsed);
      // 로컬 반영
      const byId = new Map(targets.map((r) => [r.content!.id, r.content!]));
      for (const p of parsed) { const ct = byId.get(p.contentId); if (ct && (p.courier || p.tracking)) { ct.sampleReceived = true; if (p.courier) ct.sampleCourier = p.courier; if (p.tracking) ct.sampleTracking = p.tracking; } }
      onApplied();
      alert(`${T("배송정보 반영 완료")}: ${res.updated}${T("건")}${res.skipped ? ` · ${T("건너뜀")} ${res.skipped}` : ""}`);
    } catch (e) { alert(T("일괄 등록 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (
    <span style={{ display: "inline-flex", gap: 6 }}>
      <button className="btn sm" onClick={downloadTemplate}>⬇ {T("배송 템플릿")}</button>
      <label className="btn sm acc" style={{ cursor: "pointer" }}>{busy ? T("등록 중…") : "📦 " + T("배송정보 일괄등록")}
        <input type="file" accept=".csv" style={{ display: "none" }} disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.currentTarget.value = ""; }} /></label>
    </span>
  );
}

// 제작 일정 표(PC): 평소엔 「12/9」 글자, 누르면 그 자리에서 날짜 입력이 열림 (투명 날짜칸을 글자 위에 겹침)
function TapDate({ value, label, onChange }: { value?: string | null; label: string; onChange?: (v: string) => void }) {
  const txt = value ? `${+value.slice(5, 7)}/${+value.slice(8, 10)}` : "—";
  const cls = `sb-date num${value ? "" : " empty"}`;
  if (!onChange) return <span className={cls} title={value ?? undefined}>{txt}</span>;
  return <label className={`sb-tap ${cls}`} title={value ?? label}>{txt}
    <input type="date" value={value ?? ""} aria-label={label}
      onClick={(e) => { try { (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.(); } catch { /* noop */ } }}
      onChange={(e) => onChange(e.target.value)} />
  </label>;
}
function ScheduleEditor({ d, creatorName, brandName, readonly, includeDeals, month }: { d: Bundle; creatorName?: string; brandName?: string; readonly?: boolean; includeDeals?: boolean; month?: string }) {
  const [, setTick] = useState(0);
  const [fBrand, setFBrand] = useState(""); const [fCreator, setFCreator] = useState("");
  const [fType, setFType] = useState<"" | "brand" | "pr">(""); const [fStatus, setFStatus] = useState<"" | "up" | "plan">("");
  const [schedView, setSchedView] = useState<"board" | "calendar">("board"); // REQ-018: 보드/캘린더 전환
  const mobile = useIsMobile(); // 휴대폰 폭이면 표 대신 카드 (PC는 표 그대로)
  // 표 머리글 고정(sticky) 위치 = 윗줄(topbar) 높이 바로 아래
  useEffect(() => {
    const set = () => { const tb = document.querySelector<HTMLElement>(".topbar"); document.documentElement.style.setProperty("--tb-h", `${tb?.offsetHeight ?? 0}px`); };
    set(); window.addEventListener("resize", set); return () => window.removeEventListener("resize", set);
  }, []);
  const groupByCreator = !creatorName;
  const today = localToday();
  const curMonth = today.slice(0, 7);
  const [fMonth, setFMonth] = useState(month ?? (ASSIGN_MONTHS.includes(curMonth) ? curMonth : ASSIGN_MONTHS[0]));
  const monthOpts = Array.from(new Set([...ASSIGN_MONTHS, ...(month ? [month] : []), curMonth])).sort();
  const byId = new Map(d.contents.map((c) => [c.id, c]));

  // 1) 전략 브랜드 콘텐츠 (kind=pr)
  const rows: ProdRow[] = [];
  for (const c of d.contents) {
    if (c.kind !== "pr" || c.status === "canceled") continue;
    if (creatorName && c.creatorName !== creatorName) continue;
    if (brandName && !(c.brandName === brandName || c.brandId === brandName)) continue;
    rows.push({ key: c.id, type: "brand", creatorName: c.creatorName, label: contentLabel(c, d.contents), target: c.brandName ?? "", sched: c.sched, uploaded: c.status === "uploaded", permalink: c.permalink, month: contentMonth(c), content: c });
  }
  // 2) 외부 PR 안건 (deals) — 관리자·크리에이터 화면만 (브랜드에는 미노출)
  if (includeDeals) {
    for (const dl of d.deals) {
      if (dl.droppedAt) continue; // 見送り/드랍 안건은 일정에서 제외
      if (creatorName && dl.creatorName !== creatorName) continue;
      const linked = dl.contentId ? byId.get(dl.contentId) : undefined;
      const up = !!(dl.contentId) || (dl.step >= 5 && !!dl.uploadDate);
      const sched: ContentSched = { ...(dl.sched ?? {}) };
      if (!sched.upload && dl.uploadDate) sched.upload = dl.uploadDate;
      const dm = (dl.uploadDate || dl.dueDate || sched.upload || "").slice(0, 7) || null;
      rows.push({ key: "deal-" + dl.id, type: "pr", creatorName: dl.creatorName, label: dl.title, target: dl.client, sched, uploaded: up, permalink: linked?.permalink ?? null, stepLabel: DEAL_STEPS[dl.step], month: dm, content: linked, deal: dl });
    }
  }
  // 필터 — 선택 월에 귀속된 항목만 (귀속 월 없는 항목은 '전체 기간'에서만)
  const items = rows.filter((r) =>
    (!fMonth || r.month === fMonth)
    && (!fBrand || r.target === fBrand) && (!fCreator || r.creatorName === fCreator)
    && (!fType || r.type === fType) && (!fStatus || (fStatus === "up" ? r.uploaded : !r.uploaded))
  ).sort((a, b) => {
    if (groupByCreator) { const cc = cmpNameByCode(a.creatorName, b.creatorName); if (cc) return cc; }
    if (a.type !== b.type) return a.type === "brand" ? -1 : 1;
    return (a.sched.upload ?? "9999").localeCompare(b.sched.upload ?? "9999");
  });
  // 요약
  const total = items.length, done = items.filter((r) => r.uploaded).length;
  const delayedRows = items.filter((r) => !r.uploaded && r.sched.upload && r.sched.upload < today);
  const delayed = delayedRows.length;
  // 샘플 미수령으로 인한 지연(브랜드 사유, 관리자·CC가 '미수령' 지정) — CC 책임 지연과 구분
  const delayedSample = delayedRows.filter((r) => r.content?.sampleStatus === "waiting").length;
  const delayedCC = delayed - delayedSample;
  const colSpan = 2 + SCHED_STAGES.length + 2 + (readonly ? 0 : 1);

  // 전략 브랜드 진행 현황 (배정 수량 대비) — 선택 월 기준, 일정 없어도 배정 물량 전체 노출
  const showBrandProg = fType !== "pr" && !!fMonth;
  const brandProg = showBrandProg ? d.brands
    .filter((b) => (!brandName || b.name === brandName || b.id === brandName) && (!fBrand || b.name === fBrand))
    .map((b) => {
      const inP = (!b.contractStart || b.contractStart <= fMonth) && (!b.contractEnd || b.contractEnd >= fMonth);
      const asgQ = d.assignments.filter((a) => a.brandId === b.name && a.yearMonth === fMonth).reduce((s, a) => s + a.quota, 0);
      const mc = d.contracts.find((c) => c.brandId === b.name && c.yearMonth === fMonth);
      const quota = asgQ || mc?.quota || (inP ? (b.monthlyQuota ?? 0) : 0);
      const mine = d.contents.filter((c) => c.kind === "pr" && c.status !== "canceled" && (c.brandName === b.name || c.brandId === b.name) && contentMonth(c) === fMonth);
      const created = mine.length, uploaded = mine.filter((c) => c.status === "uploaded").length;
      // 부족 건수: 종료·휴면 CC 배정 몫(카드를 만들지 않는 분)은 뺀다. gen = 「일정 등록」으로 실제 만들어지는 수
      const asgs = d.assignments.filter((a) => a.brandId === b.name && a.yearMonth === fMonth);
      const sf = cardShortfall(asgs, (n) => mine.filter((x) => x.creatorName === n).length, d.creators, fMonth);
      return { b, asgQ, quota, created, uploaded, inprog: created - uploaded, missing: Math.max(0, quota - created - sf.blocked), gen: sf.gen };
    })
    // 그 달 배정 0 + 콘텐츠 0 인 브랜드는 숨김
    .filter((x) => x.asgQ > 0 || x.created > 0)
    .sort((a, b) => (a.b.code ?? a.b.name).localeCompare(b.b.code ?? b.b.name)) : [];
  // 배정 대비 부족분(미생성) 계획 콘텐츠 생성
  async function genMissing(bn: string) {
    let created = 0;
    try {
      const asgs = d.assignments.filter((a) => a.brandId === bn && a.yearMonth === fMonth);
      for (const a of asgs) {
        if (!canCreateCard(d.creators, a.creatorId, fMonth)) continue; // 지금 종료·휴면인 CC는 과거 달이라도 만들지 않음
        const existing = d.contents.filter((x) => x.creatorName === a.creatorId && (x.brandName === bn || x.brandId === bn) && x.status !== "canceled" && contentMonth(x) === fMonth).length;
        for (let i = existing; i < a.quota; i++) { const nc = await createPlannedContent(bn, a.creatorId, `${bn} ${T("콘텐츠")}`, d.brands, d.creators, fMonth); d.contents.push(nc); created++; }
      }
      setTick((t) => t + 1);
      alert(created ? `${created}${T("건의 제작 일정을 생성했습니다.")}` : T("이미 최신 상태입니다."));
    } catch (e) { alert(T("생성 실패: ") + (e as Error).message); }
  }

  function setDate(r: ProdRow, stage: string, val: string) {
    const s = { ...r.sched, [stage]: val }; r.sched = s;
    if (r.type === "brand" && r.content) {
      r.content.sched = s; if (stage === "upload") r.content.plannedDate = val;
      r.content.publishedAt = r.content.status === "uploaded" ? (s.upload || localToday()) : null;
      updateContentSchedule(r.content.id, s as Record<string, string>, r.content.status).catch(() => { });
    } else if (r.deal) {
      r.deal.sched = s; if (stage === "upload") r.deal.uploadDate = val;
      updateDealSchedule(r.deal.id, s as Record<string, string>).catch(() => { });
    }
    setTick((t) => t + 1);
  }
  function setStatus(r: ProdRow, st: string) {
    if (r.type !== "brand" || !r.content) return;
    r.content.status = st as Content["status"]; r.uploaded = st === "uploaded";
    r.content.publishedAt = st === "uploaded" ? (r.content.sched.upload || localToday()) : null;
    setTick((t) => t + 1);
    updateContentSchedule(r.content.id, r.content.sched as Record<string, string>, st).catch(() => { });
  }
  // 샘플 상태 지정(관리자·CC 공통): received(수령완료) / waiting(미수령) / "" (미지정)
  function setSampleStatus(r: ProdRow, v: "" | "received" | "waiting") {
    if (!r.content) return;
    r.content.sampleStatus = v || null; r.content.sampleReceived = v === "received";
    setTick((t) => t + 1);
    patchContentFields(r.content.id, { sample_status: v || null, sample_received: v === "received" }).catch(() => { });
  }
  async function del(r: ProdRow) {
    if (!r.content || r.type !== "brand") return;
    if (!confirm(`'${r.label}' ${T("일정을 삭제할까요?")}`)) return;
    try { await deleteContent(r.content.id); const i = d.contents.indexOf(r.content); if (i >= 0) d.contents.splice(i, 1); setTick((t) => t + 1); }
    catch (e) { alert(T("삭제 실패: ") + (e as Error).message); }
  }
  return (<>
    <OrientBanner month={fMonth || curMonth} brandName={brandName} />
    {/* 요약 */}
    <div className="grid-kpi" style={{ marginBottom: 14 }}>
      <Kpi lab={T("총 제작")} val={total} unit={T("건")} />
      <Kpi lab={T("업로드 완료")} val={done} unit={T("건")} />
      <Kpi lab={T("진행중")} val={total - done} unit={T("건")} />
      <Kpi lab={T("지연(CC)")} val={delayedCC} unit={T("건")} dir={delayedCC ? "down" : undefined} />
      <Kpi lab={T("샘플 미수령 지연")} val={delayedSample} unit={T("건")} />
    </div>
    {/* 필터 */}
    <div className="filterbar">
      <select value={fMonth} onChange={(e) => setFMonth(e.target.value)}>{monthOpts.map((m) => <option key={m} value={m}>{m.slice(0, 4)}. {+m.slice(5)}{T("월")}</option>)}<option value="">{T("전체 기간")}</option></select>
      {includeDeals && <select value={fType} onChange={(e) => setFType(e.target.value as "" | "brand" | "pr")}><option value="">{T("전체 유형")}</option><option value="brand">{T("전략 브랜드")}</option><option value="pr">{T("외부 PR")}</option></select>}
      {!brandName && (() => {
        // 일정에 나오는 브랜드만 후보. 선택 월에 계약 중이거나 그 달 일정이 있는 브랜드만 보이고, 종료 브랜드는 맨 아래 「종료된 브랜드도 표시」로
        const names = Array.from(new Set(rows.filter((r) => r.type === "brand").map((r) => r.target).filter(Boolean)));
        const opts = names.map((n) => d.brands.find((b) => b.name === n) ?? { name: n });
        const keep = new Set(rows.filter((r) => r.type === "brand" && r.month === fMonth).map((r) => r.target));
        return <BrandSelect brands={opts} month={fMonth} keep={keep} allLabel={T("전체 브랜드")} value={fBrand} onChange={setFBrand} />;
      })()}
      {!creatorName && <select value={fCreator} onChange={(e) => setFCreator(e.target.value)}><option value="">{T("전체 크리에이터")}</option>{[...d.creators].filter((c) => inContractMonth(c, fMonth) || c.name === fCreator).sort(cmpCreatorByCode).map((c) => <option key={c.id} value={c.name}>{withCode(c.name)}</option>)}</select>}
      <select value={fStatus} onChange={(e) => setFStatus(e.target.value as "" | "up" | "plan")}><option value="">{T("전체 상태")}</option><option value="plan">{T("진행중")}</option><option value="up">{T("업로드")}</option></select>
      <span className="count">{items.length}{T("건")}</span>
      <span className="subtabs" style={{ margin: 0, border: 0, marginLeft: "auto" }}>
        <button className={schedView === "board" ? "active" : ""} onClick={() => setSchedView("board")}>{T("보드")}</button>
        <button className={schedView === "calendar" ? "active" : ""} onClick={() => setSchedView("calendar")}>{T("캘린더")}</button>
      </span>
    </div>
    {/* REQ-015: 배송정보 일괄 등록 (관리자·브랜드) */}
    {items.some((r) => r.type === "brand" && r.content) && <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginBottom: 12 }}>
      <ShipImport rows={items} onApplied={() => setTick((t) => t + 1)} />
    </div>}
    {/* 전략 브랜드 진행 현황 */}
    {showBrandProg && brandProg.length > 0 && <div style={{ marginBottom: 14 }}>
      <div className="sec-h" style={{ margin: "0 0 8px" }}><h2 style={{ fontSize: 14 }}>{T("전략 브랜드 진행 현황")}</h2><span className="hint">{fMonth.slice(0, 4)}. {+fMonth.slice(5)}{T("월")} · {T("배정 물량 기준")}</span></div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(215px,1fr))", gap: 10 }}>
        {brandProg.map(({ b, quota, uploaded, inprog, missing, gen }) => {
          const upPct = quota ? Math.min(100, uploaded / quota * 100) : (uploaded ? 100 : 0);
          const ipPct = quota ? Math.min(100 - upPct, inprog / quota * 100) : 0;
          return <div key={b.id} className="card" style={{ padding: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <span className="chip"><span className="sw" style={{ background: b.color ?? BRAND_COLOR[b.name] ?? "var(--surface-3)" }} /><b>{b.name}</b></span>
              <span className="num" style={{ marginLeft: "auto", fontSize: 12.5, fontWeight: 700 }}>{uploaded}<span style={{ color: "var(--faint)" }}>/{quota || "—"}</span></span>
            </div>
            <div style={{ height: 8, borderRadius: 6, background: "var(--surface-3)", overflow: "hidden", display: "flex", marginBottom: 8 }}>
              <span style={{ width: `${upPct}%`, background: "#3fb984" }} />
              <span style={{ width: `${ipPct}%`, background: "var(--accent)" }} />
            </div>
            <div style={{ display: "flex", gap: 10, fontSize: 11.5, flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ color: "#3fb984", fontWeight: 600 }}>● {T("업로드")} {uploaded}</span>
              <span style={{ color: "var(--accent)", fontWeight: 600 }}>● {T("진행중")} {inprog}</span>
              {missing > 0 && <span style={{ color: "#d98a4a", fontWeight: 600 }}>● {T("미생성")} {missing}</span>}
              {!readonly && gen > 0 && <button className="btn sm" style={{ marginLeft: "auto", padding: "3px 8px", fontSize: 11 }} onClick={() => genMissing(b.name)}>+ {T("일정 등록")}</button>}
            </div>
          </div>;
        })}
      </div>
    </div>}
    {schedView === "calendar" ? <ProductionCalendar events={(() => {
      const ev: CalEvent[] = [];
      for (const r of items) for (const s of SCHED_STAGES) { const dt = r.sched?.[s.k as keyof ContentSched]; if (dt) ev.push({ date: String(dt).slice(0, 10), label: `${withCode(r.creatorName)} · ${r.target} ${T(s.label)}`, kind: r.type === "pr" && s.k === "upload" ? "deal" : s.k }); }
      return ev;
    })()} /> :
    !items.length ? <div className="placeholder">{T("등록된 제작 일정이 없어요. 위 ‘전략 브랜드 진행 현황’에서 배정 물량을 확인하고 ‘일정 생성’으로 만들 수 있어요.")}</div> :
    mobile ? (
      /* 휴대폰: 콘텐츠 1개 = 카드 1장 (표와 같은 내용·같은 저장 함수) */
      <div className="sc-list">
        {items.map((r, i) => {
          const newGroup = groupByCreator && r.creatorName !== (i > 0 ? items[i - 1].creatorName : null);
          const canEdit = !readonly;
          return (<Fragment key={r.key}>
            {newGroup && <div className="sc-group"><Avatar name={r.creatorName} size={22} radius={11} />{withCode(r.creatorName)}</div>}
            <SchedCard title={r.label} uploaded={r.uploaded} uploadDate={r.sched.upload}>
              {/* ① 콘텐츠 이름 + 상태 */}
              <div className="sc-head">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="sc-title">{r.label}</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                    <span className="tag" style={{ fontSize: 10.5, fontWeight: 800, padding: "2px 7px", borderRadius: 6, background: r.type === "brand" ? "color-mix(in srgb,var(--accent) 18%,transparent)" : "color-mix(in srgb,#c9793a 20%,transparent)", color: r.type === "brand" ? "var(--accent)" : "#d98a4a" }}>{r.type === "brand" ? T("전략") : T("PR")}</span>
                    {r.type === "brand" ? <span className="chip"><span className="sw" style={{ background: BRAND_COLOR[r.target] ?? "var(--surface-3)" }} />{r.target}</span> : <span style={{ fontSize: 12.5 }}>{r.target}</span>}
                  </div>
                </div>
                {(canEdit && r.type === "brand") ? <select className="sc-in sc-status" value={r.uploaded ? "uploaded" : "planned"} onChange={(e) => setStatus(r, e.target.value)} aria-label={T("상태")}><option value="planned">{T("예정")}</option><option value="uploaded">{T("업로드")}</option></select>
                  : <span className={`pill ${r.uploaded ? "p-ok" : "p-plan"}`} style={{ flex: "none" }}><span className="d" />{r.uploaded ? T("업로드") : (r.type === "pr" ? (r.stepLabel ?? T("예정")) : T("예정"))}</span>}
              </div>
              {/* ② 다음에 할 일 */}
              <SchedNextLine sched={r.sched} uploaded={r.uploaded} sampleWaiting={r.content?.sampleStatus === "waiting"} />
              {/* ③ 날짜 4개 */}
              <SchedDates sched={r.sched} onChange={canEdit ? (k, v) => setDate(r, k, v) : undefined} />
              {/* ④ 샘플 상태 */}
              {r.content && (canEdit
                ? <select className="sc-in" value={r.content.sampleStatus ?? ""} onChange={(e) => setSampleStatus(r, e.target.value as "" | "received" | "waiting")} aria-label={T("샘플 상태")} style={{ color: r.content.sampleStatus === "waiting" ? "#d98a4a" : r.content.sampleStatus === "received" ? "var(--accent)" : "var(--muted)" }}>
                    <option value="">{T("샘플 미지정")}</option><option value="received">📦 {T("샘플 수령 완료")}</option><option value="waiting">📦 {T("샘플 미수령")}</option>
                  </select>
                : r.content.sampleStatus === "received" ? <div style={{ fontSize: 12.5, color: "var(--accent)", fontWeight: 600 }}>📦 {T("샘플 수령 완료")}</div>
                : r.content.sampleStatus === "waiting" ? <div style={{ fontSize: 12.5, color: "#d98a4a", fontWeight: 700 }}>📦 {T("샘플 미수령")}</div> : null)}
              {/* 영상·지표 보기 + 삭제(작게) */}
              {(!!r.content?.permalink || (r.content?.views ?? 0) > 0 || (r.content?.likes ?? 0) > 0 || (r.content?.comments ?? 0) > 0 || (!readonly && r.type === "brand")) && <div className="sc-actions">
                <span style={{ flex: 1, minWidth: 0 }}><ContentActions c={r.content} /></span>
                {!readonly && r.type === "brand" && <button className="btn sc-del" onClick={() => del(r)}>{T("삭제")}</button>}
              </div>}
            </SchedCard>
          </Fragment>);
        })}
      </div>
    ) :
      <div className="tablewrap sb-wrap"><table className="sched-board"><thead><tr>
        <th>{T("콘텐츠")}</th><th>{T("구분")}</th>
        {SCHED_STAGES.map((s) => <th key={s.k}>{T(s.label)}</th>)}<th>{T("상태")}</th><th>{T("투고 URL")}</th>{!readonly && <th></th>}
      </tr></thead><tbody>
        {items.map((r, i) => {
          const newGroup = groupByCreator && r.creatorName !== (i > 0 ? items[i - 1].creatorName : null);
          const isDelay = !r.uploaded && r.sched.upload && r.sched.upload < today;
          const noDates = !r.sched.plan && !r.sched.shoot && !r.sched.edit && !r.sched.upload;
          const canEdit = !readonly;
          return (<Fragment key={r.key}>
          {newGroup && <tr><td colSpan={colSpan} style={{ background: "var(--surface-2)", fontWeight: 700, fontSize: 12.5, padding: "8px 10px" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Avatar name={r.creatorName} size={22} radius={11} />{withCode(r.creatorName)}</span>
          </td></tr>}
          <tr>
            {/* 콘텐츠 칸: 윗줄 제목 / 아랫줄 브랜드·샘플·일정 미정·지연 (PC 표 폭을 줄이기 위해 2줄) */}
            <td className="sb-title"><b className="sb-name" title={r.label}>{r.label}</b><div className="sb-sub">
              <span className="sb-brand" title={r.target}>{r.type === "brand" && <span className="sw" style={{ background: BRAND_COLOR[r.target] ?? "var(--surface-3)" }} />}<span className="sb-brand-t">{r.target}</span></span>
              {r.content && (() => {
                const ss = r.content.sampleStatus ?? "";
                const badge = <span className={`sb-badge ${ss === "waiting" ? "warn" : ss === "received" ? "ok" : ""}`}>📦 {ss === "received" ? T("샘플 수령 완료") : ss === "waiting" ? T("샘플 미수령") : T("샘플 미지정")}</span>;
                if (!canEdit) return ss ? badge : null;
                // 평소엔 작은 배지, 누르면 선택 상자가 열림 (투명 선택 상자를 배지 위에 겹침)
                return <label className="sb-tap" title={T("샘플 상태")}>{badge}<select value={ss} onChange={(e) => setSampleStatus(r, e.target.value as "" | "received" | "waiting")} aria-label={T("샘플 상태")}>
                  <option value="">{T("샘플 미지정")}</option><option value="received">📦 {T("샘플 수령 완료")}</option><option value="waiting">📦 {T("샘플 미수령")}</option>
                </select></label>;
              })()}{isDelay && (r.content?.sampleStatus === "waiting"
              ? <span title={T("브랜드 샘플 미도착으로 지연 — CC 사유 아님")} style={{ marginLeft: 8, fontSize: 10.5, fontWeight: 800, color: "#d98a4a" }}>📦 {T("샘플 미수령으로 지연")}</span>
              : <span style={{ marginLeft: 8, fontSize: 10.5, fontWeight: 800, color: "var(--critical)" }}>{T("지연")}</span>)}{noDates && <span style={{ marginLeft: 8, fontSize: 10.5, fontWeight: 700, color: "var(--faint)" }}>{T("일정 미정")}</span>}</div></td>
            <td><span className="tag" style={{ fontSize: 10.5, fontWeight: 800, padding: "2px 7px", borderRadius: 6, background: r.type === "brand" ? "color-mix(in srgb,var(--accent) 18%,transparent)" : "color-mix(in srgb,#c9793a 20%,transparent)", color: r.type === "brand" ? "var(--accent)" : "#d98a4a" }}>{r.type === "brand" ? T("전략") : T("PR")}</span></td>
            {SCHED_STAGES.map((s) => <td key={s.k}>
              <TapDate value={r.sched[s.k as keyof ContentSched]} label={T(s.label)} onChange={canEdit ? (v) => setDate(r, s.k, v) : undefined} />
            </td>)}
            <td>{(() => {
              if (r.type !== "brand") return <span className={`pill ${r.uploaded ? "p-ok" : "p-plan"}`}><span className="d" />{r.uploaded ? T("업로드") : (r.stepLabel ?? T("예정"))}</span>;
              // 예정 / 진행중(기획·촬영·편집 날짜가 오늘 이전) / 완료(업로드)
              const started = !r.uploaded && [r.sched.plan, r.sched.shoot, r.sched.edit, r.sched.upload].some((x) => x && x <= today);
              const pill = <span className={`pill ${r.uploaded ? "p-ok" : started ? "p-acc" : "p-plan"}`}><span className="d" />{r.uploaded ? T("완료") : started ? T("진행중") : T("예정")}{canEdit && <span className="sb-caret">▾</span>}</span>;
              if (!canEdit) return pill;
              return <label className="sb-tap" title={T("상태")}>{pill}<select value={r.uploaded ? "uploaded" : "planned"} onChange={(e) => setStatus(r, e.target.value)} aria-label={T("상태")}>
                <option value="planned">{started ? T("진행중") : T("예정")}</option><option value="uploaded">{T("완료")} ({T("업로드")})</option>
              </select></label>;
            })()}</td>
            <td><ContentActions c={r.content} /></td>
            {!readonly && <td style={{ textAlign: "right" }}>{r.type === "brand" ? <RowMenu items={[{ label: T("삭제"), danger: true, onClick: () => del(r) }]} /> : null}</td>}
          </tr>
          </Fragment>);
        })}
      </tbody></table></div>}
    <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 8 }}>{T("전략 브랜드 콘텐츠와 외부 PR 안건의 기획·촬영·편집·업로드 일정이 한 화면에 모입니다. 업로드되면 브랜드·관리자가 링크와 인게이지먼트를 바로 확인합니다.")}</div>
  </>);
}

/* REQ-013: 급여명세서 — 크리에이터 정산 자동 + 스태프 CSV 업로드, 개별 명세서 PDF (이메일 발송은 연동 후) */
type PaySlip = { kind: "creator" | "staff"; name: string; code?: string | null; email?: string | null; bank?: string | null; nameKanji?: string | null; phone?: string | null; invoiceRegNo?: string | null; withholding?: boolean; items: { label: string; amt: number }[]; deduction: number };
const payGross = (s: PaySlip) => s.items.reduce((a, b) => a + b.amt, 0);
// 請求書 세금 계산: 항목금액=税抜. 크리에이터만 소비세 부과, 원천징수(10.21%)는 withholding 대상.
function payInvoice(s: PaySlip) {
  const sub = payGross(s);                                   // 小計(税抜)
  const taxable = s.kind === "creator";
  const shohi = taxable ? Math.round(sub * 0.1) : 0;         // 消費税(10%)
  const goukei = sub + shohi;                                // 合計(税込)
  const genzen = s.withholding ? Math.round(sub * 0.1021) : 0; // 源泉徴収(10.21%)
  const jitsu = goukei - genzen - (s.deduction || 0);        // 実振込金額
  return { sub, shohi, goukei, genzen, jitsu };
}
const payNet = (s: PaySlip) => payInvoice(s).jitsu;

function PayrollView({ d, month }: { d: Bundle; month: string }) {
  const [fMonth, setFMonth] = useState(month);
  const [staff, setStaff] = useState<PaySlip[]>([]);
  const [open, setOpen] = useState<PaySlip | null>(null);
  const dealMonth = (x: Deal) => (x.uploadDate || x.dueDate || x.receivedDate || "").slice(0, 7);
  const creatorSlips: PaySlip[] = d.creators.filter((c) => c.status === "active").map((c) => {
    const base = c.fixedCost ?? 0; // 계약 관리의 월 보수 (열람자가 아니면 비어 있음)
    const prNet = d.deals.filter((x) => x.creatorName === c.name && dealMonth(x) === fMonth)
      .reduce((s, x) => s + Math.round((x.fee + (x.secondaryFee ?? 0)) * x.shareCreator / 100), 0);
    const items = [{ label: T("기본 보수"), amt: base }, { label: T("PR 정산"), amt: prNet }].filter((i) => i.amt);
    return { kind: "creator" as const, name: c.name, code: c.code, email: c.email, bank: c.bankAccount, nameKanji: c.nameKanji, phone: c.phone, invoiceRegNo: c.invoiceRegNo, withholding: c.withholding ?? (c.entityType ? c.entityType !== "corporation" : true), items, deduction: 0 };
  }).filter((s) => payGross(s) > 0);
  const slips = [...creatorSlips, ...staff];
  const totalNet = slips.reduce((a, s) => a + payNet(s), 0);
  const num = (v?: string) => +((v ?? "0").replace(/[^0-9.-]/g, "")) || 0;
  async function onStaffCsv(f: File) {
    try {
      const text = (await f.text()).replace(/^﻿/, "");
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      const rows: PaySlip[] = [];
      for (let i = 1; i < lines.length; i++) {
        const c = parseCsvLine(lines[i]); const name = (c[0] ?? "").trim(); if (!name) continue;
        rows.push({ kind: "staff", name, email: (c[1] ?? "").trim(), bank: (c[4] ?? "").trim(), items: [{ label: T("지급액"), amt: num(c[2]) }], deduction: num(c[3]) });
      }
      if (!rows.length) { alert(T("업로드할 급여 데이터가 없어요.")); return; }
      setStaff(rows);
    } catch (e) { alert(T("업로드 실패: ") + (e as Error).message); }
  }
  function dlTemplate() {
    const csv = [["이름", "이메일", "지급액", "공제액", "계좌(선택)"], ["예) 김스태프", "staff@81degree.com", "3000000", "300000", ""]]
      .map((r) => r.map((x) => `"${x}"`).join(",")).join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "급여명세_스태프_템플릿.csv"; document.body.appendChild(a); a.click(); a.remove();
  }
  return (<>
    <div className="filterbar">
      <select value={fMonth} onChange={(e) => setFMonth(e.target.value)}>{ASSIGN_MONTHS.map((m) => <option key={m} value={m}>{m.slice(0, 4)}. {+m.slice(5)}{T("월")}</option>)}</select>
      <span className="count">{slips.length}{T("명")}</span>
      <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
        <button className="btn sm" onClick={dlTemplate}>⬇ {T("스태프 템플릿")}</button>
        <label className="btn sm" style={{ cursor: "pointer" }}>+ {T("스태프 급여 업로드")}<input type="file" accept=".csv" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; if (f) onStaffCsv(f); e.currentTarget.value = ""; }} /></label>
      </span>
    </div>
    <div className="grid-kpi" style={{ marginBottom: 14 }}>
      <Kpi lab={T("지급 대상")} val={slips.length} unit={T("명")} />
      <Kpi lab={T("크리에이터")} val={creatorSlips.length} unit={T("명")} />
      <Kpi lab={T("스태프")} val={staff.length} unit={T("명")} />
      <Kpi lab={T("실수령 합계")} val={yen(totalNet)} />
    </div>
    {!feeVisible(d.creators) && <div className="card pad" style={{ marginBottom: 12, fontSize: 12.5, color: "var(--muted)" }}>🔒 {T("크리에이터 기본 보수는 계약 관리 열람 권한자에게만 보입니다. 이 화면의 크리에이터 지급액에는 PR 정산만 들어 있어요.")}</div>}
    <div className="card pad" style={{ marginBottom: 12, fontSize: 12.5, color: "var(--muted)", display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      <span>ℹ️ {T("이메일 일괄 발송은 메일 연동(RESEND) 후 활성화됩니다. 지금은 명세서 확인·PDF 저장이 가능합니다.")}</span>
      <button className="btn sm" disabled style={{ marginLeft: "auto", opacity: .5 }} title={T("메일 연동 후 활성화")}>✉️ {T("일괄 메일 발송")}</button>
    </div>
    {!slips.length ? <div className="placeholder">{T("이 달 지급 대상이 없어요. 스태프는 CSV로 업로드하세요.")}</div> :
      <div className="tablewrap"><table><thead><tr><th>{T("구분")}</th><th>{T("대상")}</th><th>{T("이메일")}</th><th>{T("지급액")}</th><th>{T("공제")}</th><th>{T("실수령")}</th><th></th></tr></thead><tbody>
        {slips.map((s, i) => (<tr key={i}>
          <td><span className="chip">{s.kind === "creator" ? T("크리에이터") : T("스태프")}</span></td>
          <td><b>{s.kind === "creator" ? withCode(s.name) : s.name}</b></td>
          <td style={{ color: "var(--muted)" }}>{s.email || "—"}</td>
          <td className="num">{yen(payGross(s))}</td>
          <td className="num" style={{ color: "var(--faint)" }}>{s.deduction ? `-${yen(s.deduction)}` : "—"}</td>
          <td className="num" style={{ fontWeight: 700 }}>{yen(payNet(s))}</td>
          <td style={{ textAlign: "right" }}><button className="btn sm" onClick={() => setOpen(s)}>{T("명세서")}</button></td>
        </tr>))}
      </tbody></table></div>}
    {open && <PayrollSlipModal slip={open} month={fMonth} onClose={() => setOpen(null)} />}
  </>);
}

function PayrollSlipModal({ slip, month, onClose }: { slip: PaySlip; month: string; onClose: () => void }) {
  const inv = payInvoice(slip);
  const [yy, mm] = month.split("-").map(Number);
  const ymd = (dt: Date) => `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, "0")}/${String(dt.getDate()).padStart(2, "0")}`;
  const issueDate = ymd(new Date(yy, mm, 0));        // 請求日 = 해당월 말일
  const payDue = ymd(new Date(yy, mm + 2, 0));       // 支払期日 = 翌々月末
  const invNo = `${(slip.code || "").replace(/[^0-9A-Za-z]/g, "") || "INV"}-${month.replace("-", "")}`;
  const taxable = slip.kind === "creator";
  const L = "#5b5b5b";
  const line: React.CSSProperties = { borderBottom: "1px solid #bbb", minHeight: 18, flex: 1 };
  const kv = (label: string, val?: string | null) => (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 8, fontSize: 12 }}>
      <span style={{ color: L, whiteSpace: "nowrap" }}>{label}</span>
      <span style={{ ...line, fontWeight: 600, color: "#111" }}>{val || ""}</span>
    </div>
  );
  const rowR: React.CSSProperties = { textAlign: "right", padding: "6px 10px", fontVariantNumeric: "tabular-nums" };
  return (<Modal title={T("급여명세서 (請求書)")} onClose={onClose} width={720}
    footer={<><button className="btn" onClick={onClose}>{T("닫기")}</button><button className="btn acc" onClick={() => window.print()}>{T("인쇄 / PDF 저장")}</button></>}>
    <div id="invoice" style={{ padding: 28, background: "#fff", color: "#111", fontSize: 13, lineHeight: 1.5 }}>
      {/* 헤더: 제목 + 발행자 */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 24 }}>
        <div style={{ fontWeight: 800, fontSize: 30, letterSpacing: "0.3em" }}>請　求　書</div>
        <div style={{ width: 300, display: "flex", flexDirection: "column", gap: 5 }}>
          <div style={{ textAlign: "right", fontWeight: 700, fontSize: 12 }}>【発行者】</div>
          {kv("氏名：", slip.nameKanji || slip.name)}
          {kv("TEL：", slip.phone)}
          {kv("Mail：", slip.email)}
          {kv("インボイス登録番号：", slip.invoiceRegNo)}
        </div>
      </div>
      <div style={{ borderBottom: "2px solid #111", margin: "12px 0 18px" }} />
      {/* 청구처 + 청구 정보 */}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 24, marginBottom: 16 }}>
        <div>
          <div style={{ color: L, fontSize: 12 }}>請求先</div>
          <div style={{ fontWeight: 800, fontSize: 16, marginTop: 2 }}>株式会社　81degree　御中</div>
          <div style={{ color: "#333", fontSize: 12, marginTop: 4 }}>〒150-0044　東京都渋谷区円山町５番３号<br />ＭＩＥＵＸ渋谷ビル８階</div>
        </div>
        <div style={{ width: 240, display: "flex", flexDirection: "column", gap: 5 }}>
          {kv("請求番号：", invNo)}
          {kv("請求日：", issueDate)}
          {kv("支払期日：", payDue)}
        </div>
      </div>
      {/* 청구금액(세込) 배너 */}
      <div style={{ background: "#111", color: "#fff", fontWeight: 700, padding: "8px 14px", fontSize: 13 }}>ご請求金額（税込）</div>
      <div style={{ border: "1px solid #ddd", borderTop: 0, padding: "14px 16px 18px" }}>
        <div style={{ fontWeight: 800, fontSize: 26, borderBottom: "1px solid #bbb", display: "inline-block", minWidth: 260, paddingBottom: 4 }}>{yen(inv.goukei)}</div>
      </div>
      {/* 명세 테이블 */}
      <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 18, fontSize: 12.5 }}>
        <thead><tr style={{ borderBottom: "2px solid #111" }}>
          <th style={{ textAlign: "left", padding: "6px 10px" }}>業務内容・品目</th>
          <th style={{ ...rowR, width: 60 }}>数量</th><th style={{ ...rowR, width: 110 }}>単価（税抜）</th>
          <th style={{ ...rowR, width: 60 }}>税率</th><th style={{ ...rowR, width: 120 }}>金額（税抜）</th>
        </tr></thead>
        <tbody>
          {slip.items.map((it, i) => (<tr key={i} style={{ borderBottom: "1px solid #eee" }}>
            <td style={{ padding: "6px 10px" }}>{it.label}</td>
            <td style={rowR}>1</td><td style={rowR}>{yen(it.amt)}</td>
            <td style={rowR}>{taxable ? "10%" : "—"}</td><td style={rowR}>{yen(it.amt)}</td>
          </tr>))}
        </tbody>
      </table>
      {/* 합계부 */}
      <div style={{ marginTop: 10, marginLeft: "auto", width: 320 }}>
        <div style={{ display: "flex", justifyContent: "space-between", padding: "5px 10px", borderBottom: "1px solid #eee" }}><span>小計（税抜）</span><b style={{ fontVariantNumeric: "tabular-nums" }}>{yen(inv.sub)}</b></div>
        <div style={{ display: "flex", justifyContent: "space-between", padding: "5px 10px", borderBottom: "1px solid #eee" }}><span>消費税（10%）</span><b style={{ fontVariantNumeric: "tabular-nums" }}>{yen(inv.shohi)}</b></div>
        <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 10px", background: "#111", color: "#fff", fontWeight: 700 }}><span>合計（税込）</span><b style={{ fontVariantNumeric: "tabular-nums" }}>{yen(inv.goukei)}</b></div>
        {slip.deduction > 0 && <div style={{ display: "flex", justifyContent: "space-between", padding: "5px 10px", borderBottom: "1px solid #eee" }}><span>その他控除</span><b style={{ fontVariantNumeric: "tabular-nums" }}>-{yen(slip.deduction)}</b></div>}
        <div style={{ display: "flex", justifyContent: "space-between", padding: "5px 10px", borderBottom: "1px solid #eee", color: "#333" }}><span>源泉徴収税額（10.21%）</span><b style={{ fontVariantNumeric: "tabular-nums" }}>{inv.genzen ? "-" + yen(inv.genzen) : yen(0)}</b></div>
        <div style={{ display: "flex", justifyContent: "space-between", padding: "9px 10px", background: "#d7ecdd", fontWeight: 800 }}><span>実振込金額</span><b style={{ fontVariantNumeric: "tabular-nums" }}>{yen(inv.jitsu)}</b></div>
      </div>
      {/* 振込先口座 */}
      <div style={{ border: "1px solid #ddd", borderRadius: 4, padding: 16, marginTop: 22 }}>
        <div style={{ fontWeight: 700, marginBottom: 10 }}>【振込先口座】</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {kv("銀行名 / 口座：", slip.bank)}
          {kv("口座名義（カナ）：", slip.nameKanji || slip.name)}
        </div>
        <div style={{ fontSize: 11, color: L, marginTop: 12 }}>※振込手数料は貴社にてご負担いただきますようお願い申し上げます。</div>
      </div>
    </div>
  </Modal>);
}

/* 비용 관리 (단가 · 고정비 편집) */
function CostTable({ creators }: { creators: Creator[] }) {
  const [, setTick] = useState(0);
  const [showHidden, setShowHidden] = useState(false); // 종료·휴면 CC 기본 숨김
  const { shown, hidden } = splitCreators(creators);
  const list = [...(showHidden ? creators : shown)].sort(cmpCreatorByCode);
  return (<>
    {hidden.length > 0 && <div className="filterbar"><HiddenToggle n={hidden.length} on={showHidden} onChange={setShowHidden} /></div>}
    <div className="tablewrap"><table><thead><tr>
      <th>{T("크리에이터")}</th><th>{T("릴스 1건당")}</th><th>{T("2차 활용")}</th><th>{T("오프라인 방문 PR")}</th><th>{T("월 보수")}</th><th>{T("월 예상(릴스)")}</th>
    </tr></thead><tbody>
      {list.map((c) => (
        <tr key={c.id}><td><b>{withCode(c.name)}</b>{isHiddenCreator(c) && <span style={{ marginLeft: 6 }}><CreatorStateBadge c={c} small /></span>}</td>
          {(["reels", "secondary", "offline"] as const).map((k) => (
            <td key={k}><input className="rate-in" type="number" defaultValue={c.rates[k]} onChange={(e) => { c.rates[k] = +e.target.value || 0; setTick((t) => t + 1); }}
              onBlur={() => patchCreator(c.id, { rates: c.rates }).catch(() => { })} /></td>
          ))}
          {/* 월 보수는 여기서 고치지 않음 — 계약 관리(열람 제한)에서만. 열람자가 아니면 「—」 */}
          <td className="num" style={{ color: "var(--muted)" }}>{c.fixedCost !== undefined ? yen(c.fixedCost) : "—"}</td>
          <td className="num" style={{ fontWeight: 600 }}>{yen(c.rates.reels * (c.monthlyQuota ?? 0))}</td></tr>
      ))}
    </tbody></table></div>
  </>);
}

/* 크리에이터 인사이트 + AI 코치 */
function Insights({ creators, contents, onNav }: { creators: Creator[]; contents: Content[]; onNav?: (pane: string) => void }) {
  const codeNum = (c: Creator) => { const m = c.code?.match(/\d+/); return m ? +m[0] : Infinity; };
  const [showHidden, setShowHidden] = useState(false); // 종료·휴면 CC 기본 숨김
  const allActives = creators.filter((c) => c.status === "active").sort((a, b) => codeNum(a) - codeNum(b) || a.name.localeCompare(b.name));
  const hiddenN = allActives.filter((c) => isHiddenCreator(c)).length;
  const [name, setName] = useState(() => (allActives.find((c) => !isHiddenCreator(c)) ?? allActives[0])?.name ?? "hina");
  // 선택 중인 CC는 숨김 대상이어도 목록에 남김 (「(종료)」 표시)
  const actives = showHidden ? allActives : allActives.filter((c) => !isHiddenCreator(c) || c.name === name);
  const [ai, setAi] = useState<{ t: string; s: string }[] | null>(null);
  const c = creators.find((x) => x.name === name)!;
  const points = useFollowerSeries(c?.id);
  const series = points.map((p) => p.followers);
  const hasTrend = series.length > 1; // 팔로워 추이 실데이터 존재 여부
  const pct = hasTrend ? ((series[series.length - 1] - series[0]) / series[0] * 100) : 0;
  const aud = useAudience(c?.id);
  const ups = contents.filter((x) => x.creatorName === name && x.status === "uploaded" && x.views > 0);
  const totalViews = ups.reduce((s, x) => s + x.views, 0);
  const avgEng = ups.length ? ups.reduce((s, x) => s + parseFloat(engRate(x)), 0) / ups.length : 0;
  const hasReal = ups.length > 0; // 실제 콘텐츠 지표 존재 여부
  const sel = { fontFamily: "var(--body)", fontSize: 13, padding: "8px 11px", borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)", fontWeight: 500 } as const;
  function runAI() {
    const cards: { t: string; s: string }[] = [];
    if (hasTrend) cards.push({ t: pct >= 15 ? T("성장 중") : T("성장 정체"), s: `+${pct.toFixed(0)}${T("% 성장.")}` });
    if (ups.length) {
      const best = [...ups].sort((a, b) => parseFloat(engRate(b)) - parseFloat(engRate(a)))[0];
      cards.push({ t: T("베스트 콘텐츠"), s: `‘${best.product}’${T("가 참여율")} ${engRate(best)}${T("로 최고. 유사 포맷 반복 추천.")}` });
      cards.push({ t: T("활동 요약"), s: `${T("업로드")} ${ups.length}${T("건 · 평균 참여율")} ${avgEng.toFixed(1)}% · ${T("총 조회수")} ${fmt(totalViews)}` });
    } else cards.push({ t: T("데이터 없음"), s: T("Instagram 연동·동기화 후 분석이 가능합니다.") });
    setAi(cards);
  }
  return (<>
    <div className="filterbar"><select value={name} onChange={(e) => { setName(e.target.value); setAi(null); }}>{actives.map((x) => <option key={x.id} value={x.name}>{withCode(x.name)} · {x.handle}{hiddenSuffix(x)}</option>)}</select>
      <HiddenToggle n={hiddenN} on={showHidden} onChange={setShowHidden} />
      {c && isHiddenCreator(c) && <CreatorStateBadge c={c} small />}</div>
    <div className="grid-kpi">
      <Kpi lab={T("팔로워")} val={fmt(c.followers)} delta={hasTrend ? `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%` : undefined} dir={hasTrend ? (pct >= 0 ? "up" : "down") : undefined} spark={recentRun(points)} />
      <Kpi lab={T("총 조회수")} val={hasReal ? fmt(totalViews) : "—"} />
      <Kpi lab={T("평균 참여율")} val={hasReal ? avgEng.toFixed(1) : "—"} unit={hasReal ? "%" : ""} /><Kpi lab={T("업로드")} val={ups.length} unit={T("건")} />
    </div>
    <div className="two">
      <FollowerTrend points={points} hint={c.handle} />
      <div className="card pad"><div className="sec-h" style={{ margin: "0 0 14px" }}><h2>{T("오디언스")}</h2></div>
        {!hasAudience(aud) ? <div className="note">{T("오디언스 데이터는 Instagram 인사이트 연동 후 표시됩니다.")}</div> : <>
          <GenderSplit aud={aud} />
          <div className="sec-h" style={{ margin: "18px 0 8px" }}><h2>{T("연령대")}</h2></div>
          <Bars items={aud.ages} />
          <GeoList title={T("국가")} items={aud.countries} />
          <GeoList title={T("도시")} items={aud.cities} />
        </>}
      </div>
    </div>
    <div className="card pad" style={{ marginTop: 18 }}>
      <div className="sec-h" style={{ margin: "0 0 12px" }}><h2>✨ {T("AI 성장 코치")}</h2><button className="btn acc" onClick={runAI}>{T("분석 실행")}</button></div>
      {!ai ? <div className="note">{T("‘분석 실행’을 누르면 성장률·아카이브 콘텐츠를 분석해 피드백과 추천을 제공합니다.")}</div>
        : ai.map((f, i) => <div key={i} className="ai-card"><span className="ic">★</span><div><div className="t">{f.t}</div><div className="s">{f.s}</div></div></div>)}
    </div>
    <div className="sec-h" style={{ marginTop: 22 }}><h2>{withCode(name)} {T("콘텐츠 아카이브")}</h2><span className="hint">{T("이 크리에이터의 SNS 콘텐츠")}</span></div>
    <ContentArchive contents={contents.filter((x) => x.creatorName === name)} showCreator={false} compact limit={8} onMore={onNav ? () => onNav("a-archive") : undefined} />
  </>);
}

/* 계정·권한 — 역할별 묶음 · 검색 · 비활성화 · 볼 수 있는 브랜드 · 중복 표시 */
const ACC_GROUPS: { role: string; label: string }[] = [
  { role: "admin", label: "운영진" }, { role: "creator", label: "크리에이터" }, { role: "brand", label: "브랜드" }, { role: "ahchannel", label: "ah!channel" },
];
// 사람이 알아보는 이름: 크리에이터 = CC코드 이름 / 브랜드 = 연결 브랜드명 / 운영진 = 표시 이름(없으면 이메일 앞부분)
function accName(a: AccountRow): string {
  const idHead = displayId(a.email).split("@")[0];
  if (a.role === "creator") return a.creatorName ? `${a.creatorCode ? a.creatorCode + " " : ""}${a.creatorName}` : idHead;
  if (a.role === "brand") return a.brandNames?.length ? a.brandNames.join(" / ") : idHead;
  return a.displayName || idHead;
}
async function adminFetch(path: string, body: unknown): Promise<{ ok: boolean; j: Record<string, unknown> }> {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) return { ok: false, j: { error: T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)") } };
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  return { ok: res.ok, j };
}
function AccountsTable({ creators, brands, email }: { creators: Creator[]; brands?: Brand[]; email?: string }) {
  const master = isMaster(email);
  const [invite, setInvite] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [rows, setRows] = useState<AccountRow[] | null>(null);
  const [allBrands, setAllBrands] = useState<{ id: string; name: string; code?: string | null }[]>([]);
  const [myId, setMyId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [showOff, setShowOff] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [pwTarget, setPwTarget] = useState<AccountRow | null>(null);
  const [idTarget, setIdTarget] = useState<AccountRow | null>(null);
  const [offTarget, setOffTarget] = useState<AccountRow | null>(null);
  const [brandTarget, setBrandTarget] = useState<AccountRow | null>(null);
  const load = useCallback(async () => {
    if (!supabaseConfigured()) {
      // 연습용 예시 데이터
      setRows(ACCOUNTS.map((a, i) => {
        const cr = a.role === "creator" ? creators.find((c) => c.name === a.scope) : undefined;
        return { id: String(i), email: a.email, role: a.role, scope: a.scope, status: a.status, lastLogin: a.lastLogin, displayName: null,
          creatorName: cr?.name ?? null, creatorCode: cr?.code ?? null, brandIds: [], brandNames: a.role === "brand" ? [a.scope] : [], duplicate: false };
      }));
      setAllBrands((brands ?? []).map((b) => ({ id: b.id, name: b.name, code: b.code })));
      return;
    }
    try {
      const sb = getSupabase();
      // 세션이 아직 복원 안 됐으면 갱신 시도(리다이렉트 직후·새로고침 레이스 대비)
      let { data: { session } } = await sb.auth.getSession();
      if (!session) { const r = await sb.auth.refreshSession(); session = r.data.session; }
      if (session) {
        setMyId(session.user.id);
        const call = (tok: string) => fetch("/api/account/list", { headers: { Authorization: `Bearer ${tok}` } });
        let res = await call(session.access_token);
        if (res.status === 401) { // 토큰 만료 → 갱신 후 1회 재시도
          const r = await sb.auth.refreshSession();
          if (r.data.session) res = await call(r.data.session.access_token);
        }
        if (res.ok) { const j = await res.json(); setRows(j.rows ?? []); setAllBrands(j.brands ?? []); return; }
      }
    } catch { /* fallback */ }
    getAccounts().then(setRows).catch(() => setRows([]));
  }, [creators, brands]);
  useEffect(() => { load(); }, [load]);

  const ST: Record<string, [string, string]> = { active: ["p-ok", T("활성")], pending: ["p-warn", T("초대중")], disabled: ["p-plan", T("비활성")] };
  const qq = q.trim().toLowerCase();
  const match = (a: AccountRow) => !qq || [accName(a), a.email, a.creatorCode ?? "", ...(a.brandNames ?? [])].join(" ").toLowerCase().includes(qq);
  const list = (rows ?? []).filter(match).sort((a, b) => accName(a).localeCompare(accName(b), "ja"));
  // 종료·휴면 CC의 계정은 아래쪽에 따로 접어 둠 (로그인 끄는 것을 잊지 않게 「로그인 가능 N」 표시)
  const crByName = new Map(creators.map((c) => [c.name, c]));
  const endedCr = (a: AccountRow) => { const c = a.role === "creator" && a.creatorName ? crByName.get(a.creatorName) : undefined; return c && isHiddenCreator(c) ? c : undefined; };
  const endedAcc = list.filter((a) => endedCr(a));
  const endedLoginN = endedAcc.filter((a) => a.status !== "disabled").length;
  const [showEndedAcc, setShowEndedAcc] = useState(false);
  const on = list.filter((a) => a.status !== "disabled" && !endedCr(a));
  const off = list.filter((a) => a.status === "disabled" && !endedCr(a));

  async function reactivate(a: AccountRow) {
    setBusy(true);
    const { ok, j } = await adminFetch("/api/account/status", { id: a.id, active: true });
    setBusy(false);
    if (!ok) { alert(T("처리 실패: ") + String(j.error ?? "")); return; }
    load();
  }
  async function bulkDelete() {
    const ids = [...sel];
    if (!ids.length || !confirm(`${T("선택한")} ${ids.length}${T("개 계정을 삭제할까요? 되돌릴 수 없습니다.")}`)) return;
    setBusy(true);
    const { ok, j } = await adminFetch("/api/account/delete", { ids });
    if (!ok) alert(T("삭제 실패: ") + String(j.error ?? ""));
    else if (Array.isArray(j.errors) && j.errors.length) alert(`${j.ok}${T("개 삭제")} · ${(j.errors as string[]).join(", ")}`);
    setSel(new Set()); setBusy(false); load();
  }
  const linkCell = (a: AccountRow) => {
    if (a.role === "admin") return <span style={{ color: "var(--muted)" }}>81degree</span>;
    if (a.role === "ahchannel") return <span style={{ color: "var(--muted)" }}>ah!channel</span>;
    if (a.role === "creator") return a.creatorName
      ? <span className="chip">{a.creatorCode ? a.creatorCode + " · " : ""}{a.creatorName}{hiddenSuffix(crByName.get(a.creatorName)) || (a.creatorDormant ? ` (${T("휴면")})` : "")}</span>
      : <span style={{ color: "var(--faint)", fontSize: 12.5 }}>{T("연결된 CC 없음 → 크리에이터 관리에서 연결")}</span>;
    return a.brandNames?.length
      ? <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>{a.brandNames.map((n) => <span key={n} className="chip">{n}</span>)}</span>
      : <span style={{ color: "var(--faint)", fontSize: 12.5 }}>{T("연결된 브랜드 없음 → 「볼 수 있는 브랜드」에서 선택")}</span>;
  };
  const menu = (a: AccountRow) => {
    const self = a.id === myId;
    const adminLocked = a.role === "admin" && !master;
    return <RowMenu items={[
      { label: T("아이디 변경"), onClick: () => setIdTarget(a) },
      { label: T("비번 변경"), onClick: () => setPwTarget(a) },
      a.role === "brand" && { label: T("볼 수 있는 브랜드"), onClick: () => setBrandTarget(a) },
      a.status === "disabled"
        ? { label: T("다시 활성화"), onClick: () => reactivate(a), disabled: busy || adminLocked }
        : { label: T("비활성화"), danger: true, onClick: () => setOffTarget(a), disabled: self || adminLocked,
            title: self ? T("본인 계정은 비활성화할 수 없습니다") : adminLocked ? T("관리자 계정은 마스터 관리자만 비활성화할 수 있습니다") : undefined },
    ]} />;
  };
  const table = (items: AccountRow[], offMode = false) => (
    <div className="tablewrap"><table className="acc-table"><thead><tr>
      {offMode && master && <th style={{ width: 34 }}></th>}
      <th>{T("이름")}</th><th className="m-hide">{T("로그인 ID")}</th><th>{T("상태")}</th><th className="m-hide">{T("마지막 로그인")}</th><th>{T("연결된 CC·브랜드")}</th><th style={{ width: 44 }}></th>
    </tr></thead><tbody>
      {items.map((a) => (
        <tr key={a.id}>
          {offMode && master && <td><input type="checkbox" checked={sel.has(a.id)} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); return n; })} aria-label={a.email} /></td>}
          <td style={{ whiteSpace: "normal" }}><b>{accName(a)}</b>{a.id === myId && <span style={{ marginLeft: 6, fontSize: 11.5, color: "var(--faint)" }}>({T("나")})</span>}
            {a.duplicate && <span className="pill p-warn" style={{ marginLeft: 6 }} title={T("같은 CC·브랜드에 계정이 2개 이상 있어요. 쓰지 않는 계정은 비활성화하세요.")}><span className="d" />{T("중복 가능성")}</span>}</td>
          <td className="m-hide num" style={{ color: "var(--muted)", overflowWrap: "anywhere", whiteSpace: "normal" }}>{displayId(a.email)}</td>
          <td><span className={`pill ${(ST[a.status] ?? ST.active)[0]}`}><span className="d" />{(ST[a.status] ?? ST.active)[1]}</span></td>
          <td className="m-hide num" style={{ color: "var(--muted)" }}>{localDT(a.lastLogin) ?? T("로그인 기록 없음")}</td>
          <td style={{ whiteSpace: "normal" }}>{linkCell(a)}</td>
          <td style={{ textAlign: "right" }}>{menu(a)}</td>
        </tr>
      ))}
    </tbody></table></div>
  );

  return (<>
    <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("계정·권한")}</h2>
      <span style={{ display: "flex", gap: 8 }}>
        <button className="btn" onClick={() => setBulk(true)}>{T("일괄 등록")}</button>
        <button className="btn acc" onClick={() => setInvite(true)}>+ {T("계정 생성")}</button>
      </span></div>
    <div className="filterbar">
      <input style={{ ...inp, maxWidth: 420 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder={T("검색: 이름·이메일·CC코드·브랜드명")} aria-label={T("검색")} />
      <span className="count">{on.length}{T("명")}</span>
    </div>
    {rows === null ? <div className="placeholder">{T("불러오는 중…")}</div> : <>
      {ACC_GROUPS.map((g) => {
        const items = on.filter((a) => a.role === g.role);
        if (!items.length) return null;
        const dup = items.filter((a) => a.duplicate).length;
        return <div key={g.role} style={{ marginBottom: 18 }}>
          <div className="sec-h" style={{ margin: "6px 0 8px" }}><h2 style={{ fontSize: 15 }}>{T(g.label)} <span style={{ color: "var(--faint)", fontWeight: 600 }}>({items.length})</span></h2>
            {dup > 0 && <span className="hint" style={{ color: "var(--warning)" }}>{T("중복 가능성")} {dup}{T("건")} — {T("쓰지 않는 계정은 「⋯ → 비활성화」로 정리")}</span>}</div>
          {table(items)}
        </div>;
      })}
      {!on.length && <div className="placeholder">{qq ? T("검색 결과가 없어요. 검색어를 바꿔 보세요.") : T("등록된 계정이 없어요.")}</div>}
      {endedAcc.length > 0 && <div style={{ marginTop: 8, marginBottom: 8 }}>
        <button className="btn" onClick={() => setShowEndedAcc((v) => !v)} style={endedLoginN ? { borderColor: "var(--warning)" } : undefined}>
          {showEndedAcc ? "▾" : "▸"} {T("종료·휴면 CC 계정")} {endedAcc.length}
          <span style={{ marginLeft: 6, color: endedLoginN ? "var(--warning)" : "var(--faint)", fontWeight: 700 }}>({T("로그인 가능")} {endedLoginN})</span></button>
        {showEndedAcc && <div style={{ marginTop: 10 }}>
          <div className="note" style={{ marginBottom: 8 }}>{T("계약종료·휴면 CC의 계정입니다. 더 이상 쓰지 않으면 「⋯ → 비활성화」로 로그인을 꺼 주세요.")}</div>
          {table(endedAcc)}
        </div>}
      </div>}
      {off.length > 0 && <div style={{ marginTop: 8 }}>
        <button className="btn" onClick={() => setShowOff((v) => !v)}>{showOff ? "▾" : "▸"} {T("비활성 계정")} ({off.length})</button>
        {showOff && <div style={{ marginTop: 10 }}>
          <div className="note" style={{ marginBottom: 8 }}>{T("로그인할 수 없는 계정입니다. 과거 기록은 그대로 남아 있고, 「⋯ → 다시 활성화」로 되돌릴 수 있어요.")}</div>
          {master && sel.size > 0 && <button className="btn" style={{ color: "var(--critical)", borderColor: "var(--critical)", marginBottom: 8 }} disabled={busy} onClick={bulkDelete}>{T("선택 삭제")} ({sel.size})</button>}
          {table(off, true)}
        </div>}
      </div>}
    </>}
    {invite && <InviteModal creators={creators} brands={brands} canMakeAdmin={master} onClose={() => setInvite(false)} onSaved={() => { setInvite(false); load(); }} />}
    {bulk && <BulkAccountModal creators={creators} brands={brands} canMakeAdmin={master} onClose={() => setBulk(false)} onSaved={load} />}
    {pwTarget && <PasswordModal account={pwTarget} onClose={() => setPwTarget(null)} />}
    {idTarget && <IdModal account={idTarget} onClose={() => setIdTarget(null)} onSaved={() => { setIdTarget(null); load(); }} />}
    {offTarget && <DeactivateModal account={offTarget} onClose={() => setOffTarget(null)} onDone={() => { setOffTarget(null); load(); }} />}
    {brandTarget && <AccountBrandsModal account={brandTarget} brands={allBrands} onClose={() => setBrandTarget(null)} onDone={() => { setBrandTarget(null); load(); }} />}
  </>);
}

function DeactivateModal({ account: a, onClose, onDone }: { account: AccountRow; onClose: () => void; onDone: () => void }) {
  const [dormant, setDormant] = useState(true); // 크리에이터: 연결된 CC 휴면 처리 (기본 체크)
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  async function run() {
    setBusy(true); setErr("");
    const { ok, j } = await adminFetch("/api/account/status", { id: a.id, active: false, dormantCreator: a.role === "creator" && !!a.creatorName && dormant });
    setBusy(false);
    if (!ok) { setErr(String(j.error ?? T("처리 실패"))); return; }
    onDone();
  }
  return (
    <Modal title={`${T("비활성화")}: ${accName(a)}`} onClose={onClose} width={440}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn" style={{ background: "var(--critical)", color: "#fff", borderColor: "var(--critical)" }} disabled={busy} onClick={run}>{busy ? "…" : T("비활성화")}</button></>}>
      <div style={{ fontSize: 14, lineHeight: 1.7, marginBottom: 12 }}>{T("로그인할 수 없게 됩니다. 과거 기록은 남습니다. 언제든 되돌릴 수 있습니다.")}</div>
      <div className="note" style={{ marginBottom: 12 }}>{T("로그인 ID")}: {displayId(a.email)}</div>
      {a.role === "creator" && a.creatorName && <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
        <input type="checkbox" checked={dormant} onChange={(e) => setDormant(e.target.checked)} />
        {T("연결된 CC도 휴면 처리")} ({a.creatorCode ? a.creatorCode + " " : ""}{a.creatorName})
      </label>}
      {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 10 }}>{err}</div>}
    </Modal>
  );
}

function AccountBrandsModal({ account: a, brands, onClose, onDone }: { account: AccountRow; brands: { id: string; name: string; code?: string | null }[]; onClose: () => void; onDone: () => void }) {
  const [sel, setSel] = useState<Set<string>>(new Set(a.brandIds ?? []));
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const sorted = [...brands].sort((x, y) => x.name.localeCompare(y.name));
  async function save() {
    if (!sel.size) { setErr(T("브랜드를 1개 이상 선택해주세요")); return; }
    setBusy(true); setErr("");
    const { ok, j } = await adminFetch("/api/account/brands", { id: a.id, brandIds: [...sel] });
    setBusy(false);
    if (!ok) { setErr(String(j.error ?? T("저장 실패"))); return; }
    onDone();
  }
  return (
    <Modal title={`${T("볼 수 있는 브랜드")}: ${displayId(a.email)}`} onClose={onClose} width={460}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy || !supabaseConfigured()} onClick={save}>{busy ? "…" : T("저장")}</button></>}>
      <div className="note" style={{ marginBottom: 10 }}>{T("2개 이상 선택하면, 이 계정은 화면 위에서 「전체 브랜드」와 각 브랜드를 전환해 볼 수 있어요.")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px 12px", maxHeight: 320, overflow: "auto" }}>
        {sorted.map((b) => <label key={b.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5, minHeight: 32 }}>
          <input type="checkbox" checked={sel.has(b.id)} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(b.id)) n.delete(b.id); else n.add(b.id); return n; })} />
          {b.code ? <span style={{ color: "var(--faint)", fontSize: 11.5 }}>{b.code}</span> : null}{b.name}
        </label>)}
      </div>
      {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 10 }}>{err}</div>}
    </Modal>
  );
}

function IdModal({ account, onClose, onSaved }: { account: AccountRow; onClose: () => void; onSaved: () => void }) {
  const [newId, setNewId] = useState(displayId(account.email));
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [ok, setOk] = useState(false);
  async function save() {
    if (!newId.trim()) { setErr(T("새 아이디를 입력해주세요")); return; }
    setBusy(true); setErr("");
    try {
      const { data: { session } } = await getSupabase().auth.getSession();
      if (!session) { setErr(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)")); setBusy(false); return; }
      const res = await fetch("/api/account/username", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ id: account.id, newId: newId.trim() }) });
      const j = await res.json().catch(() => ({}));
      setBusy(false);
      if (!res.ok) { setErr(j.error || T("변경 실패")); return; }
      setOk(true);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  return (
    <Modal title={T("아이디 변경")} onClose={onClose} width={420}
      footer={ok ? <button className="btn acc" onClick={onSaved}>{T("완료")}</button>
        : <><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy} onClick={save}>{busy ? T("변경 중…") : T("변경")}</button></>}>
      <div className="note" style={{ marginBottom: 12 }}>{T("현재 아이디:")} {displayId(account.email)} · {account.scope}</div>
      {ok ? <div style={{ background: "var(--surface-2)", borderRadius: 10, padding: "12px 14px", fontSize: 13 }}>
        <div style={{ color: "var(--accent-ink)", marginBottom: 4 }}>{T("✓ 아이디가 변경되었습니다. 담당자에게 전달하세요.")}</div>
        <div className="num">{T("새 아이디:")} {newId.trim()}</div>
      </div> : <>
        <Field label={T("새 아이디")}><input style={inp} value={newId} onChange={(e) => setNewId(e.target.value)} placeholder={T("예: creator_new")} /></Field>
        <div style={{ fontSize: 11.5, color: "var(--faint)" }}>{T("로그인 아이디만 바뀝니다. 비밀번호·소속·데이터는 그대로 유지됩니다.")}</div>
        {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 8 }}>{err}</div>}
      </>}
    </Modal>
  );
}

function BulkAccountModal({ creators, brands, canMakeAdmin, onClose, onSaved }: { creators: Creator[]; brands?: Brand[]; canMakeAdmin?: boolean; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false); const [ok, setOk] = useState(0); const [err, setErr] = useState("");
  const parsed = text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => (l.includes("\t") ? l.split("\t") : l.split(",")).map((s) => s.trim()));
  // 아이디 또는 이메일 허용. 마스터가 아니면 admin 역할 행은 제외
  const valid = parsed.filter((r) => r[0] && (canMakeAdmin || (r[1] ?? "brand") !== "admin"));
  async function run() {
    if (!valid.length) { setErr(T("등록할 행이 없습니다")); return; }
    setBusy(true); setErr(""); setOk(0);
    const { data: { session } } = await getSupabase().auth.getSession();
    if (!session) { setErr(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)")); setBusy(false); return; }
    for (const r of valid) {
      const [email, role = "brand", scope = "", password = genPassword()] = r;
      const finalScope = role === "admin" ? "81degree" : scope;
      const res = await fetch("/api/invite", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ email, role, scope: finalScope, password }) });
      if (res.ok) setOk((v) => v + 1);
    }
    setBusy(false); onSaved(); onClose();
  }
  return (
    <Modal title={T("계정 일괄 등록")} onClose={onClose} width={540}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy || !valid.length} onClick={run}>{busy ? `${T("등록 중…")} (${ok}/${valid.length})` : `${valid.length}${T("개 등록")}`}</button></>}>
      <div style={{ fontSize: 12.5, color: "var(--faint)", marginBottom: 8 }}>
        {T("한 줄에 한 계정 (탭 또는 콤마 구분). 비밀번호 생략 시 자동 생성됩니다.")}<br />
        {T("순서:")} <b>{T("아이디/이메일 · 역할(admin/brand/creator) · 소속 · 비밀번호")}</b>
      </div>
      <textarea style={{ ...inp, minHeight: 160, fontFamily: "var(--mono)", fontSize: 12.5 }}
        placeholder={"abib_kim\tbrand\tabib\nmerumi\tcreator\tmerumi"}
        value={text} onChange={(e) => setText(e.target.value)} />
      <div className="note" style={{ marginTop: 8 }}>{T("인식된 행:")} <b className="num">{valid.length}</b></div>
      {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 10 }}>{err}</div>}
    </Modal>
  );
}

function PasswordModal({ account, onClose }: { account: AccountRow; onClose: () => void }) {
  const [pw, setPw] = useState(genPassword());
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [ok, setOk] = useState(false);
  async function save() {
    if (pw.length < 6) { setErr(T("비밀번호는 6자 이상")); return; }
    setBusy(true); setErr("");
    try {
      const { data: { session } } = await getSupabase().auth.getSession();
      if (!session) { setErr(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)")); setBusy(false); return; }
      const res = await fetch("/api/account/password", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ id: account.id, password: pw }) });
      const j = await res.json().catch(() => ({}));
      setBusy(false);
      if (!res.ok) { setErr(j.error || T("변경 실패")); return; }
      setOk(true);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  return (
    <Modal title={T("비밀번호 변경")} onClose={onClose} width={420}
      footer={ok ? <button className="btn acc" onClick={onClose}>{T("완료")}</button>
        : <><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy} onClick={save}>{busy ? T("변경 중…") : T("변경")}</button></>}>
      <div className="note" style={{ marginBottom: 12 }}>{displayId(account.email)} · {account.scope}</div>
      {ok ? <div style={{ background: "var(--surface-2)", borderRadius: 10, padding: "12px 14px", fontFamily: "var(--mono)", fontSize: 13, lineHeight: 1.9 }}>
        <div style={{ color: "var(--accent-ink)", fontFamily: "var(--body)", marginBottom: 6 }}>{T("✓ 비밀번호가 변경되었습니다. 담당자에게 전달하세요.")}</div>
        <div>{T("아이디:")} {displayId(account.email)}</div>
        <div>{T("비밀번호:")} {pw}</div>
      </div> : <>
        <Field label={T("새 비밀번호")}>
          <div style={{ display: "flex", gap: 8 }}>
            <input style={inp} value={pw} onChange={(e) => setPw(e.target.value)} />
            <button className="btn sm" onClick={() => setPw(genPassword())}>{T("자동생성")}</button>
          </div>
        </Field>
        {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 8 }}>{err}</div>}
      </>}
    </Modal>
  );
}

function genPassword() {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let s = ""; for (let i = 0; i < 10; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
function InviteModal({ onClose, onSaved, creators, brands, canMakeAdmin }: { onClose: () => void; onSaved: () => void; creators: Creator[]; brands?: Brand[]; canMakeAdmin?: boolean }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "brand" | "creator" | "ahchannel">("brand");
  const [scope, setScope] = useState("abib");
  const [password, setPassword] = useState(genPassword());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState(false);
  const creatorNames = creators.filter((c) => !isHiddenCreator(c)).map((c) => c.name); // 소속 후보: 종료·휴면 CC 제외
  const brandNames = brands?.length ? brands.map((b) => b.name) : ALL_BRANDS;
  const scopes = role === "admin" ? ["81degree"] : role === "ahchannel" ? ["ah!channel"] : role === "brand" ? brandNames : (creatorNames.length ? creatorNames : ["hina"]);
  const finalScope = role === "admin" ? "81degree" : role === "ahchannel" ? "ah!channel" : scope;
  async function save() {
    if (!email.trim()) { setErr(T("이메일을 입력해주세요")); return; }
    if (role !== "admin" && role !== "ahchannel" && !scope.trim()) { setErr(T("소속을 입력해주세요")); return; }
    if (password.length < 6) { setErr(T("비밀번호는 6자 이상")); return; }
    if (supabaseConfigured()) {
      setBusy(true); setErr("");
      const { data: { session } } = await getSupabase().auth.getSession();
      if (!session) { setErr(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)")); setBusy(false); return; }
      const res = await fetch("/api/invite", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ email: email.trim(), role, scope: finalScope, password }),
      });
      const j = await res.json().catch(() => ({}));
      setBusy(false);
      if (!res.ok) { setErr(j.error || T("생성 실패")); return; }
      setOk(true); onSaved();
      return;
    }
    ACCOUNTS.push({ email: email.trim(), role, scope: finalScope, status: "active", lastLogin: null });
    onSaved(); onClose();
  }
  return (
    <Modal title={T("계정 생성")} onClose={onClose} width={440}
      footer={ok ? <button className="btn acc" onClick={onClose}>{T("완료")}</button>
        : <><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy} onClick={save}>{busy ? T("생성 중…") : T("계정 생성")}</button></>}>
      {ok ? <div>
        <div className="note" style={{ color: "var(--accent-ink)", marginBottom: 12 }}>{T("✓ 계정 생성 완료 — 아래 정보를 담당자에게 전달하세요.")}</div>
        <div style={{ background: "var(--surface-2)", borderRadius: 10, padding: "12px 14px", fontFamily: "var(--mono)", fontSize: 13, lineHeight: 1.9 }}>
          <div>{T("사이트:")} https://cc-os.81degree.com</div>
          <div>{T("아이디:")} {email}</div>
          <div>{T("비밀번호:")} {password}</div>
          <div>{T("권한:")} {role === "brand" ? finalScope + T(" 브랜드") : role === "creator" ? finalScope + T(" 크리에이터") : role === "ahchannel" ? T("ah!channel 에디터") : T("관리자")}</div>
        </div>
        <button className="btn sm" style={{ marginTop: 10 }} onClick={() => navigator.clipboard?.writeText(`${T("사이트:")} https://cc-os.81degree.com\n${T("아이디:")} ${email}\n${T("비밀번호:")} ${password}`)}>{T("복사")}</button>
      </div> : <>
        <Field label={T("아이디 또는 이메일")}><input style={inp} type="text" placeholder={T("아이디 (예: abib_kim)")} value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
          <Field label={T("역할")}><select style={inp} value={role} onChange={(e) => { const r = e.target.value as "admin" | "brand" | "creator" | "ahchannel"; setRole(r); setScope(r === "brand" ? (brandNames[0] ?? "") : ""); }}>{canMakeAdmin && <option value="admin">{T("관리자")}</option>}<option value="brand">{T("브랜드")}</option><option value="creator">{T("크리에이터")}</option><option value="ahchannel">{T("ah!channel 에디터")}</option></select></Field>
          <Field label={T("소속")}>
            {role === "admin"
              ? <input style={inp} value="81degree" disabled />
              : <><input style={inp} list="scopeOptions" value={scope} onChange={(e) => setScope(e.target.value)} placeholder={role === "creator" ? T("크리에이터명 (신규 입력 가능)") : T("브랜드명 (신규 입력 가능)")} />
                <datalist id="scopeOptions">{scopes.map((s) => <option key={s} value={s} />)}</datalist></>}
          </Field>
        </div>
        <Field label={T("비밀번호 (담당자에게 전달)")}>
          <div style={{ display: "flex", gap: 8 }}>
            <input style={inp} value={password} onChange={(e) => setPassword(e.target.value)} />
            <button className="btn sm" onClick={() => setPassword(genPassword())}>{T("자동생성")}</button>
          </div>
        </Field>
        <div style={{ fontSize: 12, color: "var(--faint)" }}>{T("이메일 발송 없이 계정 생성 + 역할·소속 자동 연결. 생성 후 이메일·비번을 담당자에게 직접 전달하세요.")}</div>
        {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 10 }}>{err}</div>}
      </>}
    </Modal>
  );
}

// 계약 관리 알림 (계약 열람자 3명에게만 전달됨): 30일 이내 만료 · 미서명 · 계약서 링크 없음 · 「예정」 적용 7일 이내
const ALERT_LABEL: Record<ContractAlert["kind"], string> = { overdue: "종료 처리 또는 재계약 등록이 필요합니다", expiring: "30일 이내 만료", unsigned: "미서명", nodoc: "계약서 링크 없음", scheduled: "예정된 변경 7일 이내" };
function ContractAlertBox({ alerts, onOpen }: { alerts: ContractAlert[]; onOpen?: () => void }) {
  const kinds = (["overdue", "expiring", "unsigned", "scheduled", "nodoc"] as const).filter((k) => alerts.some((a) => a.kind === k));
  const summary = kinds.map((k) => `${T(ALERT_LABEL[k])} ${alerts.filter((a) => a.kind === k).length}`).join(" · ");
  return (
    <FoldBox style={{ padding: "10px 14px", borderRadius: 11, background: "var(--warning-weak)", borderLeft: "3px solid var(--warning)", marginBottom: 16, fontSize: 12.5 }}
      color="var(--warning)" summary={<>🔒 {T("계약 알림")} · {summary}</>}
      title={<div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 13, marginBottom: 6 }}>🔒 {T("계약 알림")} <span style={{ fontWeight: 500, color: "var(--muted)", fontSize: 11.5 }}>({T("계약 관리 열람자에게만 보여요")})</span>
        {onOpen && <button className="btn sm" style={{ marginLeft: "auto" }} onClick={onOpen}>{T("계약 관리")} →</button>}</div>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {kinds.map((k) => <div key={k}><b>{T(ALERT_LABEL[k])}</b>: {alerts.filter((a) => a.kind === k).map((a) => `${a.code ? a.code + " " : ""}${a.name}${a.days != null ? (a.days < 0 ? ` (D+${-a.days})` : ` (D-${a.days})`) : ""}`).join(", ")}</div>)}
      </div>
    </FoldBox>
  );
}

// 계약 리스크 자동 감지 (실데이터 규칙) — 슬랙/이메일 알림의 공통 소스
export interface RiskItem { level: "critical" | "warning" | "info"; t: string; s: string }
export function computeRisks(d: Bundle): RiskItem[] {
  const now = new Date();
  const todayMonth = now.toISOString().slice(0, 7);
  const daysUntil = (ds?: string | null) => ds ? Math.round((new Date(ds).getTime() - now.getTime()) / 86400000) : null;
  const risks: RiskItem[] = [];
  // 1) Instagram 연동 이슈
  for (const c of d.creators) {
    if (c.ig?.status === "expired" || c.ig?.status === "revoked")
      risks.push({ level: "critical", t: `${withCode(c.name)} — ${T("Instagram 연동")} ${c.ig.status === "expired" ? T("만료") : T("해지")}`, s: T("자동 수집 중단. 재연동 요청 필요.") });
    else { const du = daysUntil(c.ig?.expiresAt); if (du != null && du <= 14) risks.push({ level: du < 0 ? "critical" : "warning", t: `${withCode(c.name)} — IG ${T("토큰")} ${du < 0 ? T("만료 경과") : `${T("만료")} D-${du}`}`, s: T("연동 갱신이 필요합니다.") }); }
  }
  // 2) 크리에이터 계약 종료 임박 (D-30)
  for (const c of d.creators) { const du = daysUntil(c.contractEnd); if (du != null && du <= 30) risks.push({ level: du < 0 ? "critical" : "warning", t: `${withCode(c.name)} — ${T("계약")} ${du < 0 ? T("만료됨") : T("종료 임박")} (${c.contractEnd})`, s: du < 0 ? T("재계약 또는 정리 확인 필요.") : `D-${du}. ${T("재계약 검토 권장.")}` }); }
  // 3) 브랜드 계약 종료월 도래
  for (const b of d.brands) { if (b.contractEnd && b.contractEnd <= todayMonth) risks.push({ level: "warning", t: `${b.name} — ${T("브랜드 계약 종료월")} (${b.contractEnd})`, s: T("연장 여부 확인이 필요합니다.") }); }
  // 4) 이번 달 브랜드 배정 미달
  for (const b of d.brands) {
    // 월별 계약(contracts)이 있으면 그 값을, 없으면 계약기간 내 브랜드 기본값을 기준으로 봄
    const mc = d.contracts.find((c) => c.brandId === b.name && c.yearMonth === todayMonth);
    const inPeriod = (!b.contractStart || b.contractStart <= todayMonth) && (!b.contractEnd || b.contractEnd >= todayMonth);
    const target = mc ? mc.quota : (inPeriod ? b.monthlyQuota : null);
    if (target == null || target <= 0) continue;
    const assigned = d.assignments.filter((a) => a.brandId === b.name && a.yearMonth === todayMonth).reduce((s, a) => s + a.quota, 0);
    if (assigned < target) risks.push({ level: "warning", t: `${b.name} — ${+todayMonth.slice(5)}${T("월 배정 미달")} (${assigned}/${target})`, s: `${target - assigned}${T("건 미배정. 배정 관리에서 채워주세요.")}` });
  }
  // 5) 납기 임박·경과 PR 안건
  for (const dl of d.deals) { if (dl.step >= 5 || dl.droppedAt) continue; const du = daysUntil(dl.dueDate); if (du != null && du <= 3) risks.push({ level: du < 0 ? "critical" : "warning", t: `${dl.title} · ${withCode(dl.creatorName)} — ${T("납기")} ${du < 0 ? T("경과") : `D-${du}`}`, s: `${dl.client} · ${T("현재 단계:")} ${DEAL_STEPS[dl.step]}` }); }
  const order = { critical: 0, warning: 1, info: 2 };
  return risks.sort((a, b) => order[a.level] - order[b.level]);
}
function RiskList({ d }: { d: Bundle }) {
  const risks = computeRisks(d);
  const color: Record<string, string> = { critical: "var(--critical)", warning: "var(--warning)", info: "var(--muted)" };
  const label: Record<string, string> = { critical: T("긴급"), warning: T("주의"), info: T("정보") };
  if (!risks.length) return <div className="placeholder">{T("현재 감지된 계약 리스크가 없습니다. ✓")}</div>;
  return (<>
    <div className="grid-kpi" style={{ marginBottom: 16 }}>
      <Kpi lab={T("전체 리스크")} val={String(risks.length)} />
      <Kpi lab={T("긴급")} val={String(risks.filter((r) => r.level === "critical").length)} />
      <Kpi lab={T("주의")} val={String(risks.filter((r) => r.level === "warning").length)} />
    </div>
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {risks.map((r, i) => (<div key={i} className="card pad" style={{ borderLeft: `3px solid ${color[r.level]}` }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}><span className="chip" style={{ marginRight: 8, color: color[r.level] }}>{label[r.level]}</span>{r.t}</div>
        <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 4 }}>{r.s}</div></div>))}
    </div>
  </>);
}

/* ── DEAL LIST (admin & creator 공용) ───── */
// 단계 라벨(키=한국어 원문). 모듈 로드 시 T()를 부르면 언어가 'ko'로 굳어(freeze) JA모드에서 한국어가 남으므로,
// Proxy로 "접근(렌더) 시점"에 번역한다. deal.step은 정수 인덱스라 필터·정렬·저장에는 영향 없음.
const DEAL_STEPS_KO = ["인입", "매니저 검토", "크리에이터 협의", "의뢰사 전달", "계약 성사", "제작·업로드", "청구서 발행", "입금 확인", "CC 입금 완료"];
const DEAL_STEPS: readonly string[] = new Proxy(DEAL_STEPS_KO, {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(target: any, prop) { const v = target[prop]; return typeof v === "string" ? T(v) : v; },
});
// PR 안건 등록자 배지 — AI/메일 자동등록은 🤖, 사람은 👤+이름
function RegBadge({ by }: { by?: string | null }) {
  if (!by) return <span style={{ color: "var(--faint)" }}>—</span>;
  const isAI = /자동|ai|메일|自動/i.test(by);
  const name = by.includes("@") ? by.split("@")[0] : by;
  return <span className={`chip ${isAI ? "p-acc" : ""}`} title={by} style={{ gap: 4 }}>{isAI ? "🤖" : "👤"} {isAI ? T("AI") : name}</span>;
}

// 모바일 폭 감지(860px 이하 = CSS 브레이크포인트와 일치). PC에는 영향 없음.
function useIsMobile(maxWidth = 860) {
  const [m, setM] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width:${maxWidth}px)`);
    const on = () => setM(mq.matches); on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [maxWidth]);
  return m;
}

// 화면 위쪽 알림 상자: PC는 지금처럼 펼친 그대로, 휴대폰(860px 이하)은 한 줄 요약으로 접고 누르면 펼침/접힘.
function FoldBox({ style, title, summary, color, children }: { style: React.CSSProperties; title: React.ReactNode; summary: React.ReactNode; color: string; children: React.ReactNode }) {
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  if (!mobile) return <div style={style}>{title}{children}</div>;
  return (
    <div style={style}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, width: "100%", padding: 0, margin: open ? "0 0 8px" : 0, border: 0, background: "none", cursor: "pointer", fontFamily: "inherit", fontWeight: 700, fontSize: 13, color, textAlign: "left", whiteSpace: "normal", overflowWrap: "anywhere" }}>
        <span>{summary}</span>
        <span aria-hidden style={{ flexShrink: 0 }}>{open ? "▾" : "▸"}</span>
      </button>
      {open && children}
    </div>
  );
}

/* ── PR 안건 진행 관리 표시 (외부PR 정기체크가 채우는 칸 · 관리자 화면 전용) ──
   크리에이터·브랜드 화면(readonly)에는 쓰지 않음 — 내부용 문구라서. */
const BALL_KO: Record<BallHolder, string> = { us: "우리", creator: "크리에이터", client: "의뢰사", accounting: "경리" };
type FollowFilter = "" | "us" | "stale" | "due" | "check";
// 멈춤: 마지막 활동 후 3일↑ 노랑 / 7일↑ 빨강. 단계 6(청구서 발행)·7(입금 확인)은 입금 대기라 14일 / 30일. 단계 8·드랍은 표시 안 함.
function dealStale(dl: Deal): { level: 0 | 1 | 2; days: number } {
  if (dl.droppedAt || dl.step >= 8 || !dl.lastActivityAt) return { level: 0, days: 0 };
  const t = Date.parse(dl.lastActivityAt);
  if (isNaN(t)) return { level: 0, days: 0 };
  const days = Math.max(0, Math.floor((Date.now() - t) / 86400000));
  const [y, r] = dl.step === 6 || dl.step === 7 ? [14, 30] : [3, 7];
  return { level: days >= r ? 2 : days >= y ? 1 : 0, days };
}
// 기한: 지났으면 2(빨강), 오늘·내일이면 1(주황)
function dealDue(dl: Deal): { level: 0 | 1 | 2; diff: number | null } {
  if (!dl.nextActionDue) return { level: 0, diff: null };
  const diff = schedDayDiff(dl.nextActionDue, localToday());
  return { level: diff < 0 ? 2 : diff <= 1 ? 1 : 0, diff };
}
function followMatch(dl: Deal, f: FollowFilter): boolean {
  if (f === "us") return dl.ballHolder === "us";
  if (f === "stale") return dealStale(dl).level > 0;
  if (f === "due") return dealDue(dl).level > 0;
  if (f === "check") return !!dl.needsCheck;
  return true;
}
function StaleDot({ dl }: { dl: Deal }) {
  const s = dealStale(dl);
  if (!s.level) return null;
  const label = `${s.days}${T("일째 변화 없음")}`;
  return <span className={`dl-dot ${s.level === 2 ? "r" : "y"}`} title={label} role="img" aria-label={label} />;
}
function BallBadge({ b }: { b?: BallHolder | null }) {
  if (!b) return <span style={{ color: "var(--faint)" }}>—</span>;
  return <span className={`dl-ball ${b}`}>{T(BALL_KO[b] ?? b)}</span>;
}
function DueText({ dl }: { dl: Deal }) {
  const { level, diff } = dealDue(dl);
  if (!dl.nextActionDue || diff == null) return null;
  const tail = diff < 0 ? ` ${T("지남")}` : diff === 0 ? ` ${T("오늘")}` : diff === 1 ? ` ${T("내일")}` : "";
  return <span className={`dl-due${level === 2 ? " r" : level === 1 ? " o" : ""}`} title={ymd(dl.nextActionDue)}>{T("기한")} {md2(dl.nextActionDue)}{tail}</span>;
}
const MailIcon = () => <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>;
const ChatIcon = () => <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" /><path d="M9.5 10h5M9.5 13.5h3" /></svg>;
function ThreadLinks({ dl }: { dl: Deal }) {
  if (!dl.gmailThreadUrl && !dl.slackThreadUrl) return null;
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  return <span className="dl-links">
    {dl.gmailThreadUrl && <a className="dl-link" href={dl.gmailThreadUrl} target="_blank" rel="noreferrer" onClick={stop} title={T("메일 스레드 열기")} aria-label={T("메일 스레드 열기")}><MailIcon /></a>}
    {dl.slackThreadUrl && <a className="dl-link" href={dl.slackThreadUrl} target="_blank" rel="noreferrer" onClick={stop} title={T("슬랙 스레드 열기")} aria-label={T("슬랙 스레드 열기")}><ChatIcon /></a>}
  </span>;
}
// 휴대폰 카드 1장 = 안건 1건. 누르면 상세(편집 창).
function MobileDealCard({ dl, step, onOpen, showStale = true }: { dl: Deal; step: string; onOpen: () => void; showStale?: boolean }) {
  return (
    <div className="dl-card" role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }}
      style={dl.droppedAt ? { opacity: 0.55 } : undefined}>
      <div className="dl-card-l1">{showStale && <StaleDot dl={dl} />}<span className="dl-no">{dl.prSeq ? "PR-" + String(dl.prSeq).padStart(3, "0") : "—"}</span><b className="clamp1">{dl.title}</b></div>
      <div className="dl-card-l2 clamp1">{withCode(dl.creatorName)} · {dl.client}</div>
      <div className="dl-card-l3">
        {dl.droppedAt && <span className="chip" style={{ color: "var(--critical)", fontWeight: 700 }}>{T("드랍")}</span>}
        <span className={`pill ${dl.step >= 4 ? "p-ok" : "p-plan"}`}><span className="d" />{step}</span>
        {dl.ballHolder && <BallBadge b={dl.ballHolder} />}
        <DueText dl={dl} />
      </div>
      {dl.needsCheck && <div className="dl-card-check">⚠ {T("확인 필요")}</div>}
      <div className="dl-card-l4">
        <div className="clamp2" style={{ flex: 1, minWidth: 0, color: dl.nextAction ? "var(--ink)" : "var(--faint)" }}>{dl.nextAction || T("다음 할 일 없음")}</div>
        <ThreadLinks dl={dl} />
      </div>
    </div>
  );
}

export function DealList({ deals, contents, readonly, creators, channel = "cc" }: { deals: Deal[]; contents: Content[]; readonly?: boolean; creators?: Creator[]; channel?: "cc" | "ahchannel" }) {
  const [, setTick] = useState(0);
  const [edit, setEdit] = useState<Deal | null | undefined>(undefined);
  const [invoice, setInvoice] = useState<Deal | null>(null);
  const [fStep, setFStep] = useState(""); const [fManager, setFManager] = useState(""); const [fCreator, setFCreator] = useState(""); const [q, setQ] = useState("");
  const [fMonth, setFMonth] = useState(""); const [sortBy, setSortBy] = useState<"recv_asc" | "recv_desc" | "due_desc" | "due_asc" | "step" | "next_due">("recv_desc");
  const [fFollow, setFFollow] = useState<FollowFilter>(""); // 진행 관리 필터(관리자 전용)
  // ah!channel 안건은 정기체크가 관리하지 않아 마지막 활동이 갱신되지 않음 → 멈춤 점·「멈춘 안건」 필터를 숨김
  const showStale = !readonly && channel !== "ahchannel";
  const effFollow: FollowFilter = !showStale && fFollow === "stale" ? "" : fFollow; // 화면을 옮겨도 숨긴 필터가 남지 않게
  const [view, setView] = useState<"list" | "card">("list");
  const mobile = useIsMobile();
  const effView = mobile ? "card" : view; // 모바일에서는 카드뷰 강제(표 가로 잘림 방지)
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [showDropped, setShowDropped] = useState(false); // 「드랍 포함 보기」
  const [busyDrop, setBusyDrop] = useState<string | null>(null);
  const STEPS = DEAL_STEPS;
  // 見送り/드랍 안건은 기본 목록·숫자에서 빼고, 「드랍 포함 보기」를 켰을 때만 흐리게 보여줌
  const droppedCount = deals.filter((d) => d.droppedAt).length;
  const base = showDropped ? deals : deals.filter((d) => !d.droppedAt);
  async function dropDeal(dl: Deal) {
    const r = window.prompt(`${prNo(dl)} ${dl.title}\n${T("드랍(見送り) 이유를 짧게 적어 주세요. (필수)")}\n${T("예: 의뢰사 취소, 연락 두절, 조건 불일치")}`, "");
    if (r === null) return; // 취소
    const reason = r.trim();
    if (!reason) { alert(T("드랍 이유를 입력해야 드랍할 수 있어요.")); return; }
    setBusyDrop(dl.id);
    try {
      const res = await setDealDropped(dl.id, true, reason);
      dl.droppedAt = res.droppedAt; dl.droppedReason = res.droppedReason;
      setSel((s) => { const n = new Set(s); n.delete(dl.id); return n; });
    } catch (e) { alert(T("드랍 실패: ") + (e as Error).message); }
    finally { setBusyDrop(null); setTick((t) => t + 1); }
  }
  async function undropDeal(dl: Deal) {
    const r = window.prompt(`${prNo(dl)} ${dl.title}\n${T("진행 중으로 되돌릴까요? 되돌리는 이유가 있으면 적어 주세요. (선택)")}`, "");
    if (r === null) return; // 취소
    setBusyDrop(dl.id);
    try {
      const res = await setDealDropped(dl.id, false, r.trim());
      dl.droppedAt = res.droppedAt; dl.droppedReason = res.droppedReason;
    } catch (e) { alert(T("되돌리기 실패: ") + (e as Error).message); }
    finally { setBusyDrop(null); setTick((t) => t + 1); }
  }
  const DroppedBadge = ({ dl }: { dl: Deal }) => dl.droppedAt
    ? <span className="chip" title={`${T("드랍 이유")}: ${dl.droppedReason ?? "—"} (${ymd(dl.droppedAt.slice(0, 10))})`} style={{ flex: "none", color: "var(--critical)", fontWeight: 700 }}>{T("드랍")}</span>
    : null;
  const DropBtn = ({ dl }: { dl: Deal }) => dl.droppedAt
    ? <button className="btn sm" disabled={busyDrop === dl.id} onClick={() => undropDeal(dl)}>↩ {T("되돌리기")}</button>
    : <button className="btn sm" disabled={busyDrop === dl.id} style={{ color: "var(--muted)" }} onClick={() => dropDeal(dl)} title={T("삭제하지 않고 진행 중 목록에서 빼요")}>{T("見送り/드랍")}</button>;
  const recvDate = (d: Deal) => d.receivedDate || d.createdAt || "";
  const dueDateOf = (d: Deal) => d.dueDate || d.uploadDate || "";
  const dealDate = (d: Deal) => d.uploadDate || d.dueDate || "";
  const dealMonth = (d: Deal) => dealDate(d).slice(0, 7);
  const isDone = (d: Deal) => !!d.contentId || (d.step >= 5 && !!d.uploadDate); // 콘텐츠 업로드 완료
  const managers = [...new Set(base.map((d) => d.manager).filter(Boolean))] as string[];
  const dealCreators = [...new Set(base.map((d) => d.creatorName))];
  const months = [...new Set(base.map(dealMonth).filter(Boolean))].sort().reverse();
  let list = base.filter((d) =>
    (fStep === "" || d.step === +fStep) && (!fManager || d.manager === fManager) && (!fCreator || d.creatorName === fCreator) &&
    (!fMonth || dealMonth(d) === fMonth) && (readonly || followMatch(d, effFollow)) &&
    (!q || d.title.toLowerCase().includes(q.toLowerCase()) || d.client.toLowerCase().includes(q.toLowerCase())));
  list = [...list].sort((a, b) => {
    if (sortBy === "step") return b.step - a.step;
    if (sortBy === "next_due") { // 다음 할 일 기한 빠른 순 (기한 없으면 뒤로)
      const na = a.nextActionDue || "", nb = b.nextActionDue || "";
      if (!na && !nb) return 0; if (!na) return 1; if (!nb) return -1;
      return na.localeCompare(nb);
    }
    const useRecv = sortBy.startsWith("recv");
    const da = useRecv ? recvDate(a) : dueDateOf(a), db = useRecv ? recvDate(b) : dueDateOf(b);
    if (!da && !db) return 0; if (!da) return 1; if (!db) return -1; // 날짜 없으면 뒤로
    return sortBy.endsWith("asc") ? da.localeCompare(db) : db.localeCompare(da);
  });
  // 안건 번호 — 영구 번호(pr_seq): 삭제해도 결번 유지·재사용 없음 (REQ-022)
  const prNo = (dl: Deal) => dl.prSeq ? "PR-" + String(dl.prSeq).padStart(3, "0") : "—";
  // 의뢰사 공개 대시보드 열기(없으면 관리자만 생성) — Phase A
  async function shareOpen(dl: Deal) {
    try { const url = await getDealShareUrl(dl.id, dl.shareToken); dl.shareToken = url.split("/pr/")[1] ?? dl.shareToken; setTick((t) => t + 1); window.open(url, "_blank"); }
    catch (e) { alert(T("공유 링크 생성 실패: ") + (e as Error).message); }
  }
  const DashBtn = ({ dl }: { dl: Deal }) => dl.shareToken
    ? <a className="btn sm" href={`/pr/${dl.shareToken}`} target="_blank" rel="noreferrer" title={T("의뢰사 공유 대시보드")}>🔗 {T("대시보드")}</a>
    : (!readonly ? <button className="btn sm" onClick={() => shareOpen(dl)} title={T("의뢰사 공유 대시보드")}>🔗 {T("대시보드")}</button> : <span style={{ color: "var(--faint)", fontSize: 11 }}>—</span>);
  // 단계별 요약
  const counts = STEPS.map((_, i) => base.filter((d) => d.step === i).length);
  // 납기 지연/임박 감지 (업로드 전 step<5 & 납기일 기준)
  const dueDays = (dl: Deal) => dl.dueDate ? Math.round((new Date(dl.dueDate).getTime() - Date.now()) / 86400000) : null;
  const atRisk = deals.filter((dl) => dl.step < 5 && !dl.droppedAt && dueDays(dl) != null && (dueDays(dl) as number) <= 3)
    .sort((a, b) => (dueDays(a) as number) - (dueDays(b) as number));
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allChecked = list.length > 0 && list.every((dl) => sel.has(dl.id));
  async function bulkDelete() {
    const targets = list.filter((dl) => sel.has(dl.id));
    if (!targets.length || !confirm(`${T("선택한")} ${targets.length}${T("건의 PR 안건을 삭제할까요? 되돌릴 수 없습니다.")}`)) return;
    try { for (const dl of targets) { await deleteDeal(dl.id); const i = deals.indexOf(dl); if (i >= 0) deals.splice(i, 1); } setSel(new Set()); setTick((t) => t + 1); }
    catch (e) { alert(T("삭제 실패: ") + (e as Error).message); setTick((t) => t + 1); }
  }

  return (
    <>
      {!readonly && <div className="sec-h" style={{ marginTop: 0 }}><h2>{channel === "ahchannel" ? T("ah!channel PR 안건 관리") : T("PR 안건 관리")}</h2>
        <span style={{ display: "flex", gap: 8 }}>
          {sel.size > 0 && <button className="btn" style={{ color: "var(--critical)", borderColor: "var(--critical)" }} onClick={bulkDelete}>{T("선택 삭제")} ({sel.size})</button>}
          {!mobile && <button className="btn" onClick={() => setView(view === "list" ? "card" : "list")}>{view === "list" ? T("카드 보기") : T("목록 보기")}</button>}
          <button className="btn" onClick={async () => { try { await exportDealsXlsx(); } catch (e) { alert(T("엑셀 출력 실패: ") + (e as Error).message); } }}>⬇ {T("엑셀 출력")}</button>
          <button className="btn acc" onClick={() => setEdit(null)}>+ {T("안건 추가")}</button>
        </span></div>}
      {!readonly && atRisk.length > 0 && <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--critical)" }}>⚠ {T("납기 지연·임박 PR 안건")} ({atRisk.length})</div>
        {atRisk.map((dl) => { const du = dueDays(dl) as number; const over = du < 0;
          return <button key={dl.id} onClick={() => setEdit(dl)} style={{ textAlign: "left", display: "flex", gap: 8, alignItems: "center", padding: "7px 10px", borderRadius: 8, background: "var(--surface-2)", borderLeft: `3px solid ${over ? "var(--critical)" : "var(--warning)"}`, fontSize: 12.5, border: 0, cursor: "pointer", width: "100%" }}>
            <b>{dl.title}</b><span style={{ color: "var(--faint)" }}>· {dl.client} · {withCode(dl.creatorName)}</span>
            <span style={{ marginLeft: "auto", color: over ? "var(--critical)" : "var(--warning)", fontWeight: 700 }}>{over ? `${T("납기 경과")} ${-du}${T("일")}` : du === 0 ? T("오늘 납기") : `D-${du}`}</span>
          </button>; })}
      </div>}
      {!readonly && (
        <div className="dl-chips" role="group" aria-label={T("진행 관리 필터")} style={{ marginBottom: 8 }}>
          {([["", T("전체"), base.length], ["us", T("우리 차례"), base.filter((d) => followMatch(d, "us")).length],
            ["stale", T("멈춘 안건"), base.filter((d) => followMatch(d, "stale")).length], ["due", T("기한 임박"), base.filter((d) => followMatch(d, "due")).length],
            ["check", T("확인 필요"), base.filter((d) => followMatch(d, "check")).length]] as [FollowFilter, string, number][]).filter(([k]) => showStale || k !== "stale").map(([k, label, n]) => (
            <button key={k || "all"} type="button" aria-pressed={effFollow === k} className={`chip dl-fchip ${effFollow === k ? "p-acc" : ""}`} onClick={() => setFFollow(k)}>{label} {n}</button>
          ))}
        </div>
      )}
      {!readonly && (
        <div className="dl-chips" style={{ marginBottom: 14 }}>
          <button className={`chip ${fStep === "" ? "p-acc" : ""}`} style={{ cursor: "pointer", border: 0 }} onClick={() => setFStep("")}>{T("전체")} {base.length}</button>
          {STEPS.map((s, i) => (
            <button key={i} className={`chip ${fStep === String(i) ? "p-acc" : ""}`} style={{ cursor: "pointer", border: 0 }} onClick={() => setFStep(fStep === String(i) ? "" : String(i))}>{s} {counts[i]}</button>
          ))}
        </div>
      )}
      {!readonly && (
        <div className="filterbar">
          <select value={fMonth} onChange={(e) => setFMonth(e.target.value)}><option value="">{T("전체 월")}</option>{months.map((m) => <option key={m} value={m}>{m.slice(0, 4)}. {+m.slice(5)}{T("월")}</option>)}</select>
          <select value={fManager} onChange={(e) => setFManager(e.target.value)}><option value="">{T("전체 매니저")}</option>{managers.map((m) => <option key={m} value={m}>{m}</option>)}</select>
          <select value={fCreator} onChange={(e) => setFCreator(e.target.value)}><option value="">{T("전체 크리에이터")}</option>{dealCreators.map((c) => <option key={c} value={c}>{c}</option>)}</select>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
            <option value="recv_desc">{T("인입일 최신순")}</option>
            <option value="recv_asc">{T("인입일 오래된순")}</option>
            <option value="due_desc">{T("납기 최신순")}</option>
            <option value="due_asc">{T("납기 오래된순")}</option>
            <option value="step">{T("진행 단계순")}</option>
            <option value="next_due">{T("다음 할 일 기한 빠른순")}</option>
          </select>
          <input placeholder={T("안건·의뢰사 검색")} value={q} onChange={(e) => setQ(e.target.value)} />
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--muted)", whiteSpace: "nowrap", cursor: "pointer" }}>
            <input type="checkbox" checked={showDropped} onChange={(e) => setShowDropped(e.target.checked)} /> {T("드랍 포함 보기")} ({droppedCount})
          </label>
          <span className="count">{list.length}{T("건")}</span>
        </div>
      )}
      {!list.length ? <div className="placeholder">{readonly ? T("진행 중인 PR 안건이 없어요. 새 안건이 정해지면 여기에 표시됩니다.") : T("조건에 맞는 PR 안건이 없어요.")}</div> :
       mobile && readonly ? (
        // 휴대폰(크리에이터): 안건 1건 = 카드 1장 (안건명·의뢰사·납기·단계·PR 비용·대시보드)
        <div className="dl-cards">{list.map((dl) => <CreatorDealCard key={dl.id} dl={dl} />)}</div>
       ) :
       mobile && !readonly ? (
        // 휴대폰(관리자): 안건 1건 = 카드 1장. 「다음 →」·「⋯」는 카드를 눌러 연 상세 화면 안에서.
        <div className="dl-cards">{list.map((dl) => <MobileDealCard key={dl.id} dl={dl} step={STEPS[dl.step]} showStale={showStale} onOpen={() => setEdit(dl)} />)}</div>
       ) :
       effView === "list" ? (
        <div className="tablewrap"><table className={readonly ? undefined : `dl-table ${getLang()}`}><thead><tr>
          {!readonly && <th style={{ width: 34 }}><input type="checkbox" checked={allChecked} onChange={() => setSel(allChecked ? new Set() : new Set(list.map((dl) => dl.id)))} aria-label={T("전체 선택")} /></th>}
          <th>{T("번호")}</th><th>{T("인입일")}</th><th>{T("납기")}</th><th>{T("안건")}</th><th>{T("의뢰사")}</th><th>{T("크리에이터")}</th><th>{T("담당")}</th><th>{T("단계")}</th>{!readonly && <><th>{T("다음 할 일")}</th><th>{T("차례")}</th></>}<th>{T("PR 비용")}</th>{readonly ? <th>{T("대시보드")}</th> : <th></th>}
        </tr></thead><tbody>
          {list.map((dl) => (
            <tr key={dl.id} style={{ ...(!readonly && sel.has(dl.id) ? { background: "var(--accent-weak)" } : {}), ...(dl.droppedAt ? { opacity: 0.5 } : {}) }}>
              {!readonly && <td><input type="checkbox" checked={sel.has(dl.id)} onChange={() => toggle(dl.id)} aria-label={`${dl.title} ${T("선택")}`} /></td>}
              <td className="num" style={{ color: "var(--faint)", whiteSpace: "nowrap", fontWeight: 600 }}>{showStale && <StaleDot dl={dl} />}{prNo(dl)}</td>
              <td className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }} title={dl.receivedDate ? ymd(dl.receivedDate) : undefined}>{md2(dl.receivedDate)}</td>
              <td className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }} title={dl.dueDate ? ymd(dl.dueDate) : undefined}>{md2(dl.dueDate)}</td>
              {/* 안건 칸: 최대 폭 + 2줄까지 (넘치면 …), 배지는 제목 위 한 줄 */}
              <td className="wt-long" style={{ maxWidth: 260, minWidth: readonly ? 160 : 130, cursor: readonly ? "default" : "pointer" }} onClick={() => !readonly && setEdit(dl)} title={dl.title}>
                {(dl.droppedAt || isDone(dl) || dl.type === "ahchannel") && <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2 }}>
                  <DroppedBadge dl={dl} />
                  {isDone(dl) && <span className="pill p-ok" style={{ fontSize: 10, flex: "none" }}><span className="d" />{T("완료")}</span>}
                  {dl.type === "ahchannel" && <span className="chip p-acc" style={{ flex: "none" }}>ah!channel</span>}
                </div>}
                <b className="clamp2">{dl.title}</b>
              </td>
              <td className="wt-long" style={{ color: "var(--muted)", maxWidth: 150 }} title={dl.client}><div className="clamp2">{dl.client}</div></td>
              <td className="wt-long" style={{ maxWidth: 100 }} title={withCode(dl.creatorName)}><div className="clamp2">{withCode(dl.creatorName)}</div></td>
              <td style={{ color: "var(--muted)" }}>{dl.manager}</td>
              <td className="dl-step"><span className={`pill ${dl.step >= 4 ? "p-ok" : "p-plan"}`}><span className="d" />{STEPS[dl.step]}</span></td>
              {!readonly && <>
                {/* 다음 할 일: 2줄까지(넘치면 …, 마우스를 올리면 전체) + 아래에 작게 기한·메일/슬랙 */}
                <td className="wt-long dl-next" title={dl.nextAction ?? undefined}>
                  {dl.needsCheck && <div className="dl-check-mini" title={dl.needsCheckReason ?? undefined}>⚠ {T("확인 필요")}</div>}
                  <div className="clamp2" style={{ color: dl.nextAction ? "var(--ink)" : "var(--faint)" }}>{dl.nextAction || "—"}</div>
                  {(dl.nextActionDue || dl.gmailThreadUrl || dl.slackThreadUrl) && <div className="dl-next-sub"><DueText dl={dl} /><ThreadLinks dl={dl} /></div>}
                </td>
                <td style={{ whiteSpace: "nowrap" }}><BallBadge b={dl.ballHolder} /></td>
              </>}
              <td className="num">{yen(dl.fee)}</td>
              {readonly && <td style={{ whiteSpace: "nowrap" }}><DashBtn dl={dl} /></td>}
              {/* 「다음 →」만 밖에, 대시보드·수정·見送り는 「…」 메뉴 안으로 */}
              {!readonly && <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                {dl.step < 8 && !dl.droppedAt && <button className="btn sm" style={{ marginRight: 2 }} onClick={() => { dl.step++; setTick((t) => t + 1); setDealStep(dl.id, dl.step, dl.step - 1).catch(() => { }); }}>{T("다음")} →</button>}
                <RowMenu items={[
                  dl.shareToken
                    ? { label: `🔗 ${T("대시보드")}`, href: `/pr/${dl.shareToken}`, title: T("의뢰사 공유 대시보드") }
                    : { label: `🔗 ${T("대시보드")}`, onClick: () => shareOpen(dl), title: T("의뢰사 공유 대시보드") },
                  { label: T("수정"), onClick: () => setEdit(dl) },
                  dl.droppedAt
                    ? { label: `↩ ${T("되돌리기")}`, disabled: busyDrop === dl.id, onClick: () => undropDeal(dl) }
                    : { label: T("見送り/드랍"), disabled: busyDrop === dl.id, onClick: () => dropDeal(dl), title: T("삭제하지 않고 진행 중 목록에서 빼요") },
                ]} />
              </td>}
            </tr>
          ))}
        </tbody></table></div>
       ) :
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {list.map((dl) => {
        const ct = dl.contentId ? contents.find((c) => c.id === dl.contentId) : null;
        return (
          <div key={dl.id} className="srow" style={{ marginBottom: 0, ...(dl.droppedAt ? { opacity: 0.55 } : {}) }}>
            {!readonly && <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--faint)", marginBottom: 6 }}>
              <input type="checkbox" checked={sel.has(dl.id)} onChange={() => toggle(dl.id)} /> {T("선택")}</label>}
            <div className="hd">
              <Avatar name={dl.client} size={36} radius={9} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{dl.droppedAt && <span style={{ marginRight: 6, verticalAlign: "middle" }}><DroppedBadge dl={dl} /></span>}{isDone(dl) && <span className="pill p-ok" style={{ fontSize: 10, marginRight: 6, verticalAlign: "middle" }}><span className="d" />{T("완료")}</span>}{dl.title} <span className={`chip ${dl.type === "ahchannel" ? "p-acc" : ""}`} style={{ marginLeft: 4 }}>{dl.type === "ahchannel" ? "ah!channel" : T("개별")}</span></div>
                <div style={{ color: "var(--faint)", fontSize: 12, marginTop: 2, display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}><b style={{ color: "var(--muted)" }}>{prNo(dl)}</b> · {T("인입")} {ymd(dl.receivedDate)} · {T("납기")} {ymd(dl.dueDate)} · {dl.client} · {withCode(dl.creatorName)} · {T("담당")} {dl.manager} · <RegBadge by={dl.registeredBy} /></div>
              </div>
              <span className={`pill ${dl.step >= 4 ? "p-ok" : "p-plan"}`}><span className="d" />{STEPS[dl.step]}</span>
            </div>
            {dl.droppedAt && <div style={{ marginTop: 8, fontSize: 12.5, color: "var(--critical)" }}>{T("드랍 이유")}: {dl.droppedReason || "—"} <span style={{ color: "var(--faint)" }}>({ymd(dl.droppedAt.slice(0, 10))})</span></div>}
            {dl.brief && <div className="callout" style={{ background: "var(--surface-2)", marginTop: 12 }}><div><div className="t" style={{ fontSize: 12 }}>{T("요청 콘텐츠 브리핑")}</div><div className="s">{dl.brief}</div></div></div>}
            <div className="stepper">
              {STEPS.map((s, i) => { const cls = i < dl.step ? "done" : i === dl.step ? "now" : "";
                return <div className={`step ${cls}`} key={i}><span className="dot">{i < dl.step ? "✓" : i + 1}</span><span className="lbl">{s}</span>{i < STEPS.length - 1 && <span className="line" />}</div>; })}
            </div>
            <div className="row" style={{ marginTop: 12, gap: 22, fontSize: 12.5 }}>
              <span>{T("PR 비용")} <b className="num">{yen(dl.fee)}</b></span>
              {!readonly && <span>{T("쉐어")} <b className="num">{dl.shareCompany}:{dl.shareCreator}</b></span>}
              <span>{T("납기")} <b className="num">{md(dl.dueDate ?? undefined)}</b></span>
              <span>{T("업로드")} <b className="num">{md(dl.uploadDate ?? undefined)}</b></span>
            </div>
            {ct && <div className="note" style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}><span>{T("업로드 콘텐츠")}</span><ContentActions c={ct} /></div>}
            <div className="frow" style={{ marginTop: 12, justifyContent: "flex-end", alignItems: "center", gap: 8 }}>
              <DashBtn dl={dl} />
              {!readonly && <>
                {dl.step >= 4 && <button className="btn sm" onClick={() => setInvoice(dl)}>{T("청구서")}</button>}
                {dl.step < 8 && !dl.droppedAt && <button className="btn acc sm" onClick={() => { dl.step++; setTick((t) => t + 1); setDealStep(dl.id, dl.step, dl.step - 1).catch(() => { }); }}>{T("다음 단계")} →</button>}
                <button className="btn sm" onClick={() => setEdit(dl)}>{T("수정")}</button>
                <DropBtn dl={dl} />
              </>}
            </div>
          </div>
        );
      })}
    </div>}
    {edit !== undefined && <DealEditModal deal={edit} deals={deals} contents={contents} creators={creators ?? []} defaultType={channel === "ahchannel" ? "ahchannel" : "creator"} onClose={() => setEdit(undefined)} onSaved={() => setTick((t) => t + 1)} showStale={showStale}
      // 휴대폰에서는 줄 버튼(「다음 →」·「⋯」)을 상세 화면 안에서 보여줌
      mobileActions={mobile && edit ? {
        onNext: edit.step < 8 && !edit.droppedAt ? () => { const dl = edit; dl.step++; setTick((t) => t + 1); setDealStep(dl.id, dl.step, dl.step - 1).catch(() => { }); } : undefined,
        menu: [
          edit.shareToken
            ? { label: `🔗 ${T("대시보드")}`, href: `/pr/${edit.shareToken}`, title: T("의뢰사 공유 대시보드") }
            : { label: `🔗 ${T("대시보드")}`, onClick: () => shareOpen(edit), title: T("의뢰사 공유 대시보드") },
          edit.step >= 4 && { label: T("청구서"), onClick: () => { const dl = edit; setEdit(undefined); setInvoice(dl); } },
          edit.droppedAt
            ? { label: `↩ ${T("되돌리기")}`, disabled: busyDrop === edit.id, onClick: () => { const dl = edit; setEdit(undefined); undropDeal(dl); } }
            : { label: T("見送り/드랍"), disabled: busyDrop === edit.id, onClick: () => { const dl = edit; setEdit(undefined); dropDeal(dl); }, title: T("삭제하지 않고 진행 중 목록에서 빼요") },
        ],
      } : undefined} />}
    {invoice && <InvoiceModal deal={invoice} onClose={() => setInvoice(null)} />}
  </>
  );
}

function InvoiceModal({ deal, onClose }: { deal: Deal; onClose: () => void }) {
  const sec = deal.secondaryFee ?? 0;
  const tax = deal.tax ?? 0;
  const grand = deal.fee + sec + tax;
  const compRev = Math.round(deal.fee * deal.shareCompany / 100);
  const crRev = Math.round(deal.fee * deal.shareCreator / 100);
  const no = `INV-${deal.code ?? deal.id.slice(0, 6)}`;
  return (
    <Modal title={T("청구서")} onClose={onClose} width={560}
      footer={<><button className="btn" onClick={onClose}>{T("닫기")}</button><button className="btn acc" onClick={() => window.print()}>{T("인쇄 / PDF 저장")}</button></>}>
      <div id="invoice" style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 24, background: "var(--surface)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20 }}>
          <div><div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 22, color: "var(--accent)" }}>81&apos;DEGREE</div>
            <div style={{ fontSize: 12, color: "var(--faint)" }}>81degree.inc</div></div>
          <div style={{ textAlign: "right" }}><div style={{ fontWeight: 700, fontSize: 18 }}>{T("청구서 / INVOICE")}</div>
            <div className="num" style={{ fontSize: 12, color: "var(--faint)" }}>{no}</div></div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 13, marginBottom: 18 }}>
          <div><span style={{ color: "var(--faint)" }}>{T("To (의뢰사)")}</span><div style={{ fontWeight: 600 }}>{deal.client}</div></div>
          <div><span style={{ color: "var(--faint)" }}>{T("발행일")}</span><div className="num">{deal.uploadDate || "2026-08-23"}</div></div>
          <div><span style={{ color: "var(--faint)" }}>{T("크리에이터")}</span><div>{withCode(deal.creatorName)}</div></div>
          <div><span style={{ color: "var(--faint)" }}>{T("담당")}</span><div>{deal.manager}</div></div>
        </div>
        <table style={{ minWidth: 0 }}><thead><tr><th>{T("항목")}</th><th style={{ textAlign: "right" }}>{T("금액")}</th></tr></thead>
          <tbody>
            <tr><td>{deal.title} {T("(PR 콘텐츠 제작)")}</td><td className="num" style={{ textAlign: "right" }}>{yen(deal.fee)}</td></tr>
            {sec > 0 && <tr><td>{deal.title} {T("(2차 활용)")}</td><td className="num" style={{ textAlign: "right" }}>{yen(sec)}</td></tr>}
            {tax > 0 && <tr><td>{T("소비세")}</td><td className="num" style={{ textAlign: "right" }}>{yen(tax)}</td></tr>}
          </tbody></table>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 14, fontSize: 13 }}>
          {(sec > 0 || tax > 0) && <div style={{ display: "flex", justifyContent: "space-between", color: "var(--faint)" }}><span>{T("PR 비용")}</span><span className="num">{yen(deal.fee)}</span></div>}
          {sec > 0 && <div style={{ display: "flex", justifyContent: "space-between", color: "var(--faint)" }}><span>{T("2차 활용 비용")}</span><span className="num">{yen(sec)}</span></div>}
          {tax > 0 && <div style={{ display: "flex", justifyContent: "space-between", color: "var(--faint)" }}><span>{T("소비세")}</span><span className="num">{yen(tax)}</span></div>}
          <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "var(--faint)" }}>{T("총 청구액")}</span><b className="num">{yen(grand)}</b></div>
          <div style={{ display: "flex", justifyContent: "space-between", color: "var(--faint)" }}><span>{T("쉐어 (회사")} {deal.shareCompany}% / {T("크리에이터")} {deal.shareCreator}%)</span><span className="num">{T("회사")} {yen(compRev)} · {T("크리")} {yen(crRev)}</span></div>
        </div>
        <div style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--border)", fontSize: 11.5, color: "var(--faint)" }}>
          {T("입금 계좌 / 문의:")} hmpark@81degree.com · {T("본 청구서는 데모 샘플입니다.")}
        </div>
      </div>
    </Modal>
  );
}

function DealEditModal({ deal, deals, contents, creators, onClose, onSaved, defaultType = "ahchannel", mobileActions, showStale = true }: { showStale?: boolean; deal: Deal | null; deals: Deal[]; contents: Content[]; creators: Creator[]; onClose: () => void; onSaved: () => void; defaultType?: DealType; mobileActions?: { onNext?: () => void; menu: (RowMenuItem | false | null | undefined)[] } }) {
  const isNew = !deal;
  const DRAFT_KEY = "cc-os.draft.deal.new"; // REQ-019: 입력 자동저장(신규 안건)
  const defaults: Deal = {
    id: "D-" + (100 + deals.length + 1), title: "", client: "", creatorName: creators[0]?.name ?? "hina",
    manager: "mai", source: "company_email", type: defaultType, fee: 1000000, shareCompany: 50, shareCreator: 50, step: 0,
  };
  const [f, setF] = useState<Deal>(() => {
    if (deal) return { ...deal };
    try { const s = localStorage.getItem(DRAFT_KEY); if (s) return { ...defaults, ...JSON.parse(s) }; } catch { /* noop */ }
    return defaults;
  });
  const [restored] = useState(() => { if (deal) return false; try { return !!localStorage.getItem(DRAFT_KEY); } catch { return false; } });
  const clearDraft = () => { try { localStorage.removeItem(DRAFT_KEY); } catch { /* noop */ } };
  const existingContent = deal?.contentId ? contents.find((c) => c.id === deal.contentId) : null;
  const [contentUrl, setContentUrl] = useState(existingContent?.permalink ?? "");
  const [hasSecondary, setHasSecondary] = useState(deal?.secondaryFee != null);
  const [invBusy, setInvBusy] = useState(false);
  const [shareUrl, setShareUrl] = useState(""); const [shareCopied, setShareCopied] = useState(false);
  async function shareLink() {
    try {
      const url = await getDealShareUrl(deal!.id, deal!.shareToken);
      if (deal) deal.shareToken = url.split("/pr/")[1] ?? deal.shareToken;
      setShareUrl(url);
      try { await navigator.clipboard?.writeText(url); setShareCopied(true); setTimeout(() => setShareCopied(false), 2000); } catch { /* noop */ }
    } catch (e) { alert(T("공유 링크 생성 실패: ") + (e as Error).message); }
  }
  // 신규 선택에서 휴면 제외(단, 편집 중인 기존 안건의 담당 크리에이터가 휴면이어도 선택 유지)
  const sortedCreators = [...creators].filter((c) => (!c.dormant && !isContractEnded(c)) || c.name === f.creatorName).sort(cmpCreatorByCode);
  const up = (k: keyof Deal, v: unknown) => setF((s) => { const n = { ...s, [k]: v } as Deal; if (isNew) { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(n)); } catch { /* noop */ } } return n; });
  async function save() {
    try {
      // 저장 전 원래 값(자동 단계 이동은 "새로 입력/변경된 경우"에만)
      const origStep = deal ? deal.step : null;
      const origInvoice = deal?.invoiceFile ?? null;
      const origPaid = deal?.paidDate ?? null;
      const origPermalink = existingContent?.permalink ?? "";
      const stepChanged = isNew ? f.step !== 0 : f.step !== origStep;
      let target: Deal;
      if (deal) { const saved = await saveDeal(f, false, creators, !stepChanged, deal); Object.assign(deal, saved); target = deal; }
      else { const saved = await saveDeal(f, true, creators); deals.unshift(saved); target = saved; }
      // 관리자가 단계를 직접 바꾼 경우 이력 기록
      if (stepChanged) await logManualDealStep(target.id, origStep, f.step);
      // 완료 콘텐츠 URL 입력 시 콘텐츠 생성/링크 (공유토큰 제거해 정규 URL로 저장)
      const cleanUrl = canonicalIgUrl(contentUrl.trim());
      if (cleanUrl && !existingContent) {
        const ct = await createDealContent(target, cleanUrl, creators);
        contents.push(ct); target.contentId = ct.id;
      } else if (cleanUrl && existingContent) {
        existingContent.permalink = cleanUrl;
        await patchContentFields(existingContent.id, { permalink: cleanUrl });
      }
      // 확실한 신호로 단계 자동 이동(앞으로만) — 여러 개면 가장 뒤 단계 하나로 이동(중간 단계 건너뜀도 그대로 기록)
      const auto: [number, StepTrigger] | null =
        f.paidDate && f.paidDate !== origPaid ? [DEAL_STEP.PAYMENT, "payment_register"]
        : f.invoiceFile && f.invoiceFile !== origInvoice ? [DEAL_STEP.INVOICE, "invoice_upload"]
        : cleanUrl && cleanUrl !== origPermalink ? [DEAL_STEP.PRODUCTION, "content_url"]
        : null;
      if (auto) { const to = await autoAdvanceDealStep(target.id, auto[0], auto[1]); if (to != null) target.step = to; }
      if (isNew) clearDraft();
      onSaved(); onClose();
    } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
  }
  async function del() {
    if (!deal) return;
    try { await deleteDeal(deal.id); const i = deals.indexOf(deal); if (i >= 0) deals.splice(i, 1); onSaved(); onClose(); }
    catch (e) { alert(T("삭제 실패: ") + (e as Error).message); }
  }
  return (
    <Modal title={isNew ? T("PR 안건 추가") : T("PR 안건 수정")} onClose={onClose}
      footer={<>{!isNew && <button className="btn" style={{ color: "var(--critical)", borderColor: "var(--critical)", marginRight: "auto" }} onClick={del}>{T("삭제")}</button>}
        <button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" onClick={save}>{T("저장")}</button></>}>
      {isNew && restored && <div className="note" style={{ marginBottom: 12, background: "var(--accent-weak)", display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
        💾 {T("작성 중이던 내용을 불러왔어요.")}<button className="btn sm" style={{ marginLeft: "auto" }} onClick={() => { clearDraft(); setF(defaults); }}>{T("새로 작성")}</button>
      </div>}
      {deal?.needsCheck && <div className="dl-check-band" role="alert">⚠ <b>{T("확인 필요")}</b>{deal.needsCheckReason ? <>: {deal.needsCheckReason}</> : null}</div>}
      {!isNew && mobileActions && <div className="dl-modal-actions">
        <span style={{ fontSize: 14, color: "var(--muted)", marginRight: "auto" }}>{T("단계")}: <b style={{ color: "var(--ink)" }}>{f.step + 1}. {DEAL_STEPS[f.step]}</b></span>
        {mobileActions.onNext && <button className="btn acc" onClick={() => { mobileActions.onNext?.(); if (deal) setF((s) => ({ ...s, step: deal.step })); }}>{T("다음")} →</button>}
        <RowMenu items={mobileActions.menu} />
      </div>}
      {/* 진행 관리: 정기체크가 채우는 칸. 다음 할 일·기한·차례는 여기서 고쳐서 기존 「저장」으로 함께 저장 */}
      <div className="dl-follow">
        <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 10, display: "flex", alignItems: "center", gap: 6 }}>📌 {T("진행 관리")}</div>
        <Field label={T("다음 할 일")}><textarea style={{ ...inp, minHeight: 56 }} value={f.nextAction ?? ""} onChange={(e) => up("nextAction", e.target.value)} /></Field>
        <div className="dl-form-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
          <Field label={T("기한")}><input style={inp} type="date" value={f.nextActionDue ?? ""} onChange={(e) => up("nextActionDue", e.target.value || null)} /></Field>
          <Field label={T("차례")}><select style={inp} value={f.ballHolder ?? ""} onChange={(e) => up("ballHolder", e.target.value || null)}>
            <option value="">—</option>{(Object.keys(BALL_KO) as BallHolder[]).map((b) => <option key={b} value={b}>{T(BALL_KO[b])}</option>)}
          </select></Field>
        </div>
        {!isNew && <div className="dl-follow-info">
          <span>{T("마지막 활동")}: {deal?.lastActivityAt ? <>{localDT(deal.lastActivityAt)} {showStale && <StaleDot dl={deal} />}</> : "—"}</span>
          {deal?.gmailThreadUrl && <a href={deal.gmailThreadUrl} target="_blank" rel="noreferrer"><MailIcon /> {T("메일 스레드")}</a>}
          {deal?.slackThreadUrl && <a href={deal.slackThreadUrl} target="_blank" rel="noreferrer"><ChatIcon /> {T("슬랙 스레드")}</a>}
        </div>}
      </div>
      {!isNew && <div style={{ marginBottom: 12, padding: "10px 12px", background: "var(--surface-2)", borderRadius: 10, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, fontWeight: 700 }}>🔗 {T("의뢰사 공유 대시보드")}</span>
        <button className="btn sm acc" onClick={shareLink}>{shareCopied ? T("복사됨 ✓") : (deal?.shareToken || shareUrl ? T("링크 복사") : T("공유 링크 생성"))}</button>
        {(shareUrl || deal?.shareToken) && <a href={shareUrl || `/pr/${deal?.shareToken}`} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: "var(--accent-ink)", wordBreak: "break-all" }}>{shareUrl || `${T("열기")} →`}</a>}
        <span style={{ fontSize: 11.5, color: "var(--faint)", width: "100%" }}>{T("로그인 없이 열람 — 의뢰사에 링크를 전달하면 진행 상황을 직접 확인합니다.")}</span>
      </div>}
      <Field label={T("안건명")}><input style={inp} value={f.title} onChange={(e) => up("title", e.target.value)} /></Field>
      <Field label={T("요청사 콘텐츠 브리핑")}><textarea style={{ ...inp, minHeight: 64 }} value={f.brief ?? ""} onChange={(e) => up("brief", e.target.value)} /></Field>
      <div className="dl-form-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        <Field label={T("안건 유형")}><select style={inp} value={f.type} onChange={(e) => up("type", e.target.value)}><option value="ahchannel">{T("ah!channel 인입")}</option><option value="creator">{T("크리에이터 개별")}</option></select></Field>
        <Field label={T("의뢰 회사")}><input style={inp} value={f.client} onChange={(e) => up("client", e.target.value)} /></Field>
        <Field label={T("크리에이터")}><select style={inp} value={f.creatorName} onChange={(e) => up("creatorName", e.target.value)}>{sortedCreators.map((c) => <option key={c.id} value={c.name}>{withCode(c.name)}</option>)}</select></Field>
        <Field label={T("담당 매니저")}><select style={inp} value={f.manager} onChange={(e) => up("manager", e.target.value)}><option value="mai">mai</option><option value="yuta">yuta</option></select></Field>
        <Field label={T("인입 경로")}><select style={inp} value={f.source} onChange={(e) => up("source", e.target.value)}><option value="creator_email">{T("크리에이터 이메일")}</option><option value="creator_dm">{T("인스타 DM")}</option><option value="company_email">{T("회사 이메일")}</option></select></Field>
        <Field label={T("PR 비용 (¥)")}><input style={inp} type="number" value={f.fee} onChange={(e) => up("fee", +e.target.value)} /></Field>
        <Field label={T("소비세 (¥)")}><input style={inp} type="number" placeholder={T("예: 부가세 10%")} value={f.tax ?? ""} onChange={(e) => up("tax", e.target.value === "" ? null : +e.target.value)} /></Field>
        <Field label={T("회사 쉐어 (%)")}><input style={inp} type="number" value={f.shareCompany} onChange={(e) => up("shareCompany", +e.target.value)} /></Field>
        <Field label={T("크리에이터 쉐어 (%)")}><input style={inp} type="number" value={f.shareCreator} onChange={(e) => up("shareCreator", +e.target.value)} /></Field>
        <Field label={T("진행 단계")}><select style={inp} value={f.step} onChange={(e) => up("step", +e.target.value)}>{DEAL_STEPS.map((s, i) => <option key={i} value={i}>{i + 1}. {s}</option>)}</select></Field>
        <Field label={T("수주일 (최초 수신)")}><input style={inp} type="date" value={f.receivedDate ?? ""} onChange={(e) => up("receivedDate", e.target.value)} /></Field>
        <Field label={T("납기일")}><input style={inp} type="date" value={f.dueDate ?? ""} onChange={(e) => up("dueDate", e.target.value)} /></Field>
        <Field label={T("업로드 일자")}><input style={inp} type="date" value={f.uploadDate ?? ""} onChange={(e) => up("uploadDate", e.target.value)} /></Field>
        <Field label={T("입금 예정일")}><input style={inp} type="date" value={f.paymentDue ?? ""} onChange={(e) => up("paymentDue", e.target.value)} /></Field>
        <Field label={T("입금일")}><input style={inp} type="date" value={f.paidDate ?? ""} onChange={(e) => up("paidDate", e.target.value)} /></Field>
      </div>
      <Field label={T("청구서 첨부")}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label className="btn" style={{ cursor: "pointer" }}>{invBusy ? T("업로드 중…") : T("파일 선택")}
            <input type="file" style={{ display: "none" }} onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; setInvBusy(true); try { const url = await uploadAttachment(file, "invoice"); up("invoiceFile", url); } catch (err) { alert(T("업로드 실패: ") + (err as Error).message); } setInvBusy(false); }} /></label>
          {f.invoiceFile && <a href={f.invoiceFile} target="_blank" rel="noopener" style={{ color: "var(--accent-ink)", fontSize: 12.5 }}>{T("첨부된 청구서 보기")}</a>}
          {f.invoiceFile && <button className="btn sm" onClick={() => up("invoiceFile", null)}>{T("제거")}</button>}
        </div>
      </Field>
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, margin: "2px 0 8px" }}>
        <input type="checkbox" checked={hasSecondary} onChange={(e) => { setHasSecondary(e.target.checked); if (!e.target.checked) up("secondaryFee", null); }} /> {T("2차 활용 해당")}
      </label>
      {hasSecondary && <Field label={T("2차 활용 비용 (¥)")}>
        <input style={inp} type="number" value={f.secondaryFee ?? ""} onChange={(e) => up("secondaryFee", e.target.value === "" ? null : +e.target.value)} />
      </Field>}
      <Field label={T("완료 콘텐츠 URL (permalink)")}>
        <input style={inp} placeholder="https://www.instagram.com/reel/..." value={contentUrl} onChange={(e) => setContentUrl(e.target.value)} />
      </Field>
      <div style={{ fontSize: 12, color: "var(--faint)" }}>{T("업로드된 콘텐츠 URL을 넣으면 아카이브에 자동 등록되고 안건에 연결됩니다.")}</div>
    </Modal>
  );
}

/* ── BRAND ─────────────────────────────── */
// 여러 브랜드를 보는 브랜드 계정의 「全ブランド」 선택 값
export const BRAND_ALL = "__all__";
export function BrandView({ pane, d, scope, scopes, month = defaultMonth() }: { pane: string; d: Bundle; scope: string; scopes?: string[]; month?: string }) {
  registerCreatorCodes(d.creators);
  // 「全ブランド」 = 이 계정이 볼 수 있는 브랜드 전체를 합쳐서 표시. 그 외에는 선택한 브랜드 1개만.
  const all = scope === BRAND_ALL;
  const names = all ? (scopes ?? []) : [scope];
  const inB = (n?: string | null) => !!n && names.includes(n);
  // 합쳐 보기용: 볼 수 있는 브랜드의 데이터만 남긴 묶음 (DB 권한(RLS)으로도 이미 걸러져 있지만 화면에서도 한 번 더)
  const dB: Bundle = all ? { ...d, brands: d.brands.filter((b) => inB(b.name)), contents: d.contents.filter((c) => inB(c.brandId)), assignments: d.assignments.filter((a) => inB(a.brandId)), contracts: d.contracts.filter((x) => inB(x.brandId)), deals: [] } : d;
  const rows = d.contents.filter((c) => inB(c.brandId) && c.status === "uploaded" && c.views > 0);
  if (pane === "b-dash") {
    const tv = rows.reduce((s, c) => s + c.views, 0), tr = rows.reduce((s, c) => s + c.reach, 0), ts = rows.reduce((s, c) => s + c.saves, 0);
    const engAvg = rows.length ? (rows.reduce((s, c) => s + parseFloat(engRate(c)), 0) / rows.length).toFixed(1) : "0";
    const upcoming = d.contents.filter((c) => inB(c.brandId) && c.status === "planned" && contentMonth(c) === month)
      .sort((a, b) => (a.sched.upload ?? "9999").localeCompare(b.sched.upload ?? "9999"));
    // 계약 진척 (배정 대비 완료)
    const bAsg = d.assignments.filter((a) => inB(a.brandId) && a.yearMonth === month);
    const bQ = bAsg.reduce((s, a) => s + a.quota, 0);
    const bDone = bAsg.reduce((s, a) => s + d.contents.filter((c) => c.brandId === a.brandId && c.creatorName === a.creatorId && c.status === "uploaded" && monthOf(c) === month).length, 0);
    const byCr: Record<string, number> = {};
    rows.forEach((c) => { byCr[c.creatorName] = (byCr[c.creatorName] ?? 0) + c.views; });
    const sched = d.contents.filter((c) => inB(c.brandId) && c.status !== "canceled" && contentMonth(c) === month).sort((a, b) => (a.sched.upload ?? "9999").localeCompare(b.sched.upload ?? "9999"));
    return (<>
      <div className="banner">{T("✦ 자동 수집 기준 · 확정 성과는 게시 후 D+7 스냅샷입니다. 실시간 값과 다를 수 있어요.")}</div>
      <div className="grid-kpi">
        <Kpi lab={T("총 조회수")} val={fmt(tv)} />
        <Kpi lab={T("총 도달")} val={fmt(tr)} />
        <Kpi lab={T("평균 참여율")} val={engAvg} unit="%" />
        <Kpi lab={T("저장 합계")} val={fmt(ts)} />
      </div>
      <div className="two">
        <div className="card pad">
          <div className="sec-h" style={{ margin: "0 0 12px" }}><h2>{T("업로드 예정")}</h2><span className="hint">{T("마감 임박순")}</span></div>
          <div className="list">
            {upcoming.slice(0, 5).map((c, i) => (
              <div className="li" key={c.id}><Avatar name={c.creatorName} size={34} radius={9} />
                <div className="main"><div className="t">{contentLabel(c, d.contents)}</div><div className="s">{withCode(c.creatorName)} · {c.brandName}</div></div>
                <div className="r"><span className={`pill ${i < 2 ? "p-warn" : "p-plan"}`}><span className="d" />{["D-2", "D-4", "D-6", "D-8", "D-9"][i] ?? "D-9"}</span></div></div>
            ))}
            {!upcoming.length && <div className="placeholder" style={{ border: 0, padding: "20px" }}>{T("예정 콘텐츠 없음")}</div>}
          </div>
        </div>
        <div className="card pad">
          <div className="sec-h" style={{ margin: "0 0 14px" }}><h2>{T("이번 달 계약 진척")}</h2></div>
          <div className="ring-wrap" style={{ marginBottom: 18 }}>
            <Ring p={bQ ? Math.round(bDone / bQ * 100) : 0} label={`${bDone}/${bQ}`} />
            <div><div style={{ fontWeight: 600 }}>{bQ}{T("건 배정 중")} {bDone}{T("건 게시")}</div>
              <div className="note">{T("남은")} {Math.max(0, bQ - bDone)}{T("건 · 8월 배정 기준")}</div></div>
          </div>
          <div className="list">
            {Object.entries(byCr).map(([n, v]) => (
              <div className="li" key={n}><Avatar name={n} size={34} radius={9} />
                <div className="main"><div className="t">{n}</div><div className="s">{rows.filter((c) => c.creatorName === n).length}{T("건 게시")}</div></div>
                <div className="r"><div className="n">{kfmt(v)}</div><div className="u">{T("조회수")}</div></div></div>
            ))}
          </div>
        </div>
      </div>
      <div className="sec-h"><h2>{T("이번 달 제작 일정")}</h2><span className="hint"><span className="synced">🔄 {T("크리에이터 입력 실시간 반영")}</span></span></div>
      <ScheduleRows items={sched} />
    </>);
  }
  if (pane === "b-creators" || pane === "b-roster") return <BrandCreators d={d} names={names} rows={rows} />;
  if (pane === "b-archive") return <RemoteContentArchive />;
  if (pane === "b-secondary") return <SecondaryView mode="brand" d={dB} scope={all ? "" : scope} />;
  if (pane === "b-schedule" || pane === "b-assign") return <ScheduleEditor d={dB} brandName={all ? undefined : scope} readonly month={month} />;
  if (pane === "b-orient") return <OrientSheets d={dB} mode="brand" scope={all ? undefined : scope} scopes={names} month={month} />;
  return <Placeholder name={pane} />;
}

/* 제작 일정 상단 '이번 달 오리엔시트' 배너 */
function OrientBanner({ month, brandName }: { month: string; brandName?: string }) {
  const [rows, setRows] = useState<OrientSheet[] | null>(null);
  useEffect(() => { getOrientSheets().then(setRows).catch(() => setRows([])); }, []);
  const list = (rows ?? []).filter((r) => r.yearMonth === month && (!brandName || r.brandName === brandName));
  if (!list.length) return null;
  return (
    <FoldBox style={{ padding: "12px 14px", borderRadius: 11, background: "var(--accent-weak)", borderLeft: "3px solid var(--accent)", marginBottom: 16 }}
      color="var(--accent-ink)"
      title={<div style={{ fontWeight: 700, fontSize: 13, color: "var(--accent-ink)", marginBottom: 8 }}>📋 {month.slice(0, 4)}. {+month.slice(5)}{T("월 오리엔시트")} ({list.length})</div>}
      summary={<>📋 {+month.slice(5)}{T("월 오리엔시트")} {list.length}{T("건")}</>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {list.slice(0, 5).map((r) => (
          <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, flexWrap: "wrap" }}>
            <span className="chip"><span className="sw" style={{ background: BRAND_COLOR[r.brandName] ?? "var(--surface-3)" }} />{r.brandName}</span>
            <b>{orientText(r).title}</b>
            {r.description && <span style={{ color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 320 }}>· {orientText(r).desc}</span>}
            {r.fileUrl && <a className="btn sm" href={r.fileUrl} target="_blank" rel="noreferrer" style={{ marginLeft: "auto", padding: "3px 9px", fontSize: 11.5 }}>⬇ {T("파일")}</a>}
          </div>
        ))}
      </div>
      <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>{T("‘오리엔시트’ 탭에서 전체 내용을 확인하세요.")}</div>
    </FoldBox>
  );
}

/* 의뢰사 관리 — PR 안건 의뢰사(대행사/브랜드사) 정보 마스터 (관리자 전용) */
function ClientsTable({ d }: { d: Bundle }) {
  const [rows, setRows] = useState<Client[] | null>(null);
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<Client | null | undefined>(undefined); // undefined=닫힘, null=추가
  const load = useCallback(() => { getClients().then(setRows).catch(() => setRows([])); }, []);
  useEffect(() => { load(); }, [load]);

  // 의뢰사별 PR 안건 수 (client 텍스트 부분일치)
  const dealCount = (name: string) => {
    const n = name.trim().toLowerCase(); if (!n) return 0;
    return d.deals.filter((dl) => { if (dl.droppedAt) return false; const c = (dl.client || "").toLowerCase(); return c === n || c.includes(n) || n.includes(c); }).length;
  };
  const list = (rows ?? []).filter((c) => !q ||
    [c.name, c.contactPerson, c.email, c.domain].some((v) => (v || "").toLowerCase().includes(q.toLowerCase())));

  async function del(c: Client) {
    if (!confirm(`${T("의뢰사")} "${c.name}" ${T("를 삭제할까요? 되돌릴 수 없습니다.")}`)) return;
    try { await deleteClient(c.id); load(); } catch (e) { alert(T("삭제 실패: ") + (e as Error).message); }
  }

  return (<>
    <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("의뢰사 관리")}</h2>
      <button className="btn acc" onClick={() => setEdit(null)}>+ {T("의뢰사 추가")}</button>
    </div>
    <div style={{ fontSize: 12.5, color: "var(--faint)", marginBottom: 14 }}>{T("PR 안건을 의뢰하는 대행사·브랜드사 정보를 등록해 두세요. PR 안건의 '의뢰사'와 이름으로 연결됩니다.")}</div>
    <div className="filterbar">
      <input placeholder={T("의뢰사·담당자·이메일 검색")} value={q} onChange={(e) => setQ(e.target.value)} />
      <span className="count">{list.length}{T("사")}</span>
    </div>
    {rows === null ? <div className="placeholder">{T("불러오는 중…")}</div> :
     !list.length ? <div className="placeholder">{T("등록된 의뢰사가 없어요. '의뢰사 추가'로 시작하세요.")}</div> :
      <div className="tablewrap"><table><thead><tr>
        <th>{T("의뢰사명")}</th><th>{T("담당자")}</th><th>{T("이메일")}</th><th>{T("연락처")}</th><th>{T("도메인")}</th><th>{T("안건 수")}</th><th></th>
      </tr></thead><tbody>
        {list.map((c) => (
          <tr key={c.id}>
            {/* 긴 이름·메모는 최대 폭 + 2줄까지 (넘치면 …, 마우스를 올리면 전체) */}
            <td className="wt-long" style={{ maxWidth: 280, minWidth: 160 }}><b className="clamp2" style={{ cursor: "pointer" }} onClick={() => setEdit(c)} title={c.name}>{c.name}</b>{c.memo && <div className="clamp2" style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 2 }} title={c.memo}>{c.memo}</div>}</td>
            <td className="wt-long" style={{ color: "var(--muted)", maxWidth: 140 }}><div className="clamp2">{c.contactPerson || "—"}</div></td>
            <td className="wt-long" style={{ color: "var(--muted)", maxWidth: 220 }}>{c.email ? <a className="clamp1" href={`mailto:${c.email}`} title={c.email}>{c.email}</a> : "—"}</td>
            <td className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{c.phone || "—"}</td>
            <td className="wt-long" style={{ color: "var(--faint)", maxWidth: 180 }}><div className="clamp2" title={c.domain ?? undefined}>{c.domain || "—"}</div></td>
            <td className="num">{dealCount(c.name) || "—"}</td>
            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
              <RowMenu items={[
                { label: T("수정"), onClick: () => setEdit(c) },
                { label: T("삭제"), danger: true, onClick: () => del(c) },
              ]} />
            </td>
          </tr>
        ))}
      </tbody></table></div>}
    {edit !== undefined && <ClientEditModal client={edit} onClose={() => setEdit(undefined)} onSaved={load} />}
  </>);
}

function ClientEditModal({ client, onClose, onSaved }: { client: Client | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Partial<Client>>(client ? { ...client } : { name: "" });
  const [busy, setBusy] = useState(false);
  const up = (k: keyof Client, v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    if (!f.name?.trim()) { alert(T("의뢰사명을 입력해주세요")); return; }
    setBusy(true);
    try { await saveClient({ ...f, name: f.name.trim() }); onSaved(); onClose(); }
    catch (e) { alert(T("저장 실패: ") + (e as Error).message); setBusy(false); }
  }
  return (
    <Modal title={client ? T("의뢰사 수정") : T("의뢰사 추가")} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy} onClick={save}>{busy ? T("저장 중…") : T("저장")}</button></>}>
      <Field label={T("의뢰사명")}><input style={inp} placeholder={T("예: 株式会社トライアウト")} value={f.name ?? ""} onChange={(e) => up("name", e.target.value)} /></Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label={T("담당자명")}><input style={inp} placeholder="田邊 太助" value={f.contactPerson ?? ""} onChange={(e) => up("contactPerson", e.target.value)} /></Field>
        <Field label={T("연락처")}><input style={inp} placeholder="080-0000-0000" value={f.phone ?? ""} onChange={(e) => up("phone", e.target.value)} /></Field>
        <Field label={T("이메일")}><input style={inp} placeholder="tanabe@tryout.co.jp" value={f.email ?? ""} onChange={(e) => up("email", e.target.value)} /></Field>
        <Field label={T("이메일 도메인")}><input style={inp} placeholder="tryout.co.jp" value={f.domain ?? ""} onChange={(e) => up("domain", e.target.value)} /></Field>
      </div>
      <Field label={T("주소")}><input style={inp} value={f.address ?? ""} onChange={(e) => up("address", e.target.value)} /></Field>
      <Field label={T("메모")}><textarea style={{ ...inp, minHeight: 64, resize: "vertical" }} placeholder={T("거래 이력·특이사항 등")} value={f.memo ?? ""} onChange={(e) => up("memo", e.target.value)} /></Field>
    </Modal>
  );
}

/* 오리엔시트(브리프) — 브랜드 업로드 · 관리자/크리에이터 열람 (공용) */
function OrientSheets({ d, mode, scope, scopes, month }: { d: Bundle; mode: "admin" | "brand" | "creator"; scope?: string; scopes?: string[]; month: string }) {
  // 브랜드 모드: scope(브랜드 1개) 또는 scopes(「全ブランド」 = 볼 수 있는 브랜드 전체)
  const brandNames = scope ? [scope] : (scopes ?? []);
  const pickBrand = mode === "brand" && !scope && brandNames.length > 1; // 여러 브랜드 → 업로드할 브랜드 선택
  const [rows, setRows] = useState<OrientSheet[] | null>(null);
  const [fMonth, setFMonth] = useState(month);
  const [fBrand, setFBrand] = useState("");
  const [busy, setBusy] = useState(false);
  const [trBusy, setTrBusy] = useState(false);
  const [form, setForm] = useState({ brand: scope ?? brandNames[0] ?? splitBrands(d.brands, month).active[0]?.name ?? d.brands[0]?.name ?? "", ym: month, title: "", desc: "" });
  const [file, setFile] = useState<File | null>(null);
  const canUpload = mode === "admin" || mode === "brand";
  const load = useCallback(() => { getOrientSheets().then(setRows).catch(() => setRows([])); }, []);
  useEffect(() => { load(); }, [load]);

  const list = (rows ?? []).filter((r) =>
    (mode !== "brand" || brandNames.includes(r.brandName))
    && (!fMonth || r.yearMonth === fMonth)
    && (!fBrand || r.brandName === fBrand));

  async function upload() {
    if (!form.title.trim()) { alert(T("제목을 입력해주세요")); return; }
    setBusy(true);
    try {
      let url = "", fname = "";
      if (file) { url = await uploadAttachment(file, "orient"); fname = file.name; }
      const id = await addOrientSheet(mode === "brand" ? (scope ?? (brandNames.includes(form.brand) ? form.brand : brandNames[0])) : form.brand, form.ym, form.title.trim(), form.desc.trim(), url, fname, d.brands);
      setForm((f) => ({ ...f, title: "", desc: "" })); setFile(null); load();
      // 저장 후 자동 번역(한국어↔일본어). 실패해도 저장은 끝난 상태 → 원문만 표시
      if (id) { setTrBusy(true); await translateOrientSheet(id); setTrBusy(false); load(); }
    } catch (e) { alert(T("업로드 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  async function del(id: string) { if (!confirm(T("이 오리엔시트를 삭제할까요?"))) return; try { await deleteOrientSheet(id); load(); } catch (e) { alert(T("삭제 실패: ") + (e as Error).message); } }
  async function retranslate(id: string) { setTrBusy(true); const ok = await translateOrientSheet(id); setTrBusy(false); if (!ok) alert(T("번역하지 못했어요. 잠시 후 다시 시도해주세요.")); load(); }
  async function translateAll() {
    setTrBusy(true);
    try {
      const r = await translateAllOrientSheets();
      alert(`${T("번역 완료")} ${r.done}${T("건")}` + (r.failed ? ` · ${T("실패")} ${r.failed}${T("건")}` : "") + (r.remaining ? ` · ${T("남은 건")} ${r.remaining}${T("건 (한 번 더 눌러주세요)")}` : ""));
    } catch (e) { alert(T("번역 실패: ") + (e as Error).message); }
    setTrBusy(false); load();
  }
  const untranslated = (rows ?? []).filter((r) => !r.trStatus).length;
  // 대상 CC = 그 달 그 브랜드에 배정된 CC 이름
  const targetsOf = (r: OrientSheet) => d.assignments.filter((a) => a.brandId === r.brandName && a.yearMonth === r.yearMonth && a.quota > 0).map((a) => a.creatorId);

  const stIn = { fontFamily: "var(--body)", fontSize: 13, padding: "8px 11px", borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)" } as const;
  return (<>
    {canUpload && <div className="card pad" style={{ marginBottom: 16 }}>
      <div style={{ fontWeight: 700, marginBottom: 4 }}>+ {T("오리엔시트 업로드")}</div>
      {mode === "admin" && <div style={{ fontSize: 12, color: "var(--faint)", marginBottom: 10 }}>{T("브랜드에게 받은 파일을 관리자가 대신 업로드할 수 있어요. 브랜드를 선택하세요.")}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        {mode === "admin" && <BrandSelect style={stIn} brands={d.brands} month={form.ym} value={form.brand} onChange={(v) => setForm((f) => ({ ...f, brand: v }))} />}
        {pickBrand && <select style={stIn} value={form.brand} onChange={(e) => setForm((f) => ({ ...f, brand: e.target.value }))} aria-label={T("브랜드")}>{brandNames.map((n) => <option key={n} value={n}>{n}</option>)}</select>}
        <select style={stIn} value={form.ym} onChange={(e) => setForm((f) => ({ ...f, ym: e.target.value }))}>{ASSIGN_MONTHS.map((m) => <option key={m} value={m}>{m.slice(0, 4)}. {+m.slice(5)}{T("월")}</option>)}</select>
        <input style={{ ...stIn, flex: 1, minWidth: 200 }} placeholder={T("제목 (예: 9월 신제품 릴스 오리엔)")} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
      </div>
      <textarea style={{ ...stIn, width: "100%", minHeight: 64, resize: "vertical", marginBottom: 8 }} placeholder={T("표현 가이드·요청사항 (제품을 어떻게 표현했으면 하는지)")} value={form.desc} onChange={(e) => setForm((f) => ({ ...f, desc: e.target.value }))} />
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input type="file" accept=".xlsx,.xlsm,.xls,.csv,.pdf,.ppt,.pptx,.doc,.docx,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ fontSize: 12 }} />
        <button className="btn acc" disabled={busy || trBusy} onClick={upload} style={{ marginLeft: "auto" }}>{busy ? T("업로드 중…") : trBusy ? T("번역 중…") : T("업로드")}</button>
      </div>
    </div>}

    <div className="filterbar">
      <select value={fMonth} onChange={(e) => setFMonth(e.target.value)}><option value="">{T("전체 기간")}</option>{ASSIGN_MONTHS.map((m) => <option key={m} value={m}>{m.slice(0, 4)}. {+m.slice(5)}{T("월")}</option>)}</select>
      {mode !== "brand" && <BrandSelect brands={d.brands} month={fMonth} allLabel={T("전체 브랜드")} value={fBrand} onChange={setFBrand}
        keep={new Set((rows ?? []).filter((r) => r.yearMonth === fMonth).map((r) => r.brandName))} />}
      <span className="count">{list.length}{T("건")}</span>
      {mode === "admin" && untranslated > 0 && <button className="btn sm" disabled={trBusy} onClick={translateAll} title={T("한국어↔일본어 자동 번역이 아직 없는 오리엔시트를 번역합니다")}>{trBusy ? T("번역 중…") : `🌐 ${T("기존 등록분 번역")} (${untranslated})`}</button>}
    </div>

    {rows === null ? <div className="placeholder">{T("불러오는 중…")}</div> : !list.length ? <div className="placeholder">{T("등록된 오리엔시트가 없어요.")}</div> :
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {list.map((r) => (
          <OrientCard key={r.id} r={r} color={BRAND_COLOR[r.brandName]} targets={targetsOf(r)}
            menu={mode === "admin" || mode === "brand" ? [
              r.trStatus === "failed" && { label: "🌐 " + T("번역 다시 하기"), onClick: () => retranslate(r.id), disabled: trBusy },
              { label: T("삭제"), danger: true, onClick: () => del(r.id) },
            ] : []} />
        ))}
      </div>}
    <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 10 }}>{T("브랜드가 업로드하면 관리자·크리에이터가 즉시 확인합니다. 제작 일정과 함께 활용하세요.")}</div>
  </>);
}

/* 2차 활용 워크플로우 (관리자/브랜드/크리에이터 공용) */
const SEC_STEPS = ["requested", "reviewing", "creator_confirming", "approved"];
const secStep = (s: string) => Math.max(0, SEC_STEPS.indexOf(s));
function SecondaryView({ mode, d, scope }: { mode: "admin" | "brand" | "creator"; d: Bundle; scope?: string }) {
  const [rows, setRows] = useState<SecondaryReq[]>([]);
  const [newReq, setNewReq] = useState(false);
  const [busy, setBusy] = useState("");
  // 브랜드 화면: 선택한 브랜드(또는 볼 수 있는 브랜드 전체)의 신청만
  const brandKey = mode === "brand" ? (scope || d.brands.map((b) => b.name).join("|")) : "";
  const load = useCallback(() => {
    getSecondaryRequests().then((rs) => setRows(mode !== "brand" ? rs : rs.filter((r) => brandKey.split("|").includes(r.brandName)))).catch(() => setRows([]));
  }, [mode, brandKey]);
  useEffect(() => { load(); }, [load]);
  const STEP_LABELS = [T("요청"), T("81degree 검토"), T("크리에이터 동의"), T("승인")];
  async function act(id: string, fn: () => Promise<void>) { setBusy(id); try { await fn(); load(); } catch (e) { alert(T("처리 실패: ") + (e as Error).message); } setBusy(""); }
  return (<>
    {(mode === "brand" || mode === "admin") && <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("2차 활용 신청")}</h2>
      {mode === "brand" && !scope
        ? <span className="hint">{T("신청하려면 화면 위에서 브랜드를 하나 선택하세요")}</span>
        : <button className="btn acc" onClick={() => setNewReq(true)}>+ {T("2차 활용 신청")}</button>}</div>}
    {!rows.length ? <div className="placeholder">{mode === "brand" ? T("신청한 2차 활용이 없어요. 콘텐츠를 선택해 신청하세요.") : T("2차 활용 신청 내역이 없어요.")}</div> :
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {rows.map((r) => {
          const step = secStep(r.status);
          const rejected = r.status === "rejected";
          return (
            <div key={r.id} className="card pad">
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <Avatar name={r.creatorName} size={34} radius={9} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{r.product}</div>
                  <div style={{ color: "var(--faint)", fontSize: 12 }}>{withCode(r.creatorName)} · {r.brandName} · {T(SECONDARY_SCOPE_LABEL[r.scope])}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div className="num" style={{ fontWeight: 600 }}>{yen(r.fee)}</div>
                  <span className={`pill ${rejected ? "p-plan" : step >= 3 ? "p-ok" : "p-warn"}`} style={{ marginTop: 4 }}><span className="d" />{rejected ? T("반려") : STEP_LABELS[step]}</span>
                </div>
              </div>
              {!rejected && <div style={{ display: "flex", gap: 6, marginTop: 12, fontSize: 11.5 }}>
                {STEP_LABELS.map((s, si) => (<span key={si} style={{ flex: 1, textAlign: "center", padding: "5px 4px", borderRadius: 7, background: si <= step ? "var(--accent-weak)" : "var(--surface-2)", color: si <= step ? "var(--accent-ink)" : "var(--faint)", fontWeight: si <= step ? 600 : 400 }}>{si < step ? "✓ " : ""}{s}</span>))}
              </div>}
              {/* 협력광고 코드 — 관리자 입력 / 브랜드·크리에이터 열람 */}
              {mode === "admin" ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, padding: "9px 11px", background: "var(--surface-2)", borderRadius: 9 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--muted)", whiteSpace: "nowrap" }}>📢 {T("협력광고 코드")}</span>
                  <input style={{ ...inp, padding: "6px 9px", fontSize: 12.5 }} placeholder={T("광고 코드 입력 (협력광고 운영 시)")} defaultValue={r.adCode ?? ""}
                    onBlur={(e) => { const v = e.target.value.trim(); if (v !== (r.adCode ?? "")) { r.adCode = v; setSecondaryAdCode(r.id, v).catch((err) => alert(T("저장 실패: ") + err.message)); } }} />
                </div>
              ) : r.adCode ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, padding: "9px 11px", background: "var(--surface-2)", borderRadius: 9, fontSize: 12.5 }}>
                  <span style={{ fontWeight: 700, color: "var(--muted)" }}>📢 {T("협력광고 코드")}</span>
                  <b className="num" style={{ userSelect: "all" }}>{r.adCode}</b>
                </div>
              ) : null}
              {/* 역할별 액션 */}
              <div className="frow" style={{ marginTop: 12, justifyContent: "flex-end", gap: 8 }}>
                {r.permalink && <a href={r.permalink} target="_blank" rel="noopener" className="btn sm">{T("콘텐츠 보기")}</a>}
                {mode === "creator" && !r.creatorConsentedAt && !rejected && r.status !== "approved" &&
                  <button className="btn acc sm" disabled={busy === r.id} onClick={() => act(r.id, () => setCreatorConsent(r.id))}>{T("동의")}</button>}
                {mode === "admin" && !rejected && r.status !== "approved" && <>
                  {r.status === "requested" && <button className="btn sm" disabled={busy === r.id} onClick={() => act(r.id, () => setSecondaryStatus(r.id, "reviewing"))}>{T("검토 시작")}</button>}
                  <button className="btn sm" style={{ color: "var(--critical)", borderColor: "var(--critical)" }} disabled={busy === r.id} onClick={() => act(r.id, () => setSecondaryStatus(r.id, "rejected"))}>{T("반려")}</button>
                  <button className="btn acc sm" disabled={busy === r.id || !r.creatorConsentedAt} title={!r.creatorConsentedAt ? T("크리에이터 동의 후 승인 가능") : ""} onClick={() => act(r.id, () => setSecondaryStatus(r.id, "approved"))}>{T("승인")}</button>
                </>}
              </div>
            </div>
          );
        })}
      </div>}
    {newReq && <SecondaryRequestModal d={d} mode={mode} brandName={scope ?? ""} onClose={() => setNewReq(false)} onSaved={load} />}
  </>);
}

function SecondaryRequestModal({ d, mode, brandName, onClose, onSaved }: { d: Bundle; mode: "admin" | "brand" | "creator"; brandName: string; onClose: () => void; onSaved: () => void }) {
  const isAdmin = mode === "admin";
  const [brand, setBrand] = useState(isAdmin ? (d.brands[0]?.name ?? brandName) : brandName);
  // 관리자: 전체 콘텐츠 중 선택 / 브랜드: 자기 브랜드 콘텐츠만
  const brandContents = isAdmin ? d.contents : d.contents.filter((c) => c.brandName === brandName || c.brandId === brandName);
  const [contentId, setContentId] = useState(brandContents[0]?.id ?? "");
  const [scope, setScope] = useState<SecondaryScope>("ad_creative");
  const [channels, setChannels] = useState("");
  const [start, setStart] = useState(""); const [end, setEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const content = brandContents.find((c) => c.id === contentId);
  const creator = d.creators.find((c) => c.name === content?.creatorName);
  const fee = creator?.rates.secondary ?? 0;
  const targetBrand = isAdmin ? brand : brandName;
  async function save() {
    if (!contentId) { alert(T("콘텐츠를 선택해주세요")); return; }
    setBusy(true);
    try {
      await createSecondaryRequest(contentId, targetBrand, scope, channels.split(",").map((s) => s.trim()).filter(Boolean), fee, start || null, end || null, d.brands);
      onSaved(); onClose();
    } catch (e) { alert(T("신청 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (
    <Modal title={T("2차 활용 신청")} onClose={onClose} width={460}
      footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" disabled={busy || !contentId} onClick={save}>{T("신청")}</button></>}>
      {!brandContents.length ? <div className="placeholder">{T("신청 가능한 브랜드 콘텐츠가 없어요.")}</div> : <>
        {isAdmin && <Field label={T("브랜드")}><select style={inp} value={brand} onChange={(e) => setBrand(e.target.value)}>{d.brands.map((b) => <option key={b.id} value={b.name}>{b.name}</option>)}</select></Field>}
        <Field label={T("콘텐츠")}><select style={inp} value={contentId} onChange={(e) => setContentId(e.target.value)}>{brandContents.map((c) => <option key={c.id} value={c.id}>{c.product} · {c.creatorName}</option>)}</select></Field>
        <Field label={T("활용 범위")}><select style={inp} value={scope} onChange={(e) => setScope(e.target.value as SecondaryScope)}>{(Object.keys(SECONDARY_SCOPE_LABEL) as SecondaryScope[]).map((k) => <option key={k} value={k}>{T(SECONDARY_SCOPE_LABEL[k])}</option>)}</select></Field>
        <Field label={T("활용 채널 (쉼표로 구분)")}><input style={inp} placeholder="Instagram, 매장 사이니지" value={channels} onChange={(e) => setChannels(e.target.value)} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
          <Field label={T("활용 시작일")}><input style={inp} type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label={T("활용 종료일")}><input style={inp} type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <div className="callout" style={{ background: "var(--accent-weak)" }}><div style={{ width: "100%" }}>
          <div className="t" style={{ fontSize: 12 }}>{T("예상 2차 활용 비용")}</div>
          <div style={{ fontWeight: 700, fontSize: 18, color: "var(--accent-ink)" }}>{yen(fee)}</div>
          <div className="s" style={{ fontSize: 11.5 }}>{withCode(content?.creatorName ?? "")} {T("2차 활용 단가 기준 · 승인 시 정산에 반영")}</div>
        </div></div>
      </>}
    </Modal>
  );
}

function BrandCreatorTable({ rows, allContents }: { rows: Content[]; allContents?: Content[] }) {
  const [month, setMonth] = useState("");
  const [creator, setCreator] = useState("");
  const [open, setOpen] = useState<string>("");
  const months = [...new Set(rows.map(monthOf).filter(Boolean))].sort().reverse() as string[];
  const creatorNames = [...new Set(rows.map((c) => c.creatorName))];
  let f = rows;
  if (month) f = f.filter((c) => monthOf(c) === month);
  if (creator) f = f.filter((c) => c.creatorName === creator);
  const byCr: Record<string, { v: number; s: number; cnt: number; eng: number }> = {};
  f.forEach((c) => { (byCr[c.creatorName] ??= { v: 0, s: 0, cnt: 0, eng: 0 }); const b = byCr[c.creatorName]; b.v += c.views; b.s += c.saves; b.eng += parseFloat(engRate(c)); b.cnt++; });
  const entries = Object.entries(byCr).sort((a, b) => b[1].v - a[1].v);
  return (<>
    <div className="filterbar">
      <select value={month} onChange={(e) => setMonth(e.target.value)}><option value="">{T("전체 기간")}</option>{months.map((m) => <option key={m} value={m}>{+m.slice(5)}{T("월")}</option>)}</select>
      <select value={creator} onChange={(e) => setCreator(e.target.value)}><option value="">{T("모든 크리에이터")}</option>{creatorNames.map((n) => <option key={n} value={n}>{n}</option>)}</select>
      <span className="count">{entries.length}{T("명")}</span>
    </div>
    <div className="tablewrap"><table><thead><tr>
      <th>{T("크리에이터")}</th><th>{T("업로드")}</th><th>{T("총 조회수")}</th><th>{T("평균 저장률")}</th><th>{T("평균 참여율")}</th>
    </tr></thead><tbody>
      {entries.length ? entries.map(([n, b]) => (
        <tr key={n} style={{ cursor: "pointer" }} onClick={() => setOpen(open === n ? "" : n)} title={`${n} ${T("콘텐츠 보기")}`}>
          <td><span style={{ display: "flex", alignItems: "center", gap: 9 }}><Avatar name={n} size={26} radius={8} /><b>{n}</b> <span style={{ color: "var(--faint)" }}>›</span></span></td>
          <td className="num">{b.cnt}</td><td className="num">{fmt(b.v)}</td>
          <td className="num">{(b.s / b.v * 100).toFixed(1)}%</td><td className="num">{(b.eng / b.cnt).toFixed(1)}%</td></tr>
      )) : <tr><td colSpan={5} style={{ textAlign: "center", color: "var(--faint)", padding: 24 }}>{T("데이터 없음")}</td></tr>}
    </tbody></table></div>
    {open && allContents && <div style={{ marginTop: 18 }}>
      <div className="sec-h"><h2>{open} · {T("콘텐츠")}</h2></div>
      <ContentArchive contents={allContents.filter((c) => c.creatorName === open)} showCreator={false} showBrand={false} />
    </div>}
  </>);
}

function CreatorDirectory({ creators, allContents }: { creators: Creator[]; allContents?: Content[] }) {
  const [cat, setCat] = useState(""); const [q, setQ] = useState("");
  const [sortBy, setSortBy] = useState<"code" | "followers" | "name">("code");
  const [detail, setDetail] = useState<Creator | null>(null);
  const codeNum = (c: Creator) => { const m = c.code?.match(/\d+/); return m ? +m[0] : Infinity; };
  const cats = [...new Set(creators.map((c) => c.category).filter(Boolean))] as string[];
  let list = [...creators].sort((a, b) => {
    if (sortBy === "followers") return b.followers - a.followers;
    if (sortBy === "name") return a.name.localeCompare(b.name);
    return codeNum(a) - codeNum(b) || a.name.localeCompare(b.name);
  });
  if (cat) list = list.filter((c) => c.category === cat);
  if (q) list = list.filter((c) => c.name.toLowerCase().includes(q.toLowerCase()) || (c.handle ?? "").toLowerCase().includes(q.toLowerCase()));
  return (<>
    <div className="filterbar">
      <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
        <option value="code">{T("번호순")}</option><option value="followers">{T("팔로워순")}</option><option value="name">{T("이름순")}</option>
      </select>
      <select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">{T("모든 카테고리")}</option>{cats.map((c) => <option key={c} value={c}>{c}</option>)}</select>
      <input placeholder={T("이름·핸들 검색")} value={q} onChange={(e) => setQ(e.target.value)} />
      <span className="count">{list.length}{T("명")}</span>
    </div>
    <div className="crgrid">
      {list.map((c) => (
        <div key={c.id} className="crcard" style={{ cursor: "pointer" }} onClick={() => setDetail(c)}>
          <div className="top">
            <Avatar creator={c} size={46} radius={13} />
            <div style={{ minWidth: 0, flex: 1 }}><div className="nm">{withCode(c.name)}</div><div className="hd">{c.handle}</div></div>
            <div className="fol" style={{ textAlign: "right", flexShrink: 0 }}><b style={{ display: "block", fontSize: 16 }}>{fmt(c.followers)}</b><small style={{ color: "var(--faint)" }}>{T("팔로워")}</small></div>
          </div>
          <div><SnsBadges c={c} /></div>
          <div className="tags">
            {c.category && <span className="chip"><span className="sw" style={{ background: "var(--accent)" }} />{c.category}</span>}
            {c.tone && <span className="chip">{c.tone}</span>}
          </div>
          {c.intro && <div className="intro">{c.intro}</div>}
          <div style={{ display: "flex", borderTop: "1px solid var(--border)", paddingTop: 12, marginTop: "auto", color: "var(--accent-ink)", fontSize: 12.5, fontWeight: 600 }}>{T("프로필·콘텐츠 보기")} →</div>
        </div>
      ))}
    </div>
    {detail && <CreatorPublicModal creator={detail} contents={(allContents ?? []).filter((c) => c.creatorName === detail.name)} onClose={() => setDetail(null)} />}
  </>);
}

// 브랜드: 콘텐츠 배정 및 관리 (월별/크리에이터별 · 배정·진행·업로드·인게이지먼트)
// 브랜드: 크리에이터 (성과 표 ↔ 프로필 카드 토글) — 기존 2탭 통합
function BrandCreators({ d, names, rows }: { d: Bundle; names: string[]; rows: Content[] }) {
  const [view, setView] = useState<"table" | "card">("table");
  return (<>
    <div className="filterbar">
      <div className="subtabs" style={{ margin: 0, border: 0 }}>
        <button className={view === "table" ? "active" : ""} onClick={() => setView("table")}>{T("성과")}</button>
        <button className={view === "card" ? "active" : ""} onClick={() => setView("card")}>{T("프로필")}</button>
      </div>
    </div>
    {view === "table"
      ? <BrandCreatorTable rows={rows} allContents={d.contents.filter((c) => !!c.brandId && names.includes(c.brandId))} />
      : <CreatorDirectory creators={d.creators.filter((c) => c.status === "active" && !isHiddenCreator(c))} allContents={d.contents} />}{/* 브랜드에게는 종료·휴면 CC를 보여주지 않음 */}
  </>);
}

// 서버(포트폴리오 API)로 연동 콘텐츠를 불러와 아카이브 표시 — 브랜드도 크리에이터 콘텐츠 열람 가능
function RemoteContentArchive({ name, showCreator = true, showBrand = true }: { name?: string; showCreator?: boolean; showBrand?: boolean }) {
  const [rows, setRows] = useState<Content[] | null>(null);
  useEffect(() => {
    (async () => {
      try {
        const { data: { session } } = await getSupabase().auth.getSession();
        if (!session) { setRows([]); return; }
        const res = await fetch(`/api/creator/portfolio${name ? `?name=${encodeURIComponent(name)}` : ""}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
        const j = await res.json().catch(() => ({ rows: [] }));
        setRows(j.rows ?? []);
      } catch { setRows([]); }
    })();
  }, [name]);
  if (rows === null) return <div className="placeholder">{T("불러오는 중…")}</div>;
  return <ContentArchive contents={rows} showCreator={showCreator} showBrand={showBrand} />;
}

// 브랜드/외부용 크리에이터 상세 (PII 제외 — 프로필·인게이지먼트·콘텐츠)
function CreatorPublicModal({ creator: c, onClose }: { creator: Creator; contents?: Content[]; onClose: () => void }) {
  const [contents, setContents] = useState<Content[]>([]);
  useEffect(() => {
    (async () => {
      try {
        const { data: { session } } = await getSupabase().auth.getSession();
        if (!session) return;
        const res = await fetch(`/api/creator/portfolio?name=${encodeURIComponent(c.name)}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
        const j = await res.json().catch(() => ({ rows: [] }));
        setContents(j.rows ?? []);
      } catch { /* ignore */ }
    })();
  }, [c.name]);
  const ups = contents.filter((x) => x.status === "uploaded" && x.views > 0);
  const totalViews = ups.reduce((s, x) => s + x.views, 0);
  const avgEng = ups.length ? (ups.reduce((s, x) => s + parseFloat(engRate(x)), 0) / ups.length).toFixed(1) : "0";
  return (
    <Modal title={T("크리에이터 프로필")} onClose={onClose} width={620}
      footer={<button className="btn acc" onClick={onClose}>{T("닫기")}</button>}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 16 }}>
        <Avatar creator={c} name={c.name} size={56} radius={15} />
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 17 }}>{c.code ? <span style={{ color: "var(--faint)", fontWeight: 600, marginRight: 6 }}>{c.code}</span> : null}{c.name}</div>
          <div style={{ color: "var(--faint)", fontSize: 12.5, marginTop: 3 }}>{c.handle} · {T("팔로워")} {fmt(c.followers)} · {c.category ?? "—"}</div>
          <div style={{ marginTop: 6 }}><SnsBadges c={c} /></div>
        </div>
      </div>
      {c.intro && <div className="note" style={{ marginBottom: 14 }}>{c.intro}</div>}
      <div className="grid-kpi" style={{ marginBottom: 16 }}>
        <Kpi lab={T("팔로워")} val={fmt(c.followers)} />
        <Kpi lab={T("업로드")} val={ups.length} unit={T("건")} />
        <Kpi lab={T("누적 조회")} val={fmt(totalViews)} />
        <Kpi lab={T("평균 참여율")} val={avgEng} unit="%" />
      </div>
      <div className="sec-h" style={{ margin: "0 0 10px" }}><h2>{T("콘텐츠 아카이브")}</h2></div>
      <ContentArchive contents={contents} showCreator={false} />
    </Modal>
  );
}

/* 크리에이터 정산서 — PR(2차활용 포함) + 2차활용 승인분, 월 필터 + 인쇄(PDF) */
function CreatorSettlement({ d, me, secReqs }: { d: Bundle; me: string; secReqs: SecondaryReq[] }) {
  const [fMonth, setFMonth] = useState("");   // "" = 전체
  const dealNet = (x: Deal) => Math.round((x.fee + (x.secondaryFee ?? 0)) * x.shareCreator / 100);
  const dealDone = (x: Deal) => x.step >= 8; // CC 입금 완료 = 크리에이터에게 실제 지급 완료
  const dealMonth = (x: Deal) => (x.uploadDate || x.dueDate || x.receivedDate || "").slice(0, 7);
  const myDeals = d.deals.filter((x) => x.creatorName === me && (!fMonth || dealMonth(x) === fMonth));
  // 2차 활용·콜라보 수익: 브랜드 청구의 CC 몫(기본 50%) — 배분 기록(creator_allocations) 기준, 입금 확인 전에는 확정에 넣지 않음
  const myId = d.creators.find((c) => c.name === me)?.id;
  const [allocs, setAllocs] = useState<Allocation[] | null | undefined>(undefined); // undefined=불러오는 중, null=배분 기록 없음(DB 작업 전)
  useEffect(() => { if (!myId) { setAllocs(null); return; } loadMyAllocations(myId).then(setAllocs).catch(() => setAllocs(null)); }, [myId]);
  type SecRow = { id: string; no: string; title: string; brand: string; claim: number | null; ex: number; tax: number; total: number; status: string; done: boolean; pill: string };
  const secRows: SecRow[] = allocs
    ? allocs.filter((a) => a.status !== "excluded" && (!fMonth || a.yearMonth === fMonth)).map((a) => ({
        id: a.id, no: a.ledgerNo, title: a.target ?? "", brand: a.brandLabel ?? "", claim: a.claimExTax, ex: a.allocExTax, tax: a.tax, total: a.allocTotal,
        status: T(ALLOC_LABEL[a.status]) + (a.settlementRound ? ` · 第${a.settlementRound}回` : ""),
        done: a.status === "eligible" || a.status === "paid_out",
        pill: a.status === "paid_out" ? "p-ok" : a.status === "eligible" ? "p-acc" : a.status === "awaiting_payment" ? "p-warn" : "p-plan" }))
    : secReqs.filter((r) => r.creatorName === me && r.status === "approved" && (!fMonth || (r.periodStart ?? "").slice(0, 7) === fMonth || !r.periodStart)).map((r) => {
        const ex = Math.round(r.fee * 0.5), tax = Math.round(ex * 0.1);   // 배분 기록 전: 50% 예상액, 입금 대기
        return { id: r.id, no: "—", title: `${r.product} · ${T(SECONDARY_SCOPE_LABEL[r.scope])}`, brand: r.brandName, claim: r.fee, ex, tax, total: ex + tax,
          status: T("입금 대기 (예상)"), done: false, pill: "p-warn" };
      });
  const prTotal = myDeals.filter((x) => x.step >= 4).reduce((s, x) => s + dealNet(x), 0);
  const secTotal = secRows.reduce((s, r) => s + r.total, 0);
  const confirmed = myDeals.filter(dealDone).reduce((s, x) => s + dealNet(x), 0) + secRows.filter((r) => r.done).reduce((s, r) => s + r.total, 0);
  const grand = prTotal + secTotal;
  const chk = (on: boolean) => <input type="checkbox" checked={on} readOnly style={{ pointerEvents: "none" }} />;
  return (<>
    <div className="filterbar">
      <select value={fMonth} onChange={(e) => setFMonth(e.target.value)}><option value="">{T("전체 기간")}</option>{ASSIGN_MONTHS.map((m) => <option key={m} value={m}>{m.slice(0, 4)}. {+m.slice(5)}{T("월")}</option>)}</select>
      <button className="btn" style={{ marginLeft: "auto" }} onClick={() => { try { window.print(); } catch { /* noop */ } }}>🖨 {T("인쇄 · PDF")}</button>
    </div>
    <div id="invoice">
      <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 4 }}>{withCode(me)} {T("정산서")}</div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 14 }}>{fMonth ? `${fMonth.slice(0, 4)}. ${+fMonth.slice(5)}${T("월")}` : T("전체 기간")} · 81'DEGREE</div>
      <div className="grid-kpi" style={{ marginBottom: 16 }}>
        <Kpi lab={T("정산 예정 합계")} val={yen(grand)} />
        <Kpi lab={T("확정(체크) 합계")} val={yen(confirmed)} />
        <Kpi lab={T("PR 정산")} val={yen(prTotal)} />
        <Kpi lab={T("2차 활용")} val={yen(secTotal)} />
      </div>
      <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("PR 안건 정산")}</h2><span className="hint">{T("PR 비용 + 2차 활용비 × 내 쉐어")}</span></div>
      {!myDeals.length ? <div className="placeholder">{T("PR 안건이 없어요.")}</div> :
        <div className="tablewrap"><table><thead><tr>
          <th>{T("안건")}</th><th>{T("PR 비용")}</th><th>{T("2차 활용비")}</th><th>{T("내 쉐어")}</th><th>{T("내 정산")}</th><th>{T("상태")}</th><th>{T("확인")}</th>
        </tr></thead><tbody>
          {myDeals.map((x) => (
            <tr key={x.id}><td><b>{x.title}</b> <span className="chip">{x.type === "ahchannel" ? "ah!channel" : T("개별")}</span></td>
              <td className="num">{yen(x.fee)}</td>
              <td className="num" style={{ color: x.secondaryFee ? "var(--ink)" : "var(--faint)" }}>{x.secondaryFee ? yen(x.secondaryFee) : "—"}</td>
              <td className="num">{x.shareCreator}%</td>
              <td className="num" style={{ fontWeight: 700, color: x.step >= 4 ? "var(--accent-ink)" : "var(--muted)" }}>{yen(dealNet(x))}</td>
              <td><span className={`pill ${dealDone(x) ? "p-ok" : x.step >= 4 ? "p-warn" : "p-plan"}`}><span className="d" />{dealDone(x) ? T("입금 완료") : x.step >= 4 ? T("정산 대상") : T("진행중")}</span></td>
              <td style={{ textAlign: "center" }}>{chk(dealDone(x))}</td></tr>
          ))}
        </tbody></table></div>}
      <div className="sec-h"><h2>{T("2차 활용 정산")}</h2><span className="hint">{T("브랜드 청구액의 내 몫 50% · 브랜드 입금 확인 후 확정")}</span></div>
      {allocs === undefined ? <div className="placeholder">{T("불러오는 중…")}</div> : !secRows.length ? <div className="placeholder">{T("2차 활용 정산 건이 없어요.")}</div> :
        <div className="tablewrap"><table><thead><tr>
          <th>{T("관리No")}</th><th>{T("내용")}</th><th>{T("브랜드")}</th><th>{T("청구액 (세전)")}</th><th>{T("내 몫 (세전)")}</th><th>{T("소비세")}</th><th>{T("내 몫 (세금 포함)")}</th><th>{T("상태")}</th><th>{T("확인")}</th>
        </tr></thead><tbody>
          {secRows.map((r) => (
            <tr key={r.id}><td className="num" style={{ color: "var(--faint)" }}>{r.no}</td><td><b>{r.title}</b></td><td>{r.brand}</td>
              <td className="num" style={{ color: "var(--muted)" }}>{r.claim != null ? yen(r.claim) : "—"}</td>
              <td className="num">{yen(r.ex)}</td><td className="num">{yen(r.tax)}</td>
              <td className="num" style={{ fontWeight: 700, color: r.done ? "var(--accent-ink)" : "var(--muted)" }}>{yen(r.total)}</td>
              <td><span className={`pill ${r.pill}`}><span className="d" />{r.status}</span></td>
              <td style={{ textAlign: "center" }}>{chk(r.done)}</td></tr>
          ))}
        </tbody></table></div>}
      {!allocs && secRows.length > 0 && <div style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 6 }}>{T("배분 기록이 아직 없어 승인된 2차 활용의 50% 예상액을 보여드려요. 브랜드 입금이 확인되면 확정됩니다.")}</div>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 24, marginTop: 14, fontSize: 14 }}>
        <span>{T("확정(체크) 합계")} <b className="num" style={{ color: "#3fb984" }}>{yen(confirmed)}</b></span>
        <span>{T("정산 예정 합계")} <b className="num" style={{ color: "var(--accent-ink)" }}>{yen(grand)}</b></span>
      </div>
    </div>
  </>);
}

/* CC 피드백 — 인사이트 + 참조자료(오리엔) 대조하며 피드백 작성 (REQ-005) */
function FeedbackView({ d, month }: { d: Bundle; month: string }) {
  // 선택한 월 기준으로 종료·휴면 CC 숨김 (계약종료는 종료한 달까지 보임). 선택 중인 CC는 「(종료)」를 붙여 남김
  const [showHidden, setShowHidden] = useState(false);
  const allActives = [...d.creators].filter((c) => c.status === "active").sort(cmpCreatorByCode);
  const [name, setName] = useState(() => (allActives.find((c) => !isHiddenCreator(c, month)) ?? allActives[0])?.name ?? "");
  const hiddenN = allActives.filter((c) => isHiddenCreator(c, month)).length;
  const actives = showHidden ? allActives : allActives.filter((c) => !isHiddenCreator(c, month) || c.name === name);
  const [body, setBody] = useState("");
  const [atts, setAtts] = useState<FeedbackAttachment[]>([]);
  const [upBusy, setUpBusy] = useState(false);
  const [orient, setOrient] = useState<OrientSheet[]>([]);
  const [busy, setBusy] = useState(false); const [saved, setSaved] = useState(false);
  useEffect(() => { getFeedbackFull(name, month, d.creators).then((r) => { setBody(r.body); setAtts(r.attachments); }).catch(() => { setBody(""); setAtts([]); }); setSaved(false); }, [name, month, d.creators]);
  useEffect(() => { getOrientSheets().then(setOrient).catch(() => setOrient([])); }, []);
  const cr = d.creators.find((c) => c.name === name);
  const mine = d.contents.filter((c) => c.creatorName === name);
  const ups = mine.filter((c) => c.status === "uploaded" && c.views > 0);
  const avgEng = ups.length ? (ups.reduce((s, c) => s + parseFloat(engRate(c)), 0) / ups.length).toFixed(1) : "—";
  const totViews = ups.reduce((s, c) => s + c.views, 0);
  const orientM = orient.filter((o) => o.yearMonth === month);
  async function save(nextAtts?: FeedbackAttachment[]) { setBusy(true); try { await saveFeedback(name, month, body, d.creators, nextAtts ?? atts); setSaved(true); setTimeout(() => setSaved(false), 1600); } catch (e) { alert(T("저장 실패: ") + (e as Error).message); } setBusy(false); }
  async function addCapture(file: File) {
    setUpBusy(true);
    try { const url = await uploadAttachment(file, "feedback"); const next = [...atts, { url, name: file.name }]; setAtts(next); await save(next); }
    catch (e) { alert(T("업로드 실패: ") + (e as Error).message); }
    setUpBusy(false);
  }
  async function removeCapture(i: number) { const next = atts.filter((_, idx) => idx !== i); setAtts(next); await save(next); }
  const stIn = { fontFamily: "var(--body)", fontSize: 13, padding: "8px 11px", borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)" } as const;
  return (<>
    <div className="filterbar">
      <select value={name} onChange={(e) => setName(e.target.value)}>{actives.map((c) => <option key={c.id} value={c.name}>{withCode(c.name)} · {c.handle}{hiddenSuffix(c, month)}</option>)}</select>
      <HiddenToggle n={hiddenN} on={showHidden} onChange={setShowHidden} />
      {cr && isHiddenCreator(cr, month) && <CreatorStateBadge c={cr} small />}
      <span className="count">{month.slice(0, 4)}. {+month.slice(5)}{T("월")}</span>
    </div>
    <div className="grid-kpi" style={{ marginBottom: 16 }}>
      <Kpi lab={T("팔로워")} val={fmt(cr?.followers ?? 0)} />
      <Kpi lab={T("평균 참여율")} val={avgEng} unit={avgEng === "—" ? "" : "%"} />
      <Kpi lab={T("총 조회수")} val={ups.length ? fmt(totViews) : "—"} />
      <Kpi lab={T("업로드")} val={mine.filter((c) => c.status === "uploaded").length} unit={T("건")} />
    </div>
    <div className="two">
      <div>
        <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("인사이트 · 작업물")}</h2><span className="hint">{withCode(name)}</span></div>
        <ContentArchive contents={mine} showCreator={false} showBrand={false} compact limit={6} />
      </div>
      <div>
        <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("참조자료")}</h2><span className="hint">{T("이번 달 오리엔시트")}</span></div>
        {!orientM.length ? <div className="placeholder" style={{ padding: 20 }}>{T("등록된 오리엔시트가 없어요.")}</div> :
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
            {orientM.map((o) => (
              <div key={o.id} className="card pad" style={{ padding: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className="chip"><span className="sw" style={{ background: BRAND_COLOR[o.brandName] ?? "var(--surface-3)" }} />{o.brandName}</span>
                  <b style={{ fontSize: 13 }}>{o.title}</b>
                  {o.fileUrl && <a className="btn sm" href={o.fileUrl} target="_blank" rel="noreferrer" style={{ marginLeft: "auto" }}>⬇ {T("파일")}</a>}
                </div>
                {o.description && <div style={{ marginTop: 6, fontSize: 12, color: "var(--muted)", whiteSpace: "pre-wrap" }}>{o.description}</div>}
              </div>
            ))}
          </div>}
        <div className="sec-h" style={{ marginTop: 0 }}><h2>✍ {T("피드백")}</h2></div>
        <textarea style={{ ...stIn, width: "100%", minHeight: 160, resize: "vertical" }} placeholder={T("인사이트·참조자료를 보고 크리에이터에게 전달할 피드백을 작성하세요.")} value={body} onChange={(e) => { setBody(e.target.value); setSaved(false); }} />
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 6 }}>📎 {T("인사이트 캡쳐 · 참고 이미지")}</div>
          {atts.length > 0 && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
            {atts.map((a, i) => (
              <div key={i} style={{ position: "relative", width: 84, height: 84, borderRadius: 9, overflow: "hidden", border: "1px solid var(--border)" }}>
                <a href={a.url} target="_blank" rel="noreferrer"><img src={a.url} alt={a.name} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} /></a>
                <button onClick={() => removeCapture(i)} title={T("삭제")} style={{ position: "absolute", top: 2, right: 2, width: 18, height: 18, borderRadius: 9, border: 0, background: "rgba(0,0,0,.6)", color: "#fff", fontSize: 11, cursor: "pointer", lineHeight: 1 }}>✕</button>
              </div>
            ))}
          </div>}
          <label className="btn sm" style={{ cursor: "pointer" }}>{upBusy ? T("업로드 중…") : "+ " + T("캡쳐 업로드")}
            <input type="file" accept="image/*" style={{ display: "none" }} disabled={upBusy} onChange={(e) => { const f = e.target.files?.[0]; if (f) addCapture(f); e.currentTarget.value = ""; }} /></label>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
          <button className="btn acc" disabled={busy} onClick={() => save()}>{saved ? "✓ " + T("저장됨") : busy ? T("저장 중…") : T("피드백 저장")}</button>
        </div>
      </div>
    </div>
  </>);
}

/* 크리에이터 관리 + 이번 달 할일 슬랙 리마인드 (관리자) */
function RosterView({ d, month }: { d: Bundle; month: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function sendReminder() {
    setBusy(true); setMsg("");
    try {
      let token = "";
      if (supabaseConfigured()) { const { data: { session } } = await getSupabase().auth.getSession(); token = session?.access_token ?? ""; }
      const res = await fetch("/api/reminders/todo", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ month }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "실패");
      setMsg(j.slackSent ? `${T("슬랙 전송 완료")} · ${T("대상")} ${j.creators}${T("명")}${j.behind ? ` · ${T("미완료")} ${j.behind}${T("명")}` : ""}` : (j.note || T("슬랙 미설정(전송 안 됨)")));
    } catch (e) { setMsg(T("전송 실패: ") + (e as Error).message); }
    setBusy(false);
  }
  return (<>
    <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("크리에이터 관리")}</h2>
      <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
        {msg && <span style={{ fontSize: 12, color: "var(--muted)" }}>{msg}</span>}
        <button className="btn acc" disabled={busy} onClick={sendReminder} title={T("제작 일정 진행 상황을 슬랙으로 전송")}>{busy ? T("전송 중…") : `📋 ${T("제작 일정 슬랙 리마인드")}`}</button>
      </span>
    </div>
    <RosterTable creators={d.creators} contents={d.contents} full />
  </>);
}

/* ── CREATOR ───────────────────────────── */
// 크리에이터 홈 ③ 「今月やること」 — 이번 달 배정 브랜드별 완료/배정 + 마감 임박·지연 (예전 빨간 알림 박스 내용을 여기로 흡수)
function MonthTasks({ d, me, mine, month, rem, onNav }: { d: Bundle; me: string; mine: Content[]; month: string; rem: { label: string; du: number }[]; onNav?: (pane: string) => void }) {
  const rows = d.assignments.filter((a) => a.creatorId === me && a.yearMonth === month && a.quota > 0).map((a) => {
    const forBrand = mine.filter((c) => c.kind === "pr" && c.status !== "canceled" && (c.brandName === a.brandId || c.brandId === a.brandId));
    const done = forBrand.filter((c) => c.status === "uploaded" && monthOf(c) === month).length;
    const registered = forBrand.filter((c) => contentMonth(c) === month).length;
    return { brand: a.brandId, quota: a.quota, done, registered };
  }).sort((a, b) => a.brand.localeCompare(b.brand));
  const left = rows.reduce((s, r) => s + Math.max(0, r.quota - r.done), 0);
  // 월말 7일 전부터는 남은 건을 빨간색으로
  const now = new Date();
  const curMonth = now.toLocaleDateString("sv-SE").slice(0, 7);
  const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const daysLeft = Math.round((endOfMonth.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400000);
  const monthEndNear = month === curMonth && daysLeft <= 7;
  const allDone = rows.length > 0 && left === 0 && rem.length === 0;
  const urgent = rem.some((r) => r.du < 0) || (monthEndNear && left > 0);
  return (
    <div className="card pad" style={{ marginBottom: 18, ...(urgent ? { borderLeft: "3px solid var(--critical)" } : {}) }}>
      <div className="sec-h" style={{ margin: "0 0 10px" }}>
        <h2>{T("이번 달 해야 할 일")}</h2>
        <span className="hint">{month.slice(0, 4)}. {+month.slice(5)}{T("월")}{month === curMonth ? ` · ${T("월말까지")} ${daysLeft <= 0 ? T("오늘") : `D-${daysLeft}`}` : ""}</span>
      </div>
      {!rows.length && !rem.length ? <div className="note">{T("이번 달 배정된 브랜드가 아직 없어요. 배정되면 여기에 표시됩니다.")}</div>
        : allDone ? <div style={{ fontWeight: 700, color: "var(--success)", fontSize: 14 }}>✓ {T("이번 달 할 일은 모두 끝났어요")}</div>
        : null}
      {rows.length > 0 && <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: allDone ? 10 : 0 }}>
        {rows.map((r) => {
          const p = r.quota ? Math.min(100, Math.round(r.done / r.quota * 100)) : 0;
          const gap = Math.max(0, r.quota - r.done);
          return <div key={r.brand}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}>
              <span style={{ width: 10, height: 10, borderRadius: 3, background: d.brands.find((b) => b.name === r.brand)?.color ?? BRAND_COLOR[r.brand] ?? "var(--surface-3)", flex: "none" }} />
              <b style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.brand}</b>
              <span className="num" style={{ whiteSpace: "nowrap" }}>{T("완료")} <b>{r.done}</b> / {T("배정")} {r.quota}</span>
            </div>
            <div style={{ height: 6, borderRadius: 4, background: "var(--surface-3)", marginTop: 5, overflow: "hidden" }}>
              <div style={{ width: `${p}%`, height: "100%", background: gap ? (monthEndNear ? "var(--critical)" : "var(--accent)") : "var(--success)" }} />
            </div>
            {gap > 0 && r.registered < r.quota && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>{T("일정 미등록")} {r.quota - r.registered}{T("건")} → {T("「제작 일정」에서 업로드 예정일을 입력하세요")}</div>}
          </div>;
        })}
      </div>}
      {rem.length > 0 && <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--critical)" }}>⏰ {T("마감 임박·지연")} {rem.length}{T("건")}</div>
        {rem.slice(0, 6).map((r, i) => <div key={i} style={{ fontSize: 13.5, display: "flex", justifyContent: "space-between", gap: 10 }}>
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.label}</span>
          <b style={{ color: r.du < 0 ? "var(--critical)" : "var(--warning)", whiteSpace: "nowrap" }}>{r.du < 0 ? `${T("납기 경과")} ${-r.du}${T("일")}` : r.du === 0 ? T("오늘 마감") : `D-${r.du}`}</b>
        </div>)}
      </div>}
      {(left > 0 || rem.length > 0) && onNav && <button className="btn" style={{ width: "100%", marginTop: 14, minHeight: 40 }} onClick={() => onNav("c-todo")}>{T("제작 일정 보기")} →</button>}
    </div>
  );
}

// 크리에이터 PR 안건 카드 (휴대폰) — 내부용 「다음 할 일」「차례」는 넣지 않음
const CREATOR_STEP: [number, string][] = [[2, "검토 중"], [3, "의뢰사 확인 중"], [4, "계약 완료"], [5, "제작·업로드"], [7, "정산 진행 중"], [8, "입금 완료"]];
const creatorStepLabel = (step: number) => T((CREATOR_STEP.find(([max]) => step <= max) ?? CREATOR_STEP[CREATOR_STEP.length - 1])[1]);
function CreatorDealCard({ dl }: { dl: Deal }) {
  const du = dl.dueDate ? Math.round((new Date(dl.dueDate).getTime() - Date.now()) / 86400000) : null;
  const done = dl.step >= 8;
  return (
    <div className="dl-card" style={{ cursor: "default" }}>
      <div className="dl-card-l1"><b className="clamp2">{dl.title}</b></div>
      <div className="dl-card-l2 clamp1">{dl.client || T("의뢰사 미정")}</div>
      <div className="dl-card-l3">
        <span className={`pill ${done ? "p-ok" : dl.step >= 4 ? "p-acc" : "p-plan"}`}><span className="d" />{creatorStepLabel(dl.step)}</span>
        <span style={{ fontSize: 13, color: !done && du != null && du < 0 && dl.step < 6 ? "var(--critical)" : "var(--muted)" }}>
          {T("납기")} {dl.dueDate ? `${+dl.dueDate.slice(5, 7)}/${+dl.dueDate.slice(8, 10)}` : T("미정")}
          {!done && dl.step < 6 && du != null && (du < 0 ? ` · ${T("납기 경과")} ${-du}${T("일")}` : du <= 7 ? ` · D-${du}` : "")}
        </span>
      </div>
      <div className="dl-card-l4" style={{ alignItems: "center" }}>
        <div style={{ flex: 1 }}>{T("PR 비용")} <b className="num">{yen(dl.fee)}</b></div>
        {dl.shareToken
          ? <a className="btn sm" style={{ minHeight: 40, display: "inline-flex", alignItems: "center" }} href={`/pr/${dl.shareToken}`} target="_blank" rel="noreferrer">🔗 {T("대시보드")}</a>
          : <span style={{ fontSize: 12, color: "var(--faint)" }}>{T("대시보드 준비 중")}</span>}
      </div>
    </div>
  );
}

export function CreatorView({ pane, d, scope, month = defaultMonth(), onNav }: { pane: string; d: Bundle; scope: string; month?: string; onNav?: (pane: string) => void }) {
  registerCreatorCodes(d.creators);
  const me = scope;
  const mine = d.contents.filter((c) => c.creatorName === me);
  const myFollowerPoints = useFollowerSeries(d.creators.find((x) => x.name === me)?.id);
  const myAudience = useAudience(d.creators.find((x) => x.name === me)?.id);
  const [secReqs, setSecReqs] = useState<SecondaryReq[]>([]);
  useEffect(() => { getSecondaryRequests().then(setSecReqs).catch(() => setSecReqs([])); }, []);
  // 마감 임박/지연 리마인드 (인앱)
  const dU = (ds?: string | null) => ds ? Math.round((new Date(ds).getTime() - Date.now()) / 86400000) : null;
  const rem: { label: string; du: number }[] = [];
  d.deals.filter((x) => x.creatorName === me && x.step < 5 && !x.droppedAt).forEach((x) => { const du = dU(x.dueDate); if (du != null && du <= 3) rem.push({ label: `PR ${x.title}`, du }); });
  mine.filter((c) => c.kind === "pr" && c.status === "planned").forEach((c) => { const du = dU(c.sched?.upload); if (du != null && du <= 3) rem.push({ label: c.product, du }); });
  rem.sort((a, b) => a.du - b.du);
  // 월말 기준 배정 미완료(미등록 포함) 경고 — 일정을 아직 안 잡은 물량도 잡아냄
  const now = new Date();
  const curMonth = now.toLocaleDateString("sv-SE").slice(0, 7);
  const todayD = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const daysLeft = Math.round((endOfMonth.getTime() - todayD.getTime()) / 86400000);
  const MONTH_WARN_DAYS = 7;
  const quotaWarn: { brand: string; quota: number; done: number; registered: number; gap: number }[] = [];
  if (daysLeft <= MONTH_WARN_DAYS) {
    d.assignments.filter((a) => a.creatorId === me && a.yearMonth === curMonth).forEach((a) => {
      const forBrand = mine.filter((c) => c.kind === "pr" && c.status !== "canceled" && (c.brandName === a.brandId || c.brandId === a.brandId) && contentMonth(c) === curMonth);
      const done = forBrand.filter((c) => c.status === "uploaded" && monthOf(c) === curMonth).length;
      const gap = a.quota - done;
      if (gap > 0) quotaWarn.push({ brand: a.brandId, quota: a.quota, done, registered: forBrand.length, gap });
    });
  }
  const warnCount = rem.length + quotaWarn.length;
  const remBanner = warnCount ? (
    <FoldBox style={{ padding: "12px 14px", borderRadius: 11, background: "var(--critical-weak)", borderLeft: "3px solid var(--critical)", marginBottom: 18 }}
      color="var(--critical)"
      title={<div style={{ fontWeight: 700, fontSize: 13, color: "var(--critical)", marginBottom: 6 }}>⏰ {T("마감 임박·지연 알림")} ({warnCount})</div>}
      summary={<>⏰ {T("마감 임박·지연")} {warnCount}{T("건")}</>}>
      {quotaWarn.length > 0 && <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: rem.length ? 8 : 0 }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--warning)" }}>📌 {T("이번 달 마감")} {daysLeft <= 0 ? T("오늘") : `D-${daysLeft}`} · {T("배정 미완료")}</div>
        {quotaWarn.map((q, i) => <div key={"q" + i} style={{ fontSize: 12.5, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <span><span className="chip" style={{ marginRight: 6 }}><span className="sw" style={{ background: BRAND_COLOR[q.brand] ?? "var(--surface-3)" }} />{q.brand}</span>{T("배정")} {q.quota}{T("건")} · {T("완료")} {q.done}{T("건")}{q.registered < q.quota && <span style={{ color: "var(--faint)" }}> · {T("일정 미등록")} {q.quota - q.registered}{T("건")}</span>}</span>
          <b style={{ color: "var(--critical)", whiteSpace: "nowrap" }}>{q.gap}{T("건 미완료")}</b>
        </div>)}
      </div>}
      {rem.length > 0 && <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {rem.slice(0, 6).map((r, i) => <div key={i} style={{ fontSize: 12.5, display: "flex", justifyContent: "space-between" }}>
          <span>{r.label}</span>
          <b style={{ color: r.du < 0 ? "var(--critical)" : "var(--warning)" }}>{r.du < 0 ? `${T("납기 경과")} ${-r.du}${T("일")}` : r.du === 0 ? T("오늘 마감") : `D-${r.du}`}</b>
        </div>)}
      </div>}
      <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>{T("‘제작 일정’에서 일정을 확인하고 업로드를 완료하세요.")}</div>
    </FoldBox>
  ) : null;
  if (pane === "c-growth") {
    const cr = d.creators.find((x) => x.name === me)!;
    const monthViews = mine.filter((c) => c.views).reduce((s, c) => s + c.views, 0);
    const series = myFollowerPoints.map((p) => p.followers);
      const aud = myAudience;
    const maxAge = Math.max(1, ...aud.ages.map((a) => a[1]));
    const ups2 = mine.filter((c) => c.status === "uploaded" && c.views > 0);
    const avgSave = ups2.length ? (ups2.reduce((s, c) => s + (c.saves / c.views * 100), 0) / ups2.length).toFixed(1) : "0";
    const hasReal = ups2.length > 0;
    // 홈 순서: ① 인스타 연결(끊김·미연결일 때만 크게) ② 스크린샷 요청(있을 때만) ③ 今月やること ④ 숫자 4개 ⑤ 팔로워 추이·오디언스 ⑥ 최근 게시물
    // (예전 「브랜드별 제작·투고 현황」 표와 빨간 「마감 임박·지연 알림」 박스는 ③에 합침)
    return (<>
      <IgCard creator={cr} />
      <InsightShotRequests contents={mine} />
      <MonthTasks d={d} me={me} mine={mine} month={month} rem={rem} onNav={onNav} />
      <div className="grid-kpi">
        <Kpi lab={T("팔로워")} val={fmt(cr?.followers ?? 0)} spark={recentRun(myFollowerPoints)} />
        <Kpi lab={T("이번 달 조회")} val={hasReal ? fmt(monthViews) : "—"} />
        <Kpi lab={T("평균 저장률")} val={hasReal ? avgSave : "—"} unit={hasReal ? "%" : ""} />
        <Kpi lab={T("업로드")} val={mine.filter((c) => c.status === "uploaded").length} unit={T("건")} />
      </div>
      <div className="two">
        <FollowerTrend points={myFollowerPoints} hint={cr?.handle} />
        <div className="card pad">
          <div className="sec-h" style={{ margin: "0 0 14px" }}><h2>{T("오디언스 · 성별")}</h2></div>
          {!hasAudience(aud) ? <div className="note">{T("오디언스 데이터는 Instagram 인사이트 연동 후 표시됩니다.")}</div> : <>
            <GenderSplit aud={aud} />
            <div className="sec-h" style={{ margin: "18px 0 8px" }}><h2>{T("연령대")}</h2></div>
            <div className="bars">{aud.ages.map(([l, v]) => (<div className="bar" key={l}><span>{l}</span><div className="track"><div className="fill" style={{ width: `${v / maxAge * 100}%` }} /></div><span className="pct">{v}%</span></div>))}</div>
            <GeoList title={T("국가")} items={aud.countries} />
            <GeoList title={T("도시")} items={aud.cities} />
          </>}
        </div>
      </div>
      <div className="sec-h"><h2>{T("최근 게시물")}</h2><span className="hint">{T("최근 게시물 · 클릭하면 재생")}</span></div>
      <ContentArchive contents={mine} showCreator={false} showBrand={false} compact limit={10} onMore={() => onNav?.("c-content")} />
    </>);
  }
  // PR 안건 + PR 정산 = 한 화면, 위 탭으로 전환
  if (pane === "c-deals" || pane === "c-revenue") return (<>
    <div className="subtabs" style={{ marginTop: 0 }}>
      {([["c-deals", "PR 안건"], ["c-revenue", "PR 정산"]] as const).map(([k, l]) => (
        <button key={k} className={pane === k ? "active" : ""} onClick={() => onNav?.(k)}>{T(l)}</button>
      ))}
    </div>
    {pane === "c-deals" ? <DealList deals={d.deals.filter((x) => x.creatorName === me && !x.droppedAt)} contents={d.contents} readonly />
      : <CreatorSettlement d={d} me={me} secReqs={secReqs} />}
  </>);
  if (pane === "c-content") return <ContentArchive contents={mine} showCreator={false} />;
  if (pane === "c-secondary") return <SecondaryView mode="creator" d={d} scope={me} />;
  if (pane === "c-profile") return <CreatorProfile d={d} me={me} />;
  if (pane === "c-todo") return (<>{remBanner}<CreatorTodo d={d} me={me} month={month} /></>);
  if (pane === "c-calendar") return (<>{remBanner}<CreatorTodo d={d} me={me} month={month} initialView="calendar" /></>);
  if (pane === "c-orient") return <OrientSheets d={d} mode="creator" month={month} />;
  return <Placeholder name={pane} />;
}

// ah!channel 에디터 전용 뷰 — 미디어(IG) 대시보드 + PR 안건 (우리 관리자와 deals 연동)
type AhDeal = { id: string; prNo: string | null; title: string; client: string | null; step: number; fee: number | null; tax: number | null; dueDate: string | null; uploadDate: string | null; receivedDate: string | null; createdAt: string | null; brief: string | null; shareUrl: string | null; invoiced: boolean; paidOn: string | null; paymentConfirmed: boolean };
type AhContent = { id: string; caption: string; permalink: string | null; thumbnailUrl: string | null; publishedAt: string | null; views: number | null; likes: number | null; comments: number | null; saved: number | null; shares: number | null; reach: number | null };
type AhMedia = { connected: boolean; name: string; handle: string | null; kpi: { followers: number | null; impressions: number | null; reach: number | null; newFollowers: number | null; contentCount: number }; followerSeries: { date: string; followers: number }[]; weeklyGrowth: { week: string; delta: number; pct: number }[]; audience: AudienceView; contents: AhContent[] };
const ahNf = (n?: number | null) => n == null ? "—" : n >= 1000000 ? (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "K" : String(n);
export function AhChannelView({ pane, month = defaultMonth(), onNav }: { pane: string; session?: { email: string; scope: string }; month?: string; onNav?: (p: string) => void }) {
  const [deals, setDeals] = useState<AhDeal[] | null>(null);
  const [media, setMedia] = useState<AhMedia | null>(null);
  const [reg, setReg] = useState(false);
  const [openC, setOpenC] = useState<AhContent | null>(null);
  const yen = (n?: number | null) => n == null ? "—" : "¥" + n.toLocaleString();
  async function authHeader() { const { data } = await getSupabase().auth.getSession(); return { Authorization: "Bearer " + (data.session?.access_token ?? ""), "Content-Type": "application/json" }; }
  async function load() {
    try { const r = await fetch("/api/ahchannel/deals", { headers: await authHeader() }); if (r.ok) setDeals((await r.json()).deals); else setDeals([]); }
    catch { setDeals([]); }
  }
  async function loadMedia() {
    try { const r = await fetch("/api/ahchannel/media", { headers: await authHeader() }); if (r.ok) setMedia(await r.json()); }
    catch { /* noop */ }
  }
  useEffect(() => { load(); loadMedia(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  // 미디어(IG) 홈
  if (pane === "ah-dash") {
    const m = media;
    const notConnected = !m || !m.connected;
    const maxW = Math.max(1, ...(m?.weeklyGrowth || []).map((w) => Math.abs(w.delta)));
    return (
      <div className="grid">
        {notConnected && <div style={{ padding: "12px 14px", marginBottom: 4, borderRadius: 10, background: "var(--accent-weak)", borderLeft: "3px solid var(--accent)", fontSize: 13 }}>
          ♪ <b>ah!channel</b> {T("인스타그램 연동 후 실데이터가 표시됩니다. (연동 요청은 81degree 관리자에게 문의)")}</div>}
        <div className="kpis">
          <Kpi lab={T("현재 팔로워")} val={ahNf(m?.kpi.followers)} />
          <Kpi lab={T("총 노출")} val={ahNf(m?.kpi.impressions)} />
          <Kpi lab={T("총 도달")} val={ahNf(m?.kpi.reach)} />
          <Kpi lab={T("신규 팔로우")} val={ahNf(m?.kpi.newFollowers)} />
          <Kpi lab={T("콘텐츠")} val={m?.kpi.contentCount ?? 0} unit={T("개")} />
        </div>
        <FollowerTrend points={m?.followerSeries || []} />
        <div className="card pad">
          <div className="sec-h" style={{ margin: "0 0 8px" }}><h2>{T("주간 성장")}</h2></div>
          {!(m?.weeklyGrowth || []).length ? <div className="note">{T("연동 후 표시됩니다.")}</div> :
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {m!.weeklyGrowth.map((w) => (
              <div key={w.week} style={{ display: "grid", gridTemplateColumns: "56px 1fr 120px", gap: 8, alignItems: "center", fontSize: 12.5 }}>
                <span style={{ color: "var(--muted)" }}>{w.week.slice(5)}</span>
                <div style={{ height: 8, background: "var(--surface-3)", borderRadius: 5, overflow: "hidden" }}><div style={{ height: "100%", width: `${Math.abs(w.delta) / maxW * 100}%`, background: "var(--accent)", borderRadius: 5 }} /></div>
                <span className="num" style={{ textAlign: "right", fontWeight: 700 }}>{w.delta >= 0 ? "+" : ""}{w.delta.toLocaleString()} ({w.pct >= 0 ? "+" : ""}{w.pct}%)</span>
              </div>
            ))}
          </div>}
        </div>
      </div>
    );
  }

  // 오디언스
  if (pane === "ah-audience") {
    const au = media?.audience;
    const has = hasAudience(au);
    return (
      <div className="grid">
        <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("오디언스")}</h2></div>
        {!has ? <div className="placeholder">{T("Instagram 연동·동기화 후 표시됩니다.")}</div> : <>
          <div className="card pad">
            <div className="sec-h" style={{ margin: "0 0 8px" }}><h2>{T("성별")}</h2></div>
            <GenderSplit aud={au!} />
          </div>
          <GeoList title={T("연령")} items={au!.ages} />
          <GeoList title={T("국가")} items={au!.countries} />
          <GeoList title={T("도시")} items={au!.cities} />
        </>}
      </div>
    );
  }

  // 콘텐츠
  if (pane === "ah-content") {
    const cs = media?.contents || [];
    return (<>
      <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("콘텐츠")}</h2><span style={{ marginLeft: "auto", color: "var(--faint)", fontSize: 12.5 }}>{cs.length}{T("개")}</span></div>
      {!cs.length ? <div className="placeholder">{T("Instagram 연동·동기화 후 콘텐츠가 표시됩니다.")}</div> :
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 14 }}>
        {cs.map((c) => (
          <button key={c.id} onClick={() => setOpenC(c)} style={{ textAlign: "left", cursor: "pointer", border: "1px solid var(--border)", background: "var(--surface)", borderRadius: 12, overflow: "hidden", padding: 0 }}>
            <div style={{ aspectRatio: "4/5", background: c.thumbnailUrl ? `center/cover url(${c.thumbnailUrl})` : "var(--surface-3)" }} />
            <div style={{ padding: "10px 12px" }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.4, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{c.caption || "—"}</div>
              <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 4 }}>{(c.publishedAt || "").slice(0, 10)}</div>
              <div style={{ fontSize: 12.5, marginTop: 6 }}>👁 <b>{ahNf(c.views)}</b></div>
            </div>
          </button>
        ))}
      </div>}
      {openC && <AhContentModal c={openC} onClose={() => setOpenC(null)} />}
    </>);
  }

  const list = deals ?? [];
  const active = list.filter((d) => d.step < 8);
  const thisMonthUp = list.filter((d) => (d.uploadDate || d.dueDate || "").slice(0, 7) === month);
  const unpaid = list.filter((d) => !d.paymentConfirmed);
  const unpaidSum = unpaid.reduce((s, d) => s + (d.fee || 0), 0);

  if (deals === null) return <div className="placeholder">{T("불러오는 중…")}</div>;

  if (pane === "ah-dash") return (
    <div className="grid">
      <div className="kpis">
        <Kpi lab={T("전체 ah!channel 안건")} val={list.length} unit={T("건")} />
        <Kpi lab={T("진행중")} val={active.length} unit={T("건")} />
        <Kpi lab={month + T(" 업로드 예정")} val={thisMonthUp.length} unit={T("건")} />
        <Kpi lab={T("미입금 합계")} val={yen(unpaidSum)} />
      </div>
      <div className="card">
        <div className="sec-h"><h2>{T("최근 ah!channel 안건")}</h2>{onNav && <button className="btn sm" onClick={() => onNav("ah-deals")}>{T("전체 보기")} →</button>}</div>
        {!list.length ? <div className="placeholder">{T("아직 등록된 안건이 없어요.")}</div> :
        <table className="tbl"><thead><tr><th>{T("번호")}</th><th>{T("안건")}</th><th>{T("의뢰사")}</th><th>{T("단계")}</th><th>{T("PR 비용")}</th><th>{T("대시보드")}</th></tr></thead>
        <tbody>{list.slice(0, 8).map((d) => (<tr key={d.id}>
          <td><b>{d.prNo ?? "—"}</b></td><td>{d.title}</td><td>{d.client ?? "—"}</td>
          <td><span className="chip">{DEAL_STEPS[d.step] ?? d.step}</span></td><td className="num">{yen(d.fee)}</td>
          <td>{d.shareUrl ? <a className="btn sm" href={d.shareUrl} target="_blank" rel="noreferrer">{T("열기")}</a> : "—"}</td>
        </tr>))}</tbody></table>}
      </div>
    </div>
  );

  if (pane === "ah-deals") return (<>
    <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("ah!channel PR 안건")}</h2>
      <button className="btn acc" onClick={() => setReg(true)}>+ {T("안건 등록")}</button></div>
    <div style={{ fontSize: 12.5, color: "var(--faint)", marginBottom: 12 }}>{T("여기서 등록한 안건은 81degree 관리자 어드민의 ‘ah!channel PR 안건’과 실시간으로 연동됩니다.")}</div>
    {!list.length ? <div className="placeholder">{T("아직 등록된 안건이 없어요. ‘안건 등록’으로 추가하세요.")}</div> :
    <table className="tbl"><thead><tr><th>{T("번호")}</th><th>{T("인입일")}</th><th>{T("납기")}</th><th>{T("안건")}</th><th>{T("의뢰사")}</th><th>{T("단계")}</th><th>{T("PR 비용")}</th><th>{T("입금")}</th><th>{T("대시보드")}</th></tr></thead>
    <tbody>{list.map((d) => (<tr key={d.id}>
      <td><b>{d.prNo ?? "—"}</b></td><td>{(d.receivedDate || d.createdAt || "").slice(0, 10) || "—"}</td><td>{(d.dueDate || d.uploadDate || "").slice(0, 10) || "—"}</td>
      <td>{d.title}</td><td>{d.client ?? "—"}</td><td><span className="chip">{DEAL_STEPS[d.step] ?? d.step}</span></td>
      <td className="num">{yen(d.fee)}</td><td>{d.paymentConfirmed ? "✅" : d.paidOn ? "🔵" : "—"}</td>
      <td>{d.shareUrl ? <a className="btn sm" href={d.shareUrl} target="_blank" rel="noreferrer">{T("열기")}</a> : "—"}</td>
    </tr>))}</tbody></table>}
    {reg && <AhRegisterModal onClose={() => setReg(false)} onSaved={() => { setReg(false); load(); }} authHeader={authHeader} />}
  </>);

  return <Placeholder name={pane} />;
}

function AhRegisterModal({ onClose, onSaved, authHeader }: { onClose: () => void; onSaved: () => void; authHeader: () => Promise<Record<string, string>> }) {
  const [f, setF] = useState({ title: "", client: "", fee: "", dueDate: "", brief: "" });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const inp: React.CSSProperties = { width: "100%", fontFamily: "var(--body)", fontSize: 14, padding: "9px 11px", borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)" };
  async function save() {
    if (!f.title.trim()) { setErr(T("안건명을 입력해주세요")); return; }
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/ahchannel/deals", { method: "POST", headers: await authHeader(), body: JSON.stringify({ ...f, fee: f.fee ? Number(f.fee) : null }) });
      if (r.ok) onSaved(); else { const j = await r.json().catch(() => ({})); setErr(j.error || T("등록 실패")); }
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  return (
    <Modal title={T("ah!channel PR 안건 등록")} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{T("취소")}</button><button className="btn acc" onClick={save} disabled={busy}>{busy ? T("등록 중…") : T("등록")}</button></>}>
      <Field label={T("안건명")}><input style={inp} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="grid2">
        <Field label={T("의뢰사")}><input style={inp} value={f.client} onChange={(e) => setF({ ...f, client: e.target.value })} /></Field>
        <Field label={T("납기")}><input type="date" style={inp} value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
      </div>
      <Field label={T("PR 비용(¥)")}><input type="number" inputMode="numeric" style={inp} value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} /></Field>
      <Field label={T("의뢰 내용")}><textarea style={{ ...inp, minHeight: 90, resize: "vertical" }} value={f.brief} onChange={(e) => setF({ ...f, brief: e.target.value })} /></Field>
      {err && <div style={{ color: "var(--critical)", fontSize: 13 }}>{err}</div>}
    </Modal>
  );
}

function AhContentModal({ c, onClose }: { c: AhContent; onClose: () => void }) {
  // 값이 없는 지표는 0이 아니라 「—」. 비율도 필요한 값이 모두 있을 때만 계산
  const nf = (n: number | null) => n == null ? "—" : n.toLocaleString();
  const rate = (a: number | null, b: number | null) => a != null && b ? +(a / b).toFixed(3) : null;
  const base = c.reach || c.views;
  const saveRate = rate(c.saved, base);
  const engSum = [c.likes, c.comments, c.saved, c.shares].every((x) => x == null) ? null : (c.likes ?? 0) + (c.comments ?? 0) + (c.saved ?? 0) + (c.shares ?? 0);
  const engRate = rate(engSum, base);
  const reachRate = rate(c.reach, c.views);
  const good: string[] = [], bad: string[] = [], tip: string[] = [];
  if ((c.views ?? 0) >= 300000) good.push(T("높은 조회수 · 高い表示数"));
  if (saveRate != null && saveRate >= 0.01) good.push(T("저장률 높음(정보성 소비) · 保存率高い"));
  if (engRate != null && engRate >= 0.03) good.push(T("참여율 양호 · エンゲージ良好"));
  if (c.comments != null && c.comments < 10) bad.push(T("댓글 적음 · コメント少なめ"));
  if (saveRate != null && saveRate < 0.005) bad.push(T("저장 유도 약함 · 保存誘導が弱い"));
  if (!good.length) good.push(T("표준 범위 · 標準範囲"));
  tip.push(saveRate != null && saveRate >= 0.01 ? T("저장 유도 포맷 유지 · 保存型維持") : T("저장 유도 요소 강화 · 保存要素を強化"));
  const cell = (lab: string, val: string) => (<div style={{ padding: "12px 14px", borderRight: "1px solid var(--border)", borderBottom: "1px solid var(--border)" }}><div style={{ fontSize: 11.5, color: "var(--faint)" }}>{lab}</div><div style={{ fontSize: 18, fontWeight: 800, marginTop: 2 }}>{val}</div></div>);
  return (
    <Modal title={c.caption || T("콘텐츠")} onClose={onClose} width={680}
      footer={<button className="btn acc" onClick={onClose}>{T("닫기")}</button>}>
      {c.permalink && <a href={c.permalink} target="_blank" rel="noreferrer" style={{ color: "var(--accent)", fontSize: 13, fontWeight: 600 }}>{T("인스타에서 보기 · Instagramで見る ↗")}</a>}
      <div style={{ marginTop: 12, display: "grid", gridTemplateColumns: "1fr 1fr 1fr", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
        {cell(T("조회수 表示"), nf(c.views))}{cell(T("도달 リーチ"), nf(c.reach))}{cell(T("좋아요 いいね"), nf(c.likes))}
        {cell(T("저장 保存"), nf(c.saved))}{cell(T("댓글 コメント"), nf(c.comments))}{cell(T("공유 シェア"), nf(c.shares))}
        {cell(T("저장률 保存率"), String(saveRate ?? "—"))}{cell(T("참여율 エンゲージ"), String(engRate ?? "—"))}{cell(T("도달률 リーチ率"), String(reachRate ?? "—"))}
      </div>
      <div style={{ marginTop: 14, background: "var(--surface-2)", borderRadius: 10, padding: 14 }}>
        <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 8 }}>✦ {T("AI 자동 분석")} <span style={{ fontSize: 11, color: "var(--faint)", fontWeight: 500 }}>{T("규칙 기반 · ルール")}</span></div>
        <div style={{ fontSize: 12.5, color: "var(--accent-ink)", fontWeight: 700 }}>{T("잘된 점 · 良い点")}</div>
        <ul style={{ margin: "4px 0 10px", paddingLeft: 18, fontSize: 12.5 }}>{good.map((x, i) => <li key={i}>{x}</li>)}</ul>
        {bad.length > 0 && <><div style={{ fontSize: 12.5, color: "var(--critical)", fontWeight: 700 }}>{T("아쉬운 점 · 改善点")}</div>
        <ul style={{ margin: "4px 0 10px", paddingLeft: 18, fontSize: 12.5 }}>{bad.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
        <div style={{ fontSize: 12.5, color: "var(--accent)", fontWeight: 700 }}>{T("제안 · 提案")}</div>
        <ul style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: 12.5 }}>{tip.map((x, i) => <li key={i}>{x}</li>)}</ul>
      </div>
    </Modal>
  );
}

function CreatorProfile({ d, me }: { d: Bundle; me: string }) {
  const creator = d.creators.find((c) => c.name === me);
  const [f, setF] = useState<Creator | null>(creator ? { ...creator, sns: { ...creator.sns }, rates: { ...creator.rates } } : null);
  const [busy, setBusy] = useState(false); const [ok, setOk] = useState(false); const [err, setErr] = useState("");
  if (!f || !creator) return <div className="placeholder">{T("연결된 크리에이터 정보가 없습니다.")}</div>;
  const up = (k: keyof Creator, v: unknown) => { setF((s) => ({ ...s!, [k]: v })); setOk(false); };
  function pickPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return;
    const rd = new FileReader(); rd.onload = () => up("photoUrl", rd.result as string); rd.readAsDataURL(file);
  }
  async function save() {
    setBusy(true); setErr("");
    try {
      const { data: { session } } = await getSupabase().auth.getSession();
      if (!session) { setErr(T("로그인이 필요합니다")); setBusy(false); return; }
      const payload = {
        name_kanji: f!.nameKanji, name_en: f!.nameEn, handle: f!.handle, photo_url: f!.photoUrl ?? null,
        category: f!.category, tone: f!.tone, intro: f!.intro, sns: f!.sns,
        about_me: f!.aboutMe ?? null, my_goal: f!.myGoal ?? null, best_works: f!.bestWorks ?? [],
        email: f!.email, phone: f!.phone, address: f!.address, address_en: f!.addressEn,
        bank_account: f!.bankAccount, invoice_reg_no: f!.invoiceRegNo, entity_type: f!.entityType,
      };
      const res = await fetch("/api/profile/update", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify(payload) });
      const j = await res.json().catch(() => ({}));
      setBusy(false);
      if (!res.ok) { setErr(j.error || T("저장 실패")); return; }
      Object.assign(creator!, f!); setOk(true);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  const ro = (label: string, val: React.ReactNode) => <Field label={label}><div style={{ padding: "9px 11px", background: "var(--surface-2)", borderRadius: 9, fontSize: 13, color: "var(--muted)" }}>{val ?? "—"}</div></Field>;
  const works = f.bestWorks ?? [];
  const setWorks = (w: BestWork[]) => up("bestWorks", w);
  const addWork = () => setWorks([...works, { url: "", views: "", likes: "", memo: "" }]);
  const upWork = (i: number, k: keyof BestWork, v: string) => setWorks(works.map((w, j) => (j === i ? { ...w, [k]: v } : w)));
  const rmWork = (i: number) => setWorks(works.filter((_, j) => j !== i));
  const moveWork = (i: number, dir: -1 | 1) => { const j = i + dir; if (j < 0 || j >= works.length) return; const w = [...works]; [w[i], w[j]] = [w[j], w[i]]; setWorks(w); };
  return (<div style={{ maxWidth: 680 }}>
    <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("내 프로필 관리")}</h2>
      <button className="btn acc" disabled={busy} onClick={save}>{busy ? T("저장 중…") : ok ? T("저장됨 ✓") : T("저장")}</button></div>
    {/* 내 계약 조건 (읽기 전용 · 본인 것만 — DB 권한상 다른 CC 정보는 내려오지 않음) */}
    <CreatorContractCard creator={creator} readonly />
    <div className="card pad">
      <Field label={T("프로필 사진")}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Avatar creator={f} name={f.name} size={56} radius={15} />
          <label className="btn" style={{ cursor: "pointer" }}>{T("사진 업로드")}<input type="file" accept="image/*" style={{ display: "none" }} onChange={pickPhoto} /></label>
          {f.photoUrl && <button className="btn" onClick={() => up("photoUrl", null)}>{T("제거")}</button>}
        </div>
      </Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        {ro(T("고유번호 (CC번호)"), f.code)}
        {ro(T("크리에이터명"), f.name)}
        <Field label={T("한자(일본어) 이름")}><input style={inp} value={f.nameKanji ?? ""} onChange={(e) => up("nameKanji", e.target.value)} /></Field>
        <Field label={T("영문 이름")}><input style={inp} value={f.nameEn ?? ""} onChange={(e) => up("nameEn", e.target.value)} /></Field>
        <Field label={T("인스타 핸들")}><input style={inp} value={f.handle ?? ""} onChange={(e) => up("handle", e.target.value)} /></Field>
        {ro(T("팔로워"), fmt(f.followers))}
        <Field label={T("주력 카테고리")}><input style={inp} value={f.category ?? ""} onChange={(e) => up("category", e.target.value)} /></Field>
        <Field label={T("콘텐츠 톤")}><input style={inp} value={f.tone ?? ""} onChange={(e) => up("tone", e.target.value)} /></Field>
      </div>
      <Field label={T("소개")}><textarea style={{ ...inp, minHeight: 60 }} value={f.intro ?? ""} onChange={(e) => up("intro", e.target.value)} /></Field>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "4px 0 8px" }}>{T("추가 SNS")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        {(["youtube", "tiktok", "x", "line"] as const).map((k) => (
          <Field key={k} label={k === "x" ? "X" : k}><input style={inp} value={f.sns[k] ?? ""} onChange={(e) => setF((s) => ({ ...s!, sns: { ...s!.sns, [k]: e.target.value } }))} /></Field>
        ))}
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, color: "var(--accent-ink)", margin: "12px 0 8px" }}>{T("나의 세계관")}</div>
      <Field label={T("About Me (나의 소개)")}>
        <textarea style={{ ...inp, minHeight: 120 }} value={f.aboutMe ?? ""} onChange={(e) => up("aboutMe", e.target.value)}
          placeholder={T("· 어떤 스타일로 발신하고 있나요?\n· 투고할 때 소중히 하는 것·양보할 수 없는 것은?\n· 팔로워가 내 어떤 부분을 좋아해 주나요?")} />
      </Field>
      <Field label={T("My Goal (나의 목표)")}>
        <textarea style={{ ...inp, minHeight: 120 }} value={f.myGoal ?? ""} onChange={(e) => up("myGoal", e.target.value)}
          placeholder={T("· 롤모델은 누구인가요?\n· 인스피레이션을 받는 곳은?\n· 콘텐츠를 통해 어떤 사람이 되고 싶나요?")} />
      </Field>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "10px 0 2px" }}>{T("My Best Works (대표 콘텐츠)")}</div>
      <div style={{ fontSize: 11.5, color: "var(--faint)", marginBottom: 8 }}>{T("가장 재생수가 좋은 영상 / 지금까지 올린 콘텐츠 중 자랑스러운 영상")}</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {works.map((w, i) => (
          <div key={i} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>#{i + 1}</span>
              <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                <button className="btn" style={{ padding: "3px 8px", fontSize: 12 }} disabled={i === 0} onClick={() => moveWork(i, -1)}>↑</button>
                <button className="btn" style={{ padding: "3px 8px", fontSize: 12 }} disabled={i === works.length - 1} onClick={() => moveWork(i, 1)}>↓</button>
                <button className="btn" style={{ padding: "3px 8px", fontSize: 12, color: "var(--critical)" }} onClick={() => rmWork(i)}>{T("삭제")}</button>
              </div>
            </div>
            <input style={inp} value={w.url ?? ""} onChange={(e) => upWork(i, "url", e.target.value)} placeholder={T("릴스 URL")} />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 8px" }}>
              <input style={inp} value={w.views ?? ""} onChange={(e) => upWork(i, "views", e.target.value)} placeholder={T("조회수 (예: 99만 재생)")} />
              <input style={inp} value={w.likes ?? ""} onChange={(e) => upWork(i, "likes", e.target.value)} placeholder={T("좋아요 (예: 12만)")} />
            </div>
            <input style={inp} value={w.memo ?? ""} onChange={(e) => upWork(i, "memo", e.target.value)} placeholder={T("메모")} />
          </div>
        ))}
        <button className="btn" style={{ alignSelf: "flex-start" }} onClick={addWork}>+ {T("대표 콘텐츠 추가")}</button>
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "12px 0 8px" }}>{T("연락처·정산 (본인 입력)")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        <Field label={T("이메일")}><input style={inp} type="email" value={f.email ?? ""} onChange={(e) => up("email", e.target.value)} /></Field>
        <Field label={T("전화번호")}><input style={inp} value={f.phone ?? ""} onChange={(e) => up("phone", e.target.value)} /></Field>
      </div>
      <Field label={T("주소")}><input style={inp} value={f.address ?? ""} onChange={(e) => up("address", e.target.value)} /></Field>
      <Field label={T("영문 주소")}><input style={inp} value={f.addressEn ?? ""} onChange={(e) => up("addressEn", e.target.value)} /></Field>
      <Field label={T("은행계좌")}><input style={inp} value={f.bankAccount ?? ""} onChange={(e) => up("bankAccount", e.target.value)} /></Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        <Field label={T("인보이스 등록번호 (T번호)")}><input style={inp} value={f.invoiceRegNo ?? ""} onChange={(e) => up("invoiceRegNo", e.target.value)} /></Field>
        <Field label={T("구분")}><select style={inp} value={f.entityType ?? "individual"} onChange={(e) => up("entityType", e.target.value)}><option value="individual">{T("개인")}</option><option value="corporation">{T("법인")}</option></select></Field>
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", margin: "8px 0 8px" }}>{T("PR 단가 (회사 관리 · 읽기전용)")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        {ro(T("릴스 1건당"), yen(f.rates.reels))}
      </div>
      {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 10 }}>{err}</div>}
      <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 10 }}>{T("※ 계약·보수·단가·번호는 회사가 관리합니다. 본인 정보(이름·연락처·계좌·SNS·사진)를 직접 입력·수정하세요.")}</div>
    </div>
  </div>);
}

// 제작 일정 캘린더 (월/주) — 크리에이터 콘텐츠 단계 일정을 달력으로
interface CalEvent { date: string; label: string; kind: string }
const CAL_WD = ["일", "월", "화", "수", "목", "금", "토"];
const CAL_WD_JA = ["日", "月", "火", "水", "木", "金", "土"];
const KIND_COLOR: Record<string, string> = { plan: "#6aa9ff", shoot: "#c9793a", edit: "#a97ade", upload: "#3fb984", deal: "#e0a13a" };
const calYmd = (d: Date) => { try { return d.toLocaleDateString("sv-SE").slice(0, 10); } catch { return ""; } };
function ProductionCalendar({ events }: { events: CalEvent[] }) {
  const [mode, setMode] = useState<"month" | "week">("month");
  const [cur, setCur] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); });
  const [narrow, setNarrow] = useState(false);
  const [sel, setSel] = useState<string>(() => calYmd(new Date()));
  useEffect(() => {
    const h = () => setNarrow(window.innerWidth < 560);
    h(); window.addEventListener("resize", h); return () => window.removeEventListener("resize", h);
  }, []);
  const today = calYmd(new Date());
  const byDate: Record<string, CalEvent[]> = {};
  for (const e of events) (byDate[e.date] = byDate[e.date] || []).push(e);
  const wd = getLang() === "ja" ? CAL_WD_JA : CAL_WD;
  function move(dir: number) { const d = new Date(cur); if (mode === "month") d.setMonth(d.getMonth() + dir); else d.setDate(d.getDate() + dir * 7); setCur(d); }
  function goToday() { const n = new Date(); setCur(new Date(n.getFullYear(), n.getMonth(), n.getDate())); }

  // 월: 일요일 시작 6주 42칸 / 주: 해당 주 일~토
  let cells: Date[] = [];
  if (mode === "month") {
    const first = new Date(cur.getFullYear(), cur.getMonth(), 1);
    const start = new Date(first); start.setDate(1 - first.getDay());
    for (let i = 0; i < 42; i++) { const dd = new Date(start); dd.setDate(start.getDate() + i); cells.push(dd); }
  } else {
    const ws = new Date(cur); ws.setDate(cur.getDate() - cur.getDay());
    for (let i = 0; i < 7; i++) { const dd = new Date(ws); dd.setDate(ws.getDate() + i); cells.push(dd); }
  }
  const title = mode === "month" ? `${cur.getFullYear()}. ${cur.getMonth() + 1}${T("월")}`
    : `${calYmd(cells[0]).slice(5).replace("-", "/")} ~ ${calYmd(cells[6]).slice(5).replace("-", "/")}`;
  const btn = { fontFamily: "var(--body)", fontSize: 12.5, fontWeight: 600, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)", cursor: "pointer" } as const;

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <button style={btn} onClick={goToday}>{T("오늘")}</button>
        <button style={{ ...btn, padding: "6px 9px" }} onClick={() => move(-1)}>‹</button>
        <button style={{ ...btn, padding: "6px 9px" }} onClick={() => move(1)}>›</button>
        <b style={{ fontSize: 15, marginLeft: 4 }}>{title}</b>
        <span style={{ marginLeft: "auto", display: "inline-flex", border: "1px solid var(--border-strong)", borderRadius: 8, overflow: "hidden" }}>
          <button style={{ ...btn, border: 0, borderRadius: 0, background: mode === "month" ? "var(--accent-weak)" : "var(--surface)", color: mode === "month" ? "var(--accent-ink)" : "var(--muted)" }} onClick={() => setMode("month")}>{T("월간")}</button>
          <button style={{ ...btn, border: 0, borderRadius: 0, background: mode === "week" ? "var(--accent-weak)" : "var(--surface)", color: mode === "week" ? "var(--accent-ink)" : "var(--muted)" }} onClick={() => setMode("week")}>{T("주간")}</button>
        </span>
      </div>

      {mode === "month" ? (
       <>
        <div style={{ border: "1px solid var(--border)", borderRadius: 12, overflow: "hidden", background: "var(--surface)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)" }}>
            {wd.map((w, i) => <div key={w} style={{ padding: "7px 2px", textAlign: "center", fontSize: 10.5, fontWeight: 700, color: i === 0 ? "var(--critical)" : i === 6 ? "#6aa9ff" : "var(--faint)", borderBottom: "1px solid var(--border)" }}>{w}</div>)}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)" }}>
            {cells.map((dd, i) => {
              const ds = calYmd(dd); const evs = byDate[ds] || []; const inMonth = dd.getMonth() === cur.getMonth(); const isToday = ds === today; const isSel = ds === sel;
              return (
                <button key={i} onClick={() => setSel(ds)} style={{ textAlign: "left", font: "inherit", cursor: "pointer", minHeight: narrow ? 46 : 82, padding: narrow ? "3px 2px" : 4, borderRight: (i % 7 !== 6) ? "1px solid var(--border)" : 0, borderBottom: i < 35 ? "1px solid var(--border)" : 0, borderTop: 0, borderLeft: 0, background: isSel ? "var(--accent-weak)" : inMonth ? "transparent" : "var(--surface-2)", opacity: inMonth ? 1 : 0.5, display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: isToday ? "#fff" : dd.getDay() === 0 ? "var(--critical)" : dd.getDay() === 6 ? "#6aa9ff" : "var(--muted)", background: isToday ? "var(--accent)" : "transparent", borderRadius: 999, minWidth: 18, height: 18, lineHeight: "18px", textAlign: "center", padding: "0 2px" }}>{dd.getDate()}</span>
                  {narrow ? (
                    <span style={{ display: "flex", flexWrap: "wrap", gap: 2, justifyContent: "center", maxWidth: "100%" }}>
                      {evs.slice(0, 4).map((e, j) => <span key={j} style={{ width: 5, height: 5, borderRadius: 999, background: KIND_COLOR[e.kind] ?? "#888" }} />)}
                    </span>
                  ) : (
                    <span style={{ display: "flex", flexDirection: "column", gap: 2, width: "100%" }}>
                      {evs.slice(0, 3).map((e, j) => <span key={j} title={e.label} style={{ fontSize: 9.5, fontWeight: 600, padding: "1px 4px", borderRadius: 4, background: (KIND_COLOR[e.kind] ?? "#888") + "26", color: KIND_COLOR[e.kind] ?? "var(--ink)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.label}</span>)}
                      {evs.length > 3 && <span style={{ fontSize: 9.5, color: "var(--faint)", paddingLeft: 4 }}>+{evs.length - 3}</span>}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
        {/* 선택한 날짜 상세 */}
        <div className="card pad" style={{ marginTop: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>{sel.replace(/-/g, ". ")} · {(byDate[sel] || []).length}{T("건")}</div>
          {!(byDate[sel] || []).length ? <div style={{ color: "var(--faint)", fontSize: 12.5 }}>{T("일정 없음")}</div> :
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {(byDate[sel] || []).map((e, j) => <div key={j} style={{ fontSize: 12.5, fontWeight: 600, display: "flex", alignItems: "center", gap: 8 }}><span style={{ width: 8, height: 8, borderRadius: 999, background: KIND_COLOR[e.kind] ?? "#888", flexShrink: 0 }} />{e.label}</div>)}
            </div>}
        </div>
       </>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {cells.map((dd, i) => {
            const ds = calYmd(dd); const evs = byDate[ds] || []; const isToday = ds === today;
            return (
              <div key={i} style={{ display: "flex", gap: 12, padding: "10px 12px", borderRadius: 10, background: "var(--surface)", border: `1px solid ${isToday ? "var(--accent)" : "var(--border)"}` }}>
                <div style={{ width: 44, flexShrink: 0, textAlign: "center" }}>
                  <div style={{ fontSize: 10.5, color: dd.getDay() === 0 ? "var(--critical)" : dd.getDay() === 6 ? "#6aa9ff" : "var(--faint)", fontWeight: 700 }}>{wd[dd.getDay()]}</div>
                  <div className="num" style={{ fontSize: 18, fontWeight: 700 }}>{dd.getDate()}</div>
                </div>
                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4, justifyContent: "center" }}>
                  {!evs.length ? <span style={{ color: "var(--faint)", fontSize: 12 }}>—</span> :
                    evs.map((e, j) => <div key={j} style={{ fontSize: 12.5, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 7, height: 7, borderRadius: 999, background: KIND_COLOR[e.kind] ?? "#888", flexShrink: 0 }} />{e.label}</div>)}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 10, fontSize: 11, color: "var(--muted)" }}>
        {SCHED_STAGES.map((s) => <span key={s.k} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: KIND_COLOR[s.k] }} />{T(s.label)}</span>)}
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: KIND_COLOR.deal }} />PR</span>
      </div>
    </div>
  );
}

function CreatorTodo({ d, me, month = defaultMonth(), initialView = "list" }: { d: Bundle; me: string; month?: string; initialView?: "list" | "calendar" }) {
  const [, setTick] = useState(0);
  const [view, setView] = useState<"list" | "calendar">(initialView);
  const mobile = useIsMobile(); // 휴대폰 폭이면 표 대신 카드 (PC는 표 그대로)
  const [shipOpen, setShipOpen] = useState<Set<string>>(new Set()); // 카드의 택배 정보 펼침 여부
  const toggleShip = (id: string) => setShipOpen((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  // 캘린더 이벤트: 내 콘텐츠 단계 일정 + PR 안건 일정 (전 기간, 캘린더가 월 이동)
  const calEvents: CalEvent[] = [];
  for (const c of d.contents) {
    if (c.creatorName !== me || c.status === "canceled" || c.kind === "own") continue;
    const b = c.brandName || c.client || "";
    for (const s of SCHED_STAGES) { const dt = c.sched?.[s.k as keyof ContentSched]; if (dt) calEvents.push({ date: String(dt).slice(0, 10), label: `${b} ${T(s.label)}`, kind: s.k }); }
  }
  for (const dl of d.deals) {
    if (dl.creatorName !== me || dl.droppedAt) continue;
    const sc = (dl.sched ?? {}) as Record<string, string>;
    for (const s of SCHED_STAGES) { const dt = sc[s.k] || (s.k === "upload" ? dl.uploadDate : null); if (dt) calEvents.push({ date: String(dt).slice(0, 10), label: `PR ${dl.title}`, kind: s.k === "upload" ? "deal" : s.k }); }
  }
  const brandsAsg = d.assignments.filter((a) => a.creatorId === me && a.yearMonth === month);
  const myContentsFor = (brand: string) => d.contents.filter((c) => c.creatorName === me && c.status !== "canceled" && (c.brandName === brand || c.brandId === brand) && contentMonth(c) === month);
  const totalQ = brandsAsg.reduce((s, a) => s + a.quota, 0);
  const totalDone = d.contents.filter((c) => c.creatorName === me && c.status === "uploaded" && monthOf(c) === month && c.kind === "pr").length;
  const stIn = { fontFamily: "var(--body)", fontSize: 12.5, padding: "5px 7px", borderRadius: 7, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--ink)" } as const;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<string | null>(null);
  const toggle = (brand: string) => setCollapsed((prev) => { const n = new Set(prev); n.has(brand) ? n.delete(brand) : n.add(brand); return n; });
  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast((v) => (v === msg ? null : v)), 1800); };
  const stampPub = (c: Content) => { c.publishedAt = c.status === "uploaded" ? (c.sched.upload || localToday()) : null; };
  function setDate(c: Content, stage: string, val: string) { c.sched = { ...c.sched, [stage]: val }; if (stage === "upload") c.plannedDate = val; stampPub(c); setTick((t) => t + 1); updateContentSchedule(c.id, c.sched as Record<string, string>, c.status).catch(() => { }); }
  function setStatus(c: Content, st: string) { c.status = st as Content["status"]; stampPub(c); setTick((t) => t + 1); updateContentSchedule(c.id, c.sched as Record<string, string>, st).catch(() => { }); }
  function setUrl(c: Content, val: string) { c.permalink = val; setTick((t) => t + 1); }
  function setSample(c: Content, v: boolean) { c.sampleReceived = v; setTick((t) => t + 1); patchContentFields(c.id, { sample_received: v }).catch(() => { }); }
  function setSampleStatus(c: Content, v: "" | "received" | "waiting") { c.sampleStatus = v || null; c.sampleReceived = v === "received"; setTick((t) => t + 1); patchContentFields(c.id, { sample_status: v || null, sample_received: v === "received" }).catch(() => { }); }
  function setSampleShip(c: Content, field: "courier" | "tracking", val: string) {
    if (field === "courier") c.sampleCourier = val; else c.sampleTracking = val;
    setTick((t) => t + 1);
    patchContentFields(c.id, field === "courier" ? { sample_courier: val || null } : { sample_tracking: val || null }).catch(() => { });
  }
  async function saveRow(c: Content, brand: string) {
    try {
      const clean = canonicalIgUrl(c.permalink) || null; c.permalink = clean ?? undefined; // 공유토큰 제거해 저장
      await updateContentSchedule(c.id, c.sched as Record<string, string>, c.status);
      await patchContentFields(c.id, { permalink: clean });
      setCollapsed((prev) => new Set(prev).add(brand)); // 저장하면 폴더 닫힘
      showToast(T("일정 추가 완료"));
    } catch (e) { alert(T("저장 실패: ") + (e as Error).message); }
  }
  const openCal = (e: React.MouseEvent<HTMLInputElement>) => { try { (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.(); } catch { /* noop */ } };
  async function genShort(brand: string, qty: number) {
    const items = myContentsFor(brand);
    try { for (let i = items.length; i < qty; i++) { const nc = await createPlannedContent(brand, me, `${brand} ${T("콘텐츠")} ${i + 1}`, d.brands, d.creators, month); d.contents.push(nc); } setTick((t) => t + 1); }
    catch (e) { alert(T("생성 실패: ") + (e as Error).message); }
  }
  async function addOne(brand: string) { try { const items = myContentsFor(brand); const nc = await createPlannedContent(brand, me, `${brand} ${T("콘텐츠")} ${items.length + 1}`, d.brands, d.creators, month); d.contents.push(nc); setTick((t) => t + 1); } catch (e) { alert(T("생성 실패: ") + (e as Error).message); } }
  async function del(c: Content) { if (!confirm(`'${c.product}' ${T("삭제할까요?")}`)) return; try { await deleteContent(c.id); const i = d.contents.indexOf(c); if (i >= 0) d.contents.splice(i, 1); setTick((t) => t + 1); } catch (e) { alert(T("삭제 실패: ") + (e as Error).message); } }
  const segBtn = (on: boolean) => ({ fontFamily: "var(--body)", fontSize: 12.5, fontWeight: 700, padding: "7px 14px", borderRadius: 8, border: 0, cursor: "pointer", background: on ? "var(--accent-weak)" : "transparent", color: on ? "var(--accent-ink)" : "var(--muted)" } as const);
  return (<>
    <OrientBanner month={month} />
    <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
      <span style={{ display: "inline-flex", border: "1px solid var(--border-strong)", borderRadius: 9, overflow: "hidden" }}>
        <button style={segBtn(view === "list")} onClick={() => setView("list")}>{T("리스트")}</button>
        <button style={segBtn(view === "calendar")} onClick={() => setView("calendar")}>📅 {T("캘린더")}</button>
      </span>
    </div>
    {view === "calendar" ? <ProductionCalendar events={calEvents} /> : <>
    <div className="card pad" style={{ marginBottom: 18 }}>
      <div className="ring-wrap" style={{ marginBottom: 6 }}>
        <Ring p={totalQ ? Math.round(totalDone / totalQ * 100) : 0} label={`${totalDone}/${totalQ}`} />
        <div><div style={{ fontWeight: 600, fontSize: 15 }}>{T("이번 달 배정")} {totalQ}{T("건 중")} {totalDone}{T("건 완료")}</div>
          <div className="note">{T("남은")} {Math.max(0, totalQ - totalDone)}{T("건 · 아래 브랜드별로 기획→촬영→편집→업로드를 진행하세요")}</div></div>
      </div>
    </div>
    {!brandsAsg.length ? <div className="placeholder">{T("이 달 배정된 브랜드가 없어요.")}</div> :
      brandsAsg.map((a) => {
        const brand = a.brandId; const items = myContentsFor(brand);
        const done = items.filter((c) => c.status === "uploaded").length;
        const short = a.quota - items.length;
        const isOpen = !collapsed.has(brand);
        return (
          <div key={brand} className="card pad" style={{ marginBottom: 14 }}>
            <div className="sec-h" style={{ margin: isOpen ? "0 0 12px" : 0, cursor: "pointer" }} onClick={() => toggle(brand)}>
              <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12, color: "var(--muted)", transition: "transform .15s", transform: isOpen ? "rotate(90deg)" : "none", display: "inline-block", width: 12 }}>▶</span>
                <span className="chip"><span className="sw" style={{ background: BRAND_COLOR[brand] ?? "var(--surface-3)" }} />{brand}</span>
                <span style={{ fontWeight: 600 }}>{T("배정")} {a.quota}{T("건")} · {T("완료")} {done}{T("건")}</span>
                {done >= a.quota && a.quota > 0 && <span className="pill p-ok" style={{ fontSize: 10.5 }}><span className="d" />{T("완료")}</span>}
              </h2>
              <span style={{ display: "flex", gap: 6 }} onClick={(e) => e.stopPropagation()}>
                {isOpen && short > 0 && <button className="btn acc sm" onClick={() => genShort(brand, a.quota)}>{T("일정 등록")} ({short})</button>}
                {isOpen && <button className="btn sm" onClick={() => addOne(brand)}>+ {T("추가")}</button>}
              </span>
            </div>
            {!isOpen ? null : !items.length ? <div className="note">{T("아직 콘텐츠가 없어요. ‘일정 등록’으로 시작하세요.")}</div> :
              mobile ? (
              /* 휴대폰: 콘텐츠 1개 = 카드 1장 (표와 같은 입력칸·같은 저장 함수) */
              <div className="sc-list">
                {items.map((c) => (
                  <SchedCard key={c.id} title={contentLabel(c, d.contents)} uploaded={c.status === "uploaded"} uploadDate={c.sched.upload}>
                    {/* ① 콘텐츠 이름 + 상태 (고르면 바로 저장) */}
                    <div className="sc-head">
                      <div className="sc-title" style={{ flex: 1 }}>{contentLabel(c, d.contents)}</div>
                      <select className="sc-in sc-status" value={c.status} onChange={(e) => setStatus(c, e.target.value)} aria-label={T("상태")}><option value="planned">{T("예정")}</option><option value="uploaded">{T("업로드")}</option></select>
                    </div>
                    {/* ② 다음에 할 일 */}
                    <SchedNextLine sched={c.sched} uploaded={c.status === "uploaded"} sampleWaiting={c.sampleStatus === "waiting"} />
                    {/* ③ 날짜 4개 (고르면 바로 저장) */}
                    <SchedDates sched={c.sched} onChange={(k, v) => setDate(c, k, v)} />
                    {/* ④ 샘플 상태 (고르면 바로 저장) + 택배 정보는 눌러서 펼치기 */}
                    <div>
                      <select className="sc-in" value={c.sampleStatus ?? ""} onChange={(e) => setSampleStatus(c, e.target.value as "" | "received" | "waiting")} aria-label={T("샘플 상태")} style={{ fontWeight: 600, color: c.sampleStatus === "waiting" ? "#d98a4a" : c.sampleStatus === "received" ? "#3fb984" : "var(--muted)" }}>
                        <option value="">📦 {T("샘플 상태 미지정")}</option><option value="received">📦 {T("샘플 수령 완료")}</option><option value="waiting">📦 {T("샘플 미수령")}</option>
                      </select>
                      {c.sampleReceived && <>
                        <button type="button" className="sc-foldbtn" style={{ display: "block", marginTop: 8, textAlign: "left" }} onClick={() => toggleShip(c.id)} aria-expanded={shipOpen.has(c.id)}>
                          {shipOpen.has(c.id) ? "▾" : "▸"} {T("택배 정보")}{!shipOpen.has(c.id) && (c.sampleCourier || c.sampleTracking) ? ` (${[c.sampleCourier, c.sampleTracking].filter(Boolean).join(" · ")})` : ""}
                        </button>
                        {shipOpen.has(c.id) && <div className="sc-dates" style={{ marginTop: 6 }}>
                          <input className="sc-in" placeholder={T("택배사")} value={c.sampleCourier ?? ""} onChange={(e) => setSampleShip(c, "courier", e.target.value)} aria-label={T("택배사")} />
                          <input className="sc-in" placeholder={T("송장번호")} value={c.sampleTracking ?? ""} onChange={(e) => setSampleShip(c, "tracking", e.target.value)} aria-label={T("송장번호")} />
                        </div>}
                      </>}
                    </div>
                    {/* ⑤ 업로드 주소 (저장 버튼을 눌러야 저장) */}
                    <div>
                      <input className="sc-in" type="url" inputMode="url" placeholder={T("업로드 URL 입력")} value={c.permalink ?? ""} onChange={(e) => setUrl(c, e.target.value)} aria-label={T("업로드 URL 입력")} />
                      <div className="sc-hint">{T("업로드 주소는 ‘저장’을 눌러야 저장돼요")}</div>
                      {(c.permalink || (c.views ?? 0) > 0 || (c.likes ?? 0) > 0 || (c.comments ?? 0) > 0) && <div style={{ marginTop: 6 }}><ContentActions c={c} /></div>}
                    </div>
                    {/* ⑥ 저장은 크게, 삭제는 작게 */}
                    <div className="sc-actions">
                      <button className="btn acc sc-save" onClick={() => saveRow(c, brand)}>{T("저장")}</button>
                      <button className="btn sc-del" onClick={() => del(c)}>{T("삭제")}</button>
                    </div>
                  </SchedCard>
                ))}
              </div>
              ) :
              <div className="tablewrap"><table><thead><tr>
                <th>{T("콘텐츠")}</th>{SCHED_STAGES.map((s) => <th key={s.k}>{T(s.label)}</th>)}<th>{T("상태")}</th><th></th>
              </tr></thead><tbody>
                {items.map((c) => (
                  <tr key={c.id}>
                    <td style={{ minWidth: 200 }}>
                      <b style={{ fontSize: 13 }}>{contentLabel(c, d.contents)}</b>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 5 }}>
                        <input style={{ ...stIn, flex: 1, minWidth: 130 }} placeholder={T("업로드 URL 입력")} value={c.permalink ?? ""} onChange={(e) => setUrl(c, e.target.value)} />
                        <ContentActions c={c} />
                      </div>
                      <div style={{ marginTop: 7 }}>
                        <select value={c.sampleStatus ?? ""} onChange={(e) => setSampleStatus(c, e.target.value as "" | "received" | "waiting")} title={T("샘플 상태")} style={{ fontSize: 12, fontWeight: 600, padding: "3px 6px", borderRadius: 7, border: "1px solid var(--border)", background: "var(--surface)", color: c.sampleStatus === "waiting" ? "#d98a4a" : c.sampleStatus === "received" ? "#3fb984" : "var(--muted)" }}>
                          <option value="">📦 {T("샘플 상태 미지정")}</option><option value="received">📦 {T("샘플 수령 완료")}</option><option value="waiting">📦 {T("샘플 미수령")}</option>
                        </select>
                      </div>
                      {c.sampleReceived && <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                        <input style={{ ...stIn, flex: "1 1 100px", minWidth: 90 }} placeholder={T("택배사")} value={c.sampleCourier ?? ""} onChange={(e) => setSampleShip(c, "courier", e.target.value)} />
                        <input style={{ ...stIn, flex: "1 1 130px", minWidth: 110 }} placeholder={T("송장번호")} value={c.sampleTracking ?? ""} onChange={(e) => setSampleShip(c, "tracking", e.target.value)} />
                      </div>}
                    </td>
                    {SCHED_STAGES.map((s) => <td key={s.k}><input type="date" style={{ ...stIn, cursor: "pointer" }} value={c.sched[s.k as keyof typeof c.sched] ?? ""} onClick={openCal} onChange={(e) => setDate(c, s.k, e.target.value)} /></td>)}
                    <td><select style={stIn} value={c.status} onChange={(e) => setStatus(c, e.target.value)}><option value="planned">{T("예정")}</option><option value="uploaded">{T("업로드")}</option></select></td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <button className="btn acc sm" style={{ padding: "5px 10px", fontSize: 11.5, marginRight: 6, minWidth: 62 }} onClick={() => saveRow(c, brand)}>{T("저장")}</button>
                      <button className="btn" style={{ padding: "5px 9px", fontSize: 11.5, color: "var(--critical)", borderColor: "var(--critical)" }} onClick={() => del(c)}>{T("삭제")}</button>
                    </td>
                  </tr>
                ))}
              </tbody></table></div>}
          </div>
        );
      })}
    </>}
    {toast && <div style={{ position: "fixed", left: "50%", bottom: 90, transform: "translateX(-50%)", zIndex: 90, background: "var(--accent)", color: "#0b0f0d", fontWeight: 800, fontSize: 13.5, padding: "11px 20px", borderRadius: 11, boxShadow: "0 8px 28px rgba(0,0,0,.35)", display: "flex", alignItems: "center", gap: 8 }}>✓ {toast}</div>}
  </>);
}

