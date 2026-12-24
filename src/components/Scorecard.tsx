"use client";
// CC 평가 스코어카드 v1 (운영진 전용) — 첫 화면 5초 안에 "누가 주의가 필요한가"
// 데이터: 서버 /api/scorecard (운영진만). 연습용 예시 데이터 모드에서는 같은 계산 규칙을 브라우저에서 돌림.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bundle } from "./dashboards";
import { Modal } from "./Modal";
import { CreatorStateBadge } from "./CreatorStateBadge";
import { T } from "@/lib/i18n";
import { fmt, yen } from "@/lib/format";
import { supabaseConfigured, getSupabase } from "@/lib/supabase/client";
import { computeScorecard, attentionSort, REVIEW_KEYS, REVIEW_LABEL, GATE_TYPES, type ScResult, type ScRow, type ScPost, type ScReview, type ScGate, type ReviewKey, type ScInput } from "@/lib/scorecard";

type Data = ScResult & { me: string; dbReady: boolean };
const PERIODS = ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"];

// ── 사람이 읽는 숫자 ─────────────────────────────
const pct = (r: number) => `${Math.round(r * 100)}%`;
const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "±") + fmt(Math.abs(n));
const rateColor = (r: number | null) => r == null ? "var(--muted)" : r >= 1 ? "var(--success)" : r >= 0.8 ? "var(--warning)" : "var(--critical)";
const rateBg = (r: number | null) => r == null ? "transparent" : r >= 1 ? "var(--success-weak)" : r >= 0.8 ? "var(--warning-weak)" : "var(--critical-weak)";
const md = (d?: string | null) => d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : "—";
const avg1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
const ratioText = (r: number) => `${(Math.round(r * 10) / 10).toFixed(1)}${T("배")}`;
function asOfText(iso: string | null) {
  if (!iso) return T("수집 기록 없음");
  const d = new Date(Date.parse(iso) + 9 * 3600000).toISOString();
  return `${+d.slice(5, 7)}/${+d.slice(8, 10)} ${d.slice(11, 16)}`;
}
const KIND: Record<string, string> = { pr: "전략 PR", deal: "외부 PR", own: "자체" };

// 지표 설명 (?) — 계산 방법 한 문장
const HELP: Record<string, string> = {
  quota: "피드·릴스 게시 수 ÷ 월 약속 건수 합계. 체결일 이전 게시물 제외, 전략 PR은 배정월 기준, 예정·취소는 달성에 넣지 않음. 첫 달이 월 중간 시작이면 약속 건수를 일할.",
  ontime: "전략 PR 중 업로드 예정일이 있는 게시물에서, 실제 게시일(일본 시간)이 예정일 이전·당일인 비율.",
  top: "기간 안 전 CC 게시물의 조회수 상위 20% 경계값 이상인 게시물 비율. D+7 조회수 기준, 없으면 최신값.",
  followers: "기간 시작 근처와 끝 근처의 팔로워 수 차이. 시작 기록이 없으면 가장 이른 기록부터.",
  rerequest: "이 CC와 진행한 외부 PR(見送り 제외)의 브랜드 중 2번 이상 의뢰한 브랜드 비율.",
  recovery: "(외부 PR 회사 몫 + 전략 브랜드 월액 × 배정 비율) ÷ 고정급 합계. 1.0배 = 손익분기.",
  review: "E축 5항목(응답성·약속 준수·피드백 수용·팀 기여·리스크 관리) 1~5점 평균.",
};
function Help({ k, open, onToggle }: { k: string; open: string; onToggle: (k: string) => void }) {
  return <button type="button" className="sc-help" aria-label={T("계산 방법")} aria-expanded={open === k} title={T(HELP[k])} onClick={(e) => { e.stopPropagation(); onToggle(open === k ? "" : k); }}>?</button>;
}

function useMobile() {
  const [m, setM] = useState(false);
  useEffect(() => { const q = window.matchMedia("(max-width:860px)"); const f = () => setM(q.matches); f(); q.addEventListener("change", f); return () => q.removeEventListener("change", f); }, []);
  return m;
}
async function authed(path: string, init?: RequestInit) {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) throw new Error(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)"));
  return fetch(path, { ...init, headers: { ...(init?.headers ?? {}), "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` } });
}

// 연습용 예시 데이터 → 같은 계산 규칙 입력으로 변환 (예시 화면 전용: 계약일·이월 1건을 임시로 채움)
function mockInput(d: Bundle, to: string, period: string, reviews: ScReview[], gates: ScGate[]): ScInput {
  const demoContract: Record<string, string> = { merumi: "2026-04-27", hina: "2026-06-01", rui: "2026-06-01", momoco: "2026-07-01", momo: "2026-07-14", chihiro: "2026-08-01" };
  const cid = new Map(d.creators.map((c) => [c.name, c.id]));
  return {
    to, period, reviews, gates, asOf: new Date().toISOString(), quotaPeriods: [], reach: [],
    creators: d.creators.filter((c) => c.category !== "media").map((c) => ({ id: c.id, code: c.code, name: c.name, contractDate: c.contractDate ?? demoContract[c.name] ?? null, monthlyQuota: c.monthlyQuota, fixedCost: c.fixedCost || 100000, dormant: c.dormant, status: c.status, contractState: c.contractState, contractEndedOn: c.contractEndedOn ?? c.contractEnd })),
    contents: d.contents.map((c) => ({ id: c.id, creatorId: cid.get(c.creatorName) ?? c.creatorId, kind: c.kind, status: c.status, publishedAt: c.publishedAt, plannedDate: c.plannedDate && /^\d{4}-/.test(c.plannedDate) ? c.plannedDate : null,
      // 예시: merumi 8월 게시물 1건을 7월 배정분으로 → 「이월」 표시 확인용
      yearMonth: c.yearMonth ?? (c.id === "ct7" ? "2026-07" : null), brandName: c.brandName || c.brandId, product: c.product, permalink: c.permalink, thumbnailUrl: c.thumbnailUrl })),
    deals: d.deals.map((x) => ({ id: x.id, creatorId: cid.get(x.creatorName) ?? null, title: x.title, client: x.client, fee: x.fee, shareCompany: x.shareCompany, droppedAt: x.droppedAt, uploadDate: x.uploadDate ?? x.dueDate, contentId: x.contentId })),
    views: Object.fromEntries(d.contents.filter((c) => c.views).map((c) => [c.id, { views: c.views, d7: false }])),
    followers: d.creators.map((c) => ({ creatorId: c.id, date: new Date().toISOString().slice(0, 10), followers: c.followers })),
    brands: d.brands.map((b) => ({ name: b.name, monthlyAmount: b.monthlyAmount })),
    assignments: d.assignments.map((a) => ({ brandName: a.brandId, creatorId: cid.get(a.creatorId) ?? a.creatorId, yearMonth: a.yearMonth, quota: a.quota })),
  };
}

export function ScorecardView({ d }: { d: Bundle }) {
  const live = supabaseConfigured();
  const [to, setTo] = useState("2026-12");
  const period = to;
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [mockReviews, setMockReviews] = useState<ScReview[]>([]);
  const [mockGates, setMockGates] = useState<ScGate[]>([]);
  const [filter, setFilter] = useState<"" | "under" | "gate" | "noE">("");
  const [showDormant, setShowDormant] = useState(false);
  const [help, setHelp] = useState("");
  const [detail, setDetail] = useState<string | null>(null);
  const [posts, setPosts] = useState<{ title: string; list: ScPost[]; planned?: ScPost[]; note?: string } | null>(null);
  const [reviewAt, setReviewAt] = useState<string | null>(null);
  const [interview, setInterview] = useState<string | null>(null);
  const mobile = useMobile();

  const load = useCallback(async () => {
    setErr("");
    if (!live) {
      const res = computeScorecard(mockInput(d, to, period, mockReviews, mockGates));
      const feeOk = d.creators.some((c) => c.fixedCost !== undefined);
      setData({ ...res, rows: feeOk ? res.rows : res.rows.map(({ recovery: _r, ...x }) => { void _r; return x; }), me: "demo@81degree.com", dbReady: true }); return;
    }
    try {
      const res = await authed(`/api/scorecard?to=${to}&period=${period}`);
      const j = await res.json();
      if (!res.ok) { setErr(j.error || String(res.status)); return; }
      setData(j);
    } catch (e) { setErr((e as Error).message); }
  }, [live, d, to, period, mockReviews, mockGates]);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => (data?.rows ?? []).filter((r) => showDormant || !r.dormant), [data, showDormant]);
  const counted = rows.filter((r) => !r.missing.length);
  const under = counted.filter((r) => r.quota.rate != null && r.quota.rate < 1);
  const gateRows = rows.filter((r) => r.gates.length);
  const gateCount = gateRows.reduce((s, r) => s + r.gates.length, 0);
  const noE = rows.filter((r) => !r.reviews.length);
  const shown = rows.filter((r) => filter === "under" ? under.includes(r) : filter === "gate" ? r.gates.length > 0 : filter === "noE" ? !r.reviews.length : true).sort(attentionSort);
  const byId = (id: string | null) => rows.find((r) => r.id === id) ?? null;

  async function saveReview(rv: ScReview): Promise<string | null> {
    if (!live) { setMockReviews((l) => [...l.filter((x) => !(x.creatorId === rv.creatorId && x.period === rv.period && x.reviewer === rv.reviewer)), { ...rv, updatedAt: new Date().toISOString() }]); return null; }
    const res = await authed("/api/scorecard/review", { method: "POST", body: JSON.stringify({ creatorId: rv.creatorId, period: rv.period, scores: rv.scores, comments: rv.comments }) });
    const j = await res.json().catch(() => ({}));
    return res.ok ? null : (j.error || T("저장 실패"));
  }
  async function addGate(g: { creatorId: string; date: string; type: string; note: string }): Promise<string | null> {
    if (!live) { setMockGates((l) => [...l, { id: String(Date.now()), ...g, createdBy: "demo" }]); return null; }
    const res = await authed("/api/scorecard/gate", { method: "POST", body: JSON.stringify(g) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return j.error || T("저장 실패");
    await load(); return null;
  }

  if (err) return <div className="placeholder">{T("불러오기 실패: ")}{err}</div>;
  if (!data) return <div className="placeholder">{T("불러오는 중…")}</div>;

  const SumCard = ({ k, label, n, unit, tone }: { k: "under" | "gate" | "noE"; label: string; n: number; unit: string; tone: string }) => (
    <button type="button" className={`sc-sum ${filter === k ? "on" : ""}`} onClick={() => setFilter(filter === k ? "" : k)} aria-pressed={filter === k}>
      <span className="sc-sum-l">{T(label)}</span>
      <span className="sc-sum-n" style={{ color: n ? tone : "var(--success)" }}>{n}<small>{T(unit)}</small></span>
      <span className="sc-sum-h">{filter === k ? T("필터 해제") : n ? T("눌러서 이 CC만 보기") : T("해당 없음")}</span>
    </button>
  );
  const nameCell = (r: ScRow) => (
    <button type="button" className="sc-name" onClick={() => setDetail(r.id)}>
      {r.gates.length > 0 && <span className="sc-gate-dot" title={`${T("게이트 기록")} ${r.gates.length}${T("건")}`} />}
      <span className="sc-code">{r.code}</span><b>{r.name}</b>
      {r.tier && <span className={`sc-tier t-${r.tier.toLowerCase()}`}>{r.tier}</span>}
      {(r.contractEnded || r.dormant) && <CreatorStateBadge state={r.contractEnded ? "ended" : "dormant"} small />}
    </button>
  );
  const quotaCell = (r: ScRow) => r.missing.length
    ? <span className="sc-why">{T("계약 정보 없음")} → {T("크리에이터 관리에서")} {r.missing.map((m) => T(m === "contract_date" ? "계약일" : "월 약속 건수")).join("·")} {T("입력")}</span>
    : r.quota.promised === 0 ? <span className="sc-why">{T("기간 안 약속 건수 0")}</span>
    : <button type="button" className="sc-num" style={{ background: rateBg(r.quota.rate), color: rateColor(r.quota.rate) }}
        onClick={() => setPosts({ title: `${r.code ?? ""} ${r.name} · ${T("달성 게시물")}`, list: r.quota.posts, planned: r.quota.plannedPosts })}>
        {r.quota.achieved} / {r.quota.promised}{T("건")} ({pct(r.quota.rate ?? 0)})
      </button>;
  const ontimeCell = (r: ScRow) => r.missing.length ? <span className="sc-dash">—</span> : r.ontime.total === 0
    ? <span className="sc-why">{T("예정일 있는 전략 PR 없음")}</span>
    : <button type="button" className="sc-link" onClick={() => setPosts({ title: `${r.name} · ${T("예정일보다 늦은 게시물")}`, list: r.ontime.late, note: T("늦은 게시물이 없어요.") })}>{r.ontime.ok} / {r.ontime.total}{T("건")} ({pct(r.ontime.ok / r.ontime.total)})</button>;
  const topCell = (r: ScRow) => r.missing.length ? <span className="sc-dash">—</span> : r.top.n === 0
    ? <span className="sc-why">{T("조회수 수집 전")}</span>
    : <button type="button" className="sc-link" onClick={() => setPosts({ title: `${r.name} · ${T("상위 20% 게시물")}`, list: r.top.posts, note: T("상위 20%에 든 게시물이 없어요.") })}>
        {r.top.hit} / {r.top.n}{T("건")} ({pct(r.top.hit / r.top.n)}){r.top.latestOnly && <small className="sc-sub">{T("최신값 기준")}</small>}</button>;
  const folCell = (r: ScRow) => r.followers.end == null ? <span className="sc-why">{T("팔로워 기록 없음 → 연동 상태 확인")}</span>
    : r.followers.delta == null ? <span className="sc-why">{T("추이 데이터 부족")} <small className="sc-sub">{T("기준일")}: {md(r.followers.startDate)} · {fmt(r.followers.end)}{T("명")}</small></span>
    : <span style={{ color: r.followers.delta >= 0 ? "var(--success)" : "var(--critical)", fontWeight: 700 }}>{signed(r.followers.delta)}{T("명")}{r.followers.pct != null && ` (${r.followers.pct >= 0 ? "+" : "−"}${Math.abs(Math.round(r.followers.pct * 1000) / 10).toFixed(1)}%)`}
        {r.followers.baseShifted && <small className="sc-sub">{T("기준일")}: {md(r.followers.startDate)}</small>}</span>;
  const reCell = (r: ScRow) => r.missing.length ? <span className="sc-dash">—</span> : r.rerequest.brands === 0 ? <span className="sc-why">{T("외부 PR 없음")}</span>
    : <span title={r.rerequest.list.map((x) => `${x.brand} ${x.n}${T("회")}`).join(", ")}>{r.rerequest.repeat} / {r.rerequest.brands}{T("개사")} ({pct(r.rerequest.repeat / r.rerequest.brands)})</span>;
  const recCell = (r: ScRow) => r.missing.length || !r.recovery ? <span className="sc-dash">—</span> : r.recovery.ratio == null ? <span className="sc-why">{T("고정급 없음")}</span>
    : <span style={{ fontWeight: 700, color: r.recovery.ratio >= 1 ? "var(--success)" : "var(--ink)" }} title={`${T("창출 수익")} ${yen(r.recovery.revenue)} ÷ ${T("고정급")} ${yen(r.recovery.fixed)}`}>{ratioText(r.recovery.ratio)}</span>;
  const eCell = (r: ScRow) => r.reviewAvg == null
    ? <button type="button" className="btn sm" onClick={() => setReviewAt(r.id)}>{T("입력")}</button>
    : <button type="button" className="sc-link" onClick={() => setReviewAt(r.id)}>{avg1(r.reviewAvg)}<small className="sc-sub">{r.reviews.length}{T("명 평가")}</small></button>;
  const noteChips = (r: ScRow) => <span className="sc-notes">
    {r.quota.prorate && <span className="chip">{T("일할")}</span>}
    {r.quota.carry > 0 && <span className="chip" style={{ color: "var(--warning)" }}>{T("이월")} {r.quota.carry}</span>}
    {r.quota.planned > 0 && <span className="chip">{T("예정")} {r.quota.planned}</span>}
    {r.quota.needDate.length > 0 && <span className="chip" style={{ color: "var(--critical)" }}>{T("게시일 확인 필요")} {r.quota.needDate.length}</span>}
  </span>;

  return (<>
    <div className="sc-top">
      <div>
        <div className="sc-asof">{T("데이터 기준")}: <b>{asOfText(data.asOf)}</b>{!live && <span className="chip" style={{ marginLeft: 8 }}>{T("예시 데이터")}</span>}</div>
        <div className="sc-period">{T("기간")}: {T("각 CC 계약 체결일")} ~
          <select value={to} onChange={(e) => setTo(e.target.value)} aria-label={T("기간 마지막 달")}>{PERIODS.map((m) => <option key={m} value={m}>{m.slice(0, 4)}. {+m.slice(5)}{T("월")}</option>)}</select>
          <label className="sc-chk"><input type="checkbox" checked={showDormant} onChange={(e) => setShowDormant(e.target.checked)} /> {T("종료·휴면 포함")}</label>
        </div>
      </div>
      {!data.dbReady && <div className="sc-warn">{T("DB 준비 필요: supabase/cc_scorecard_v1.sql 실행 전이라 E축·게이트를 저장할 수 없어요.")}</div>}
    </div>

    <div className="sc-sums">
      <SumCard k="under" label="투고 미달 CC" n={under.length} unit="명" tone="var(--critical)" />
      <SumCard k="gate" label="게이트 기록" n={gateCount} unit="건" tone="var(--critical)" />
      <SumCard k="noE" label="E축 평가 미입력" n={noE.length} unit="명" tone="var(--warning)" />
    </div>
    {help && <div className="sc-helpline"><b>{T(HELP_TITLE[help])}</b> — {T(HELP[help])}<button type="button" className="btn sm" onClick={() => setHelp("")}>{T("닫기")}</button></div>}
    {filter && <div className="sc-filterline">{T("필터")}: <b>{T(filter === "under" ? "투고 미달 CC" : filter === "gate" ? "게이트 기록" : "E축 평가 미입력")}</b> · {shown.length}{T("명")} <button type="button" className="btn sm" onClick={() => setFilter("")}>{T("전체 보기")}</button></div>}

    {mobile ? (
      <div className="sc-cards">
        {shown.map((r) => <div key={r.id} className="sc-card">
          <div className="sc-card-h">{nameCell(r)}</div>
          <div className="sc-card-g">
            <div><span>{T("투고 달성률")}</span>{quotaCell(r)}</div>
            <div><span>{T("팔로워 증감")}</span>{folCell(r)}</div>
            <div><span>{T("게이트")}</span>{r.gates.length ? <b style={{ color: "var(--critical)" }}>{r.gates.length}{T("건")}</b> : <span className="sc-dash">{T("없음")}</span>}</div>
            <div><span>{T("E축 평균")}</span>{eCell(r)}</div>
          </div>
        </div>)}
        {!shown.length && <div className="placeholder">{T("조건에 맞는 CC가 없어요.")}</div>}
      </div>
    ) : (
      <div className="tablewrap"><table className="sc-table"><thead><tr>
        <th>CC</th>
        <th>{T("월 투고수 달성률")}<Help k="quota" open={help} onToggle={setHelp} /></th>
        <th>{T("납기 준수율")}<Help k="ontime" open={help} onToggle={setHelp} /></th>
        <th>{T("상위 20% 콘텐츠 비율")}<Help k="top" open={help} onToggle={setHelp} /></th>
        <th>{T("팔로워 증감")}<Help k="followers" open={help} onToggle={setHelp} /></th>
        <th>{T("PR 재의뢰율")}<Help k="rerequest" open={help} onToggle={setHelp} /></th>
        <th>{T("회수율")}<Help k="recovery" open={help} onToggle={setHelp} /></th>
        <th>{T("E축 평균")}<Help k="review" open={help} onToggle={setHelp} /></th>
        <th>{T("비고")}</th>
      </tr></thead><tbody>
        {shown.map((r) => <tr key={r.id} className={r.missing.length ? "sc-off" : undefined}>
          <td>{nameCell(r)}</td><td>{quotaCell(r)}</td><td>{ontimeCell(r)}</td><td>{topCell(r)}</td><td>{folCell(r)}</td>
          <td>{reCell(r)}</td><td>{recCell(r)}</td><td>{eCell(r)}</td><td>{noteChips(r)}</td>
        </tr>)}
      </tbody></table></div>
    )}
    {!mobile && !shown.length && <div className="placeholder">{T("조건에 맞는 CC가 없어요.")}</div>}
    <div className="sc-foot">{T("색")}: <span style={{ color: "var(--success)" }}>■</span> 100%↑ · <span style={{ color: "var(--warning)" }}>■</span> 80~99% · <span style={{ color: "var(--critical)" }}>■</span> {T("80% 미만")} · {T("상위 20% 경계값")}: {data.cutline != null ? `${fmt(data.cutline)}${T("회")} (${T("표본")} ${data.cutlineN}${T("건")})` : "—"} · {T("1.0배 = 손익분기")}</div>

    {detail && byId(detail) && <ScDetail r={byId(detail)!} to={to} onClose={() => setDetail(null)} onPosts={setPosts}
      onReview={() => setReviewAt(detail)} onInterview={() => setInterview(detail)} onGate={addGate} canWrite={data.dbReady} />}
    {posts && <PostsModal {...posts} onClose={() => setPosts(null)} />}
    {reviewAt && <ReviewModal rows={shown.length ? shown : rows} startId={reviewAt} period={period} me={data.me} onSave={saveReview} canWrite={data.dbReady}
      onClose={() => { setReviewAt(null); if (live) load(); }} />}
    {interview && byId(interview) && <InterviewSheet r={byId(interview)!} to={to} cutline={data.cutline} onClose={() => setInterview(null)} />}
  </>);
}
const HELP_TITLE: Record<string, string> = { quota: "월 투고수 달성률", ontime: "납기 준수율", top: "상위 20% 콘텐츠 비율", followers: "팔로워 증감", rerequest: "PR 재의뢰율", recovery: "회수율", review: "E축 평균" };

function noteText(n: ScRow["quota"]["months"][number]["notes"][number]) {
  return n.type === "prorate" ? T("일할") : n.type === "carry" ? `${T("이월")}: ${n.brand} / ${md(n.date)}` : `${T("예정")} ${n.n}${T("건")}`;
}

// CC 상세: 월별 내역 · 근거 게시물 · 게이트 기록 · E축 · 면담용 보기
function ScDetail({ r, to, onClose, onPosts, onReview, onInterview, onGate, canWrite }: { r: ScRow; to: string; onClose: () => void; onPosts: (p: { title: string; list: ScPost[]; planned?: ScPost[]; note?: string }) => void; onReview: () => void; onInterview: () => void; onGate: (g: { creatorId: string; date: string; type: string; note: string }) => Promise<string | null>; canWrite: boolean }) {
  const [gForm, setGForm] = useState<{ type: string; date: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  async function saveGate() {
    if (!gForm?.type) { setErr(T("종류를 선택해주세요")); return; }
    setBusy(true); setErr("");
    const e = await onGate({ creatorId: r.id, date: gForm.date, type: gForm.type, note: gForm.note });
    setBusy(false);
    if (e) setErr(e); else setGForm(null);
  }
  return (
    <Modal title={`${r.code ?? ""} ${r.name}`} onClose={onClose} width={760}
      footer={<><button className="btn" onClick={onInterview}>🖨 {T("면담용 보기")}</button><button className="btn acc" onClick={onReview}>{T("E축 입력")}</button></>}>
      <div className="sc-d-head">
        {r.tier && <span className={`sc-tier t-${r.tier.toLowerCase()}`}>{r.tier}</span>}
        <span>{T("계약 체결일")}: <b>{r.contractDate ?? "—"}</b></span>
        {r.monthsElapsed != null && <span>{T("경과")}: <b>{r.monthsElapsed}{T("개월")}</b></span>}
        <span>{T("기간")}: ~{to}</span>
      </div>
      {r.missing.length > 0 ? <div className="sc-why" style={{ margin: "10px 0" }}>{T("계약 정보 없음")} → {T("크리에이터 관리에서")} {r.missing.map((m) => T(m === "contract_date" ? "계약일" : "월 약속 건수")).join("·")} {T("입력")}. {T("입력 전에는 C·D축 집계에서 빠집니다.")}</div> : <>
        <div className="sec-h" style={{ margin: "14px 0 8px" }}><h2 style={{ fontSize: 14 }}>{T("월별 투고")}</h2>
          <button type="button" className="btn sm" onClick={() => onPosts({ title: `${r.name} · ${T("달성 게시물")}`, list: r.quota.posts, planned: r.quota.plannedPosts })}>{T("근거 게시물 전체")} ({r.quota.posts.length}) →</button></div>
        <div className="tablewrap"><table><thead><tr><th>{T("월")}</th><th>{T("약속")}</th><th>{T("달성")}</th><th>{T("달성률")}</th><th>{T("비고")}</th></tr></thead><tbody>
          {r.quota.months.map((m) => { const rt = m.quota ? m.achieved / m.quota : null; return <tr key={m.ym}>
            <td className="num">{m.ym}</td><td className="num">{m.quota}</td>
            <td><button type="button" className="sc-link" onClick={() => onPosts({ title: `${r.name} · ${m.ym} ${T("달성 게시물")}`, list: r.quota.posts.filter((p) => p.ym === m.ym), planned: r.quota.plannedPosts.filter((p) => p.ym === m.ym) })}>{m.achieved}{T("건")}</button></td>
            <td style={{ color: rateColor(rt), fontWeight: 700 }}>{rt == null ? "—" : pct(rt)}</td>
            <td style={{ whiteSpace: "normal", fontSize: 12.5 }}>{m.notes.map((n, i) => <span key={i} className="chip" style={{ marginRight: 4, ...(n.type === "carry" ? { color: "var(--warning)" } : {}) }}>{noteText(n)}</span>)}</td>
          </tr>; })}
          <tr style={{ fontWeight: 700 }}><td>{T("합계")}</td><td className="num">{r.quota.promised}</td><td className="num">{r.quota.achieved}</td><td style={{ color: rateColor(r.quota.rate) }}>{r.quota.rate == null ? "—" : pct(r.quota.rate)}</td><td /></tr>
        </tbody></table></div>
        {r.quota.needDate.length > 0 && <div className="sc-why" style={{ marginTop: 8 }}>{T("게시일 확인 필요")} ({r.quota.needDate.length}{T("건")}): {r.quota.needDate.map((x) => x.title || "—").join(", ")} → {T("제작 일정에서 게시일 입력 (입력 전에는 집계 제외)")}</div>}
        <div className="sc-d-grid">
          <div><span>{T("납기 준수율")}</span><b>{r.ontime.total ? `${r.ontime.ok} / ${r.ontime.total}${T("건")} (${pct(r.ontime.ok / r.ontime.total)})` : T("예정일 있는 전략 PR 없음")}</b></div>
          <div><span>{T("상위 20% 콘텐츠 비율")}</span><b>{r.top.n ? `${r.top.hit} / ${r.top.n}${T("건")} (${pct(r.top.hit / r.top.n)})` : T("조회수 수집 전")}</b></div>
          <div><span>{T("PR 재의뢰율")}</span><b>{r.rerequest.brands ? `${r.rerequest.repeat} / ${r.rerequest.brands}${T("개사")}` : T("외부 PR 없음")}</b></div>
          <div><span>{T("회수율")}</span><b>{!r.recovery ? "—" : r.recovery.ratio != null ? `${ratioText(r.recovery.ratio)} (${yen(r.recovery.revenue)} ÷ ${yen(r.recovery.fixed)})` : T("고정급 없음")}</b></div>
        </div>
      </>}
      <div className="sc-d-grid">
        <div><span>{T("팔로워")}</span><b>{r.followers.end != null ? `${fmt(r.followers.end)}${T("명")}` : "—"}{r.followers.delta != null ? ` (${signed(r.followers.delta)})` : ""}</b></div>
        <div><span>{T("비팔로워 도달 비중")}</span><b>{r.nonFollowerShare != null ? pct(r.nonFollowerShare) : T("연결 후 표시")}</b></div>
        <div><span>{T("E축 평균")}</span><b>{r.reviewAvg != null ? `${avg1(r.reviewAvg)} (${r.reviews.length}${T("명 평가")})` : T("미입력")}</b></div>
      </div>

      <div className="sec-h" style={{ margin: "16px 0 8px" }}><h2 style={{ fontSize: 14 }}>{T("게이트 기록")} ({r.gates.length})</h2>
        {!gForm && <button type="button" className="btn sm" disabled={!canWrite} onClick={() => setGForm({ type: "", date: new Date().toISOString().slice(0, 10), note: "" })}>+ {T("기록 추가")}</button>}</div>
      {gForm && <div className="card pad" style={{ marginBottom: 10 }}>
        <div className="sc-chips">{GATE_TYPES.map((g) => <button key={g} type="button" className={`sc-chip ${gForm.type === g ? "on" : ""}`} onClick={() => setGForm({ ...gForm, type: g })}>{T(g)}</button>)}</div>
        <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <input type="date" value={gForm.date} onChange={(e) => setGForm({ ...gForm, date: e.target.value })} className="sc-in" aria-label={T("날짜")} />
          <input value={gForm.note} onChange={(e) => setGForm({ ...gForm, note: e.target.value })} className="sc-in" style={{ flex: 1, minWidth: 200 }} placeholder={T("메모 (무슨 일이 있었는지)")} />
          <button type="button" className="btn" onClick={() => setGForm(null)}>{T("취소")}</button>
          <button type="button" className="btn acc" disabled={busy} onClick={saveGate}>{T("저장")}</button>
        </div>
        {err && <div style={{ color: "var(--critical)", fontSize: 12, marginTop: 6 }}>{err}</div>}
      </div>}
      {r.gates.length ? r.gates.map((g) => <div key={g.id} className="sc-gate-row"><span className="sc-gate-dot" /> <b>{T(g.type)}</b> · {g.date}{g.note ? ` · ${g.note}` : ""}</div>)
        : <div className="note">{T("게이트 기록이 없어요.")}</div>}
    </Modal>
  );
}

function PostsModal({ title, list, planned, note, onClose }: { title: string; list: ScPost[]; planned?: ScPost[]; note?: string; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose} width={640}>
      {!list.length ? <div className="note">{note ?? T("해당 게시물이 없어요.")}</div> :
        <div className="sc-posts">{list.map((p) => (
          <a key={p.id} className="sc-post" href={p.permalink || undefined} target="_blank" rel="noreferrer" onClick={(e) => { if (!p.permalink) e.preventDefault(); }}>
            {p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" loading="lazy" onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} /> : <span className="sc-thumb-empty">▶</span>}
            <span className="sc-post-b">
              <b>{p.product || T("(제목 없음)")}</b>
              <small>{md(p.date)} · {T(KIND[p.kind] ?? p.kind)}{p.brand ? ` · ${p.brand}` : ""}{p.views ? ` · ${fmt(p.views)}${T("회")}${p.d7 === false ? ` (${p.elapsed != null ? `${T("게시")} ${p.elapsed}${T("일 후")}` : T("최신값")})` : ""}` : ""}</small>
              {p.carry && <small style={{ color: "var(--warning)", fontWeight: 700 }}>{T("이월")}: {p.ym} {T("배정분")} → {md(p.date)} {T("게시")}</small>}
            </span>
            <span className="sc-post-go">{p.permalink ? "↗" : T("링크 없음")}</span>
          </a>))}</div>}
      {planned && planned.length > 0 && <>
        <div className="sec-h" style={{ margin: "14px 0 6px" }}><h2 style={{ fontSize: 13 }}>{T("예정 (달성에 미포함)")} {planned.length}{T("건")}</h2></div>
        {planned.map((p) => <div key={p.id} className="sc-gate-row">{p.ym} · {p.brand ?? ""} · {p.product || "—"}</div>)}
      </>}
    </Modal>
  );
}

const PLACEHOLDER: Record<ReviewKey, string> = {
  responsiveness: "예: 슬랙 답장이 대부분 반나절 안. 주말 연락도 다음 날 오전에 확인",
  promise: "예: 업로드 예정일 10건 중 1건 지연, 사전 연락 있음",
  feedback: "예: 수정 요청 2회 모두 당일 반영",
  teamwork: "예: 신규 CC에게 촬영 팁 공유",
  risk: "예: 경쟁사 PR 문의를 진행 전에 먼저 상담함",
};
// E축 입력 — CC 1명 2분 이내: 1~5 버튼 + 코멘트, 자동 임시저장, 「다음 CC →」
function ReviewModal({ rows, startId, period, me, onSave, onClose, canWrite }: { rows: ScRow[]; startId: string; period: string; me: string; onSave: (r: ScReview) => Promise<string | null>; onClose: () => void; canWrite: boolean }) {
  const [idx, setIdx] = useState(Math.max(0, rows.findIndex((r) => r.id === startId)));
  const r = rows[idx];
  const mineOf = (row: ScRow) => row.reviews.find((x) => x.reviewer === me);
  const blank = (row: ScRow): ScReview => mineOf(row) ?? { creatorId: row.id, period, reviewer: me, scores: {}, comments: {} };
  const [rv, setRv] = useState<ScReview>(() => blank(r));
  const [state, setState] = useState<"" | "saving" | "saved" | "error">("");
  const [err, setErr] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const flush = useCallback(async (v: ScReview) => {
    if (!dirty.current || !canWrite) return;
    dirty.current = false; setState("saving");
    const e = await onSave(v);
    if (e) { setState("error"); setErr(e); } else { setState("saved"); setErr(""); }
  }, [onSave, canWrite]);
  function change(next: ScReview) {
    setRv(next); dirty.current = true; setState("");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => flush(next), 800); // 자동 임시저장
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  async function go(n: number) {
    if (timer.current) clearTimeout(timer.current);
    await flush(rv);
    const ni = idx + n; if (ni < 0 || ni >= rows.length) { onClose(); return; }
    setIdx(ni); setRv(blank(rows[ni])); setState("");
  }
  const noComment = REVIEW_KEYS.filter((k) => !(rv.comments[k] ?? "").trim());
  const unscored = REVIEW_KEYS.filter((k) => rv.scores[k] == null);
  const others = r.reviews.filter((x) => x.reviewer !== me);
  return (
    <Modal title={`${T("E축 평가")} · ${r.code ?? ""} ${r.name} (${idx + 1}/${rows.length})`} onClose={async () => { await flush(rv); onClose(); }} width={640}
      footer={<>
        <span className="sc-save">{!canWrite ? T("DB 준비 전이라 저장되지 않아요") : state === "saving" ? T("저장 중…") : state === "saved" ? "✓ " + T("자동 저장됨") : state === "error" ? "⚠ " + err : T("입력하면 자동 저장")}</span>
        {idx > 0 && <button className="btn" onClick={() => go(-1)}>← {T("이전")}</button>}
        <button className="btn acc" onClick={() => go(1)}>{idx < rows.length - 1 ? `${T("다음 CC")} →` : T("완료")}</button>
      </>}>
      <div className="note" style={{ marginBottom: 10 }}>{T("평가 기간")}: {period} · {T("평가자")}: {me}{others.length ? ` · ${T("다른 평가자")} ${others.length}${T("명")}` : ""}</div>
      {REVIEW_KEYS.map((k) => (
        <div key={k} className="sc-rv">
          <div className="sc-rv-h"><b>{T(REVIEW_LABEL[k])}</b>
            <span className="sc-rv-btns" role="radiogroup" aria-label={T(REVIEW_LABEL[k])}>
              {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" role="radio" aria-checked={rv.scores[k] === n} className={rv.scores[k] === n ? "on" : ""}
                onClick={() => change({ ...rv, scores: { ...rv.scores, [k]: rv.scores[k] === n ? null : n } })}>{n}</button>)}
            </span></div>
          <textarea className="sc-in" rows={2} value={rv.comments[k] ?? ""} placeholder={T(PLACEHOLDER[k])}
            onChange={(e) => change({ ...rv, comments: { ...rv.comments, [k]: e.target.value } })} onBlur={() => { if (timer.current) clearTimeout(timer.current); flush(rv); }} />
        </div>
      ))}
      {(noComment.length > 0 || unscored.length > 0) && <div className="sc-why" style={{ marginTop: 6 }}>
        {unscored.length > 0 && <div>{T("점수가 없는 항목")}: {unscored.map((k) => T(REVIEW_LABEL[k])).join("·")}</div>}
        {noComment.length > 0 && <div>{T("코멘트가 없는 항목")}: {noComment.map((k) => T(REVIEW_LABEL[k])).join("·")}</div>}
      </div>}
    </Modal>
  );
}

// 면담용 1장 요약 (A4 인쇄) — 「CC에게 보여줄 버전」(기본 켜짐)이면 D축(회수율·고정급·재의뢰율) 숨김
function InterviewSheet({ r, to, cutline, onClose }: { r: ScRow; to: string; cutline: number | null; onClose: () => void }) {
  const [forCC, setForCC] = useState(true);
  return (
    <Modal title={T("면담용 보기")} onClose={onClose} width={820}
      footer={<><label className="sc-chk" style={{ marginRight: "auto" }}><input type="checkbox" checked={forCC} onChange={(e) => setForCC(e.target.checked)} /> {T("CC에게 보여줄 버전")} <small style={{ color: "var(--faint)" }}>({T("켜면 원가 숫자 숨김")})</small></label>
        <button className="btn" onClick={onClose}>{T("닫기")}</button><button className="btn acc" onClick={() => { try { window.print(); } catch { /* noop */ } }}>🖨 {T("인쇄 · PDF")}</button></>}>
      <div id="invoice" className="sc-sheet">
        <div className="sc-sheet-h"><div><div className="sc-sheet-t">{r.code} {r.name}</div><div className="sc-sheet-s">{T("평가 기간")}: {r.contractDate ?? "—"} ~ {to} · 81&apos;DEGREE</div></div>
          {r.tier && <span className={`sc-tier t-${r.tier.toLowerCase()}`}>{r.tier}</span>}</div>
        <div className="sc-sheet-sec">C · {T("시스템 준수")}</div>
        <div className="sc-sheet-row"><span>{T("월 투고수 달성률")}</span><b style={{ color: rateColor(r.quota.rate) }}>{r.missing.length ? T("계약 정보 없음") : `${r.quota.achieved} / ${r.quota.promised}${T("건")} (${pct(r.quota.rate ?? 0)})`}</b></div>
        {!r.missing.length && <div className="sc-sheet-months">{r.quota.months.map((m) => <span key={m.ym}><small>{+m.ym.slice(5)}{T("월")}</small><b style={{ color: rateColor(m.quota ? m.achieved / m.quota : null) }}>{m.achieved}/{m.quota}</b></span>)}</div>}
        <div className="sc-sheet-row"><span>{T("납기 준수율")}</span><b>{r.ontime.total ? `${r.ontime.ok} / ${r.ontime.total}${T("건")} (${pct(r.ontime.ok / r.ontime.total)})` : "—"}</b></div>
        <div className="sc-sheet-sec">A · {T("콘텐츠력")}</div>
        <div className="sc-sheet-row"><span>{T("상위 20% 콘텐츠 비율")}</span><b>{r.top.n ? `${r.top.hit} / ${r.top.n}${T("건")} (${pct(r.top.hit / r.top.n)})` : "—"}</b></div>
        {cutline != null && <div className="sc-sheet-note">{T("상위 20% 경계값")}: {fmt(cutline)}{T("회")}{r.top.latestOnly ? ` · ${T("최신값 기준")}` : ""}</div>}
        <div className="sc-sheet-sec">B · {T("SNS 성장")}</div>
        <div className="sc-sheet-row"><span>{T("팔로워 증감")}</span><b>{r.followers.delta != null ? `${signed(r.followers.delta)}${T("명")}` : r.followers.end != null ? `${fmt(r.followers.end)}${T("명")} (${T("추이 데이터 부족")})` : "—"}</b></div>
        <div className="sc-sheet-row"><span>{T("비팔로워 도달 비중")}</span><b>{r.nonFollowerShare != null ? pct(r.nonFollowerShare) : T("연결 후 표시")}</b></div>
        {!forCC && <>
          <div className="sc-sheet-sec">D · {T("수익 기여")} <small>({T("운영진 전용")})</small></div>
          <div className="sc-sheet-row"><span>{T("PR 재의뢰율")}</span><b>{r.rerequest.brands ? `${r.rerequest.repeat} / ${r.rerequest.brands}${T("개사")}` : "—"}</b></div>
          <div className="sc-sheet-row"><span>{T("회수율")}</span><b>{r.recovery?.ratio != null ? `${ratioText(r.recovery.ratio)} (${yen(r.recovery.revenue)} ÷ ${T("고정급")} ${yen(r.recovery.fixed)})` : "—"}</b></div>
        </>}
        <div className="sc-sheet-sec">E · {T("프로페셔널리즘")}</div>
        {REVIEW_KEYS.map((k) => { const c = r.reviews.map((x) => x.comments[k]).filter(Boolean); return <div key={k} className="sc-sheet-row sc-sheet-rv">
          <span>{T(REVIEW_LABEL[k])}</span><b>{r.itemAvg[k] != null ? avg1(r.itemAvg[k] as number) : "—"}</b>
          {c.length > 0 && <div className="sc-sheet-note">{c.join(" / ")}</div>}</div>; })}
        <div className="sc-sheet-sec">{T("게이트 기록")}</div>
        {r.gates.length ? r.gates.map((g) => <div key={g.id} className="sc-sheet-note">● {T(g.type)} · {g.date}{g.note ? ` · ${g.note}` : ""}</div>) : <div className="sc-sheet-note">{T("없음")}</div>}
        <div className="sc-sheet-memo">{T("면담 메모")}</div>
      </div>
    </Modal>
  );
}
