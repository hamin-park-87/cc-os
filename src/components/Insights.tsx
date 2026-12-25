"use client";
// 크리에이터 인사이트 (운영진 + 인사이트 열람자, 요청서 ⑦-3·⑧). 숫자는 서버(/api/insights)가 계산해서 보냄 — 여기서는 보여 주기만 함.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { Content, Creator } from "@/lib/types";
import { monthEnd } from "@/lib/ig/rules";
import { accuracyRow, buildCreator, compareRow, type AccuracyRow, periodRange, prevMonthOf, type CompareRow, type Period, type CreatorInsight, type MonthView, type PeriodKey, type PostStats, type PostView, type SummaryItem } from "@/lib/insights/calc";
import { fmt, localDT, withCode } from "@/lib/format";
import { isHiddenCreator } from "@/lib/creatorState";
import { useViewerContents } from "@/lib/insightViewer/client";
import { getSupabase, supabaseConfigured } from "@/lib/supabase/client";
import { getLang, T } from "@/lib/i18n";
import { GenderSplit, GeoList } from "./Audience";
import { Bars, TrendLine } from "./charts";
import { ContentArchive } from "./ContentArchive";
import { CreatorStateBadge } from "./CreatorStateBadge";
import { ExportButton } from "./InsightExport";
import { HiddenToggle, hiddenSuffix } from "./HiddenToggle";

const PERIOD: [PeriodKey, string][] = [["7d", "최근 7일"], ["30d", "최근 30일"], ["this_month", "이번 달"], ["last_month", "지난달"], ["all", "전체 기간(6월~)"]];
const md = (d?: string | null) => (d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : "—");
const span = (a: string, b: string) => `${md(a)}~${md(b)}`;
const sign = (n: number) => `${n > 0 ? "+" : ""}${fmt(n)}`;
const cls = (n: number | null) => (n == null || n === 0 ? "" : n > 0 ? "ins-up" : "ins-down");
const num = (n: number | null | undefined) => (n == null ? null : fmt(n));
const pc = (n: number | null | undefined) => (n == null ? null : `${n}%`);
const sec = (n: number | null | undefined) => (n == null ? null : `${n}${T("초")}`);
const SKIP_HELP = "첫 3초 안에 넘긴 비율. 낮을수록 좋음";
/** 월간 값이 그 달 전체가 아닐 때 며칠치인지 (인스타의 월간 값은 30일까지만 나와서 31일인 달은 1~30일) */
const partOf = (month: string, days: number | null) => (days != null && days < +monthEnd(month).slice(8, 10) ? `1~${days}${T("일 기준")}` : null);
const jstDay = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);

const Est = () => <span className="ins-est" title={T("실제 기록이 아니라 팔로우·언팔로우 수로 거꾸로 계산한 값")}>{T("추정")}</span>;
const HIDE: Record<string, string> = { few: "실제 기록과 비교할 날이 부족해 추정을 보여 주지 않아요.", error: "추정이 실제 기록과 2% 넘게 달라 보여 주지 않아요.", swapped: "팔로우·언팔로우 값이 뒤바뀐 것으로 보여 추정을 보여 주지 않아요." };

type Reply = { accuracy?: AccuracyRow[]; data?: CreatorInsight; rows?: CompareRow[]; period?: Period };
/** 서버에서 계산 결과를 받음. Supabase 키가 없으면(연습 모드) 예시 데이터로 같은 계산을 함 */
function useInsight(q: { view: "creator" | "compare" | "accuracy"; period: PeriodKey; id?: string }, creators: Creator[]) {
  const [st, setSt] = useState<{ key: string; r?: Reply; err?: string }>({ key: "" });
  const key = `${q.view}|${q.period}|${q.id ?? ""}`;
  const load = useCallback(async (): Promise<Reply> => {
    if (!supabaseConfigured()) {
      const { sampleRaw } = await import("@/lib/insights/sample");
      const today = jstDay(), raws = sampleRaw(creators, today);
      if (q.view === "accuracy") return { accuracy: raws.map(accuracyRow) };
      if (q.view === "compare") return { period: periodRange(q.period, today), rows: raws.map((r) => compareRow(r, q.period, today)) };
      const raw = raws.find((r) => r.id === q.id);
      return raw ? { data: buildCreator(raw, q.period, today, true) } : {};
    }
    const { data: { session } } = await getSupabase().auth.getSession();
    if (!session) throw new Error(T("관리자 로그인이 필요합니다 (비밀번호로 로그인 후)"));
    const p = new URLSearchParams({ view: q.view, period: q.period, ...(q.id ? { creatorId: q.id } : {}) });
    const res = await fetch(`/api/insights?${p}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || String(res.status));
    return j;
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let off = false;
    load().then((r) => { if (!off) setSt({ key, r }); }, (e) => { if (!off) setSt({ key, err: (e as Error).message }); });
    return () => { off = true; };
  }, [key, load]);
  return st.key === key ? st : { key, r: undefined, err: undefined }; // 다른 CC·기간의 이전 값은 보여 주지 않음
}

// 값이 없을 때: 연결이 끊긴 CC면 「연결 필요」, 아니면 「—」
const Val = ({ v, on = true }: { v: string | null; on?: boolean }) => (v != null ? <>{v}</> : <span className="ins-none">{on ? "—" : T("연결 필요")}</span>);
// 열람자는 「연동 상태」 화면에 갈 수 없으므로 그 안내를 뺌
const ViewerMode = createContext(false);
const NeedConnect = () => <div className="note">{T("연결 필요")} — {T(useContext(ViewerMode) ? "인스타 연결이 끊겨 공개 데이터(팔로워·게시물·좋아요·댓글)만 보여요." : "인스타 연결이 끊겨 공개 데이터(팔로워·게시물·좋아요·댓글)만 보여요. 「연동 상태」에서 다시 연결해 주세요.")}</div>;

/** viewer: 인사이트 열람자. 게시물을 전용 API에서 CC별로 받음 */
export function Insights({ creators, contents = [], onNav, viewer = false }: { creators: Creator[]; contents?: Content[]; onNav?: (pane: string) => void; viewer?: boolean }) {
  const [tab, setTab] = useState<"cc" | "all">("cc");
  const [period, setPeriod] = useState<PeriodKey>("7d");
  const [showHidden, setShowHidden] = useState(false); // 종료·휴면 CC 기본 숨김
  const all = useMemo(() => {
    const n = (c: Creator) => +(c.code?.match(/\d+/)?.[0] ?? Infinity);
    return creators.filter((c) => c.status === "active").sort((a, b) => n(a) - n(b) || a.name.localeCompare(b.name));
  }, [creators]);
  const [id, setId] = useState(() => (all.find((c) => !isHiddenCreator(c)) ?? all[0])?.id ?? "");
  const list = showHidden ? all : all.filter((c) => !isHiddenCreator(c) || (tab === "cc" && c.id === id)); // 선택 중인 CC는 남김
  const c = all.find((x) => x.id === id);
  const own = useViewerContents(c, viewer);
  return (<ViewerMode.Provider value={viewer}>
    <div className="subtabs" style={{ marginTop: 0 }}>
      <button className={tab === "cc" ? "active" : ""} onClick={() => setTab("cc")}>{T("CC별")}</button>
      <button className={tab === "all" ? "active" : ""} onClick={() => setTab("all")}>{T("전체 비교")}</button>
    </div>
    <div className="filterbar">
      {tab === "cc" && <select value={id} onChange={(e) => setId(e.target.value)} aria-label="CC">{list.map((x) => <option key={x.id} value={x.id}>{withCode(x.name)} · {x.handle}{hiddenSuffix(x)}</option>)}</select>}
      <span className="ins-seg">{PERIOD.map(([k, l]) => <button key={k} type="button" className={period === k ? "on" : ""} aria-pressed={period === k} onClick={() => setPeriod(k)}>{T(l)}</button>)}</span>
      <HiddenToggle n={all.filter((x) => isHiddenCreator(x)).length} on={showHidden} onChange={setShowHidden} />
      {tab === "cc" && c && isHiddenCreator(c) && <CreatorStateBadge c={c} small />}
      {!viewer && <ExportButton creators={all} current={id} />}
    </div>
    {tab === "all" ? <Compare creators={all} ids={new Set(list.map((x) => x.id))} period={period} onPick={(x) => { setId(x); setTab("cc"); window.scrollTo({ top: 0 }); }} />
      : !c ? <div className="note">{T("크리에이터가 없어요.")}</div>
      : <>
        <Detail creators={all} c={c} period={period} />
        <div className="sec-h" style={{ marginTop: 22 }}><h2>{withCode(c.name)} {T("콘텐츠 아카이브")}</h2><span className="hint">{T("이 크리에이터의 SNS 콘텐츠")} · {T("전체 기간")}</span></div>
        {viewer && !own.list ? <div className="note">{own.err ? `${T("불러오지 못했어요")}: ${T(own.err)}` : T("불러오는 중…")}</div>
          : <ContentArchive contents={viewer ? own.list! : contents.filter((x) => x.creatorName === c.name)} showCreator={false} compact limit={8} onMore={onNav ? () => onNav("a-archive") : undefined} />}
      </>}
  </ViewerMode.Provider>);
}

// ── CC별 ──
function Detail({ creators, c, period }: { creators: Creator[]; c: Creator; period: PeriodKey }) {
  const { r, err } = useInsight({ view: "creator", period, id: c.id }, creators);
  const d = r?.data?.stored ? { ...r.data, connected: true } : r?.data; // 연결이 끊겨도 받아 둔 기록은 그대로 보여 줌
  if (err) return <div className="note">{T("불러오지 못했어요")}: {err}</div>;
  if (!d) return <div className="note">{T("불러오는 중…")}</div>;
  const { now, prev, period: p, connected: on } = d;
  const whole = p.key === "all", before = (v: React.ReactNode) => (whole ? null : <div className="ins-sub">{T("이전 기간")} {v}</div>);
  const cur = span(p.start, p.end), old = span(p.prevStart, p.prevEnd);
  const tiles: [string, string | null, string | null, string?][] = [
    ["투고 수", `${now.posts}${T("건")}`, `${prev.posts}${T("건")}`], ["도달 중앙값", num(now.reachMedian), num(prev.reachMedian)],
    ["저장률", pc(now.saveRate), pc(prev.saveRate), "저장 ÷ 도달"], ["평균 시청 시간", sec(now.watch), sec(prev.watch), "조회수로 가중 평균"],
  ];
  return (<>
    <div className="ins-basis">{T("기간")} <b className="num">{cur}</b> · {!whole && <>{T("비교")} <span className="num">{old}</span> · </>} {T("데이터 기준일")} <span className="num">{md(d.basis)}</span></div>
    {!on && <div style={{ marginBottom: 12 }}><NeedConnect /></div>}
    {d.stored && <div className="note" style={{ marginBottom: 12 }}>{T("인스타 연결이 끊겨 있어요. 연결돼 있던 동안 받아 둔 기록을 보여 줍니다.")}</div>}
    <div className="grid-kpi ins-kpi">
      <div className="kpi"><div className="lab">{T("팔로워")} <span className="num">({md(now.followersAt)})</span></div><div className="val"><Val v={num(now.followers)} /></div>
        <div className="ins-sub">{now.change == null ? T("기록 부족") : <b className={cls(now.change)}>{sign(now.change)}{T("명")} ({now.changePct! > 0 ? "+" : ""}{now.changePct}%)</b>}{whole && now.change != null && <span className="num"> · {md(now.followersFrom)}~</span>}</div>
        {d.est?.change != null && <div className="ins-sub"><Est /> {sign(d.est.change)}{T("명")} ({d.est.changePct! > 0 ? "+" : ""}{d.est.changePct}%)<span className="num"> · {md(d.est.from)}~</span></div>}
        {before(prev.change == null ? T("기록 부족") : `${sign(prev.change)}${T("명")}`)}</div>
      {tiles.map(([l, v, pv, help]) => <div key={l} className="kpi" title={help && T(help)}><div className="lab">{T(l)}</div><div className="val"><Val v={v} on={on} /></div>{before(pv ?? "—")}</div>)}
    </div>
    <div className="ins-foot">{whole ? T("도달 등 게시물 지표는 투고일이 아니라 마지막으로 잰 날까지 쌓인 값이에요.") : T("이전 기간 게시물은 더 오래 쌓인 값이라, 최근 기간이 낮게 보일 수 있어요.")}</div>
    <div className="two">
      <FollowerCard d={d} />
      <div className="card pad"><SummaryCards items={d.summary} hint={cur} whole={whole} /></div>
    </div>
    <MonthCard d={d} />
    <Ranking d={d} hint={cur} />
    <PrCompare d={d} hint={cur} />
    <AudienceCard d={d} />
    <StoryCard d={d} />
  </>);
}

function FollowerCard({ d }: { d: CreatorInsight }) {
  const pts = d.days.flatMap((x) => (x.followers == null ? [] : [{ date: x.date, value: x.followers }]));
  const est = d.days.flatMap((x) => (x.est == null ? [] : [{ date: x.date, value: x.est }])), whole = d.period.key === "all", long = d.days.length > 60;
  const [hi, setHi] = useState<number | null>(null);
  const max = Math.max(1, ...d.days.map((x) => Math.abs(x.change ?? 0)));
  const up = Math.max(0, ...d.days.map((x) => x.change ?? 0)), down = Math.max(0, ...d.days.map((x) => -(x.change ?? 0)));
  const H = 92, unit = H / Math.max(1, up + down), zero = up * unit;
  const cur = hi == null ? null : d.days[hi];
  const anyFollow = d.days.some((x) => x.follows != null || x.unfollows != null);
  return (<div className="card pad">
    <div className="sec-h" style={{ margin: "0 0 10px" }}><h2>{T("팔로워")}</h2><span className="hint">{span(d.period.start, d.period.end)}</span></div>
    {pts.length ? <TrendLine points={pts} est={est} estLabel={T("추정")} gap={est.length ? 1 : undefined} mark={d.contractStart && whole ? { date: d.contractStart, label: T("계약 시작") } : undefined} from={d.period.start} to={d.period.end} h={130} /> : <div className="note">{T("기록 부족")}</div>}
    {est.length > 0 && <div className="ins-foot" style={{ marginBottom: 0 }}>{T("실선은 실제 기록, 점선은 추정이에요.")} <Est /> {T("실제 기록이 아니라 팔로우·언팔로우 수로 거꾸로 계산한 값")}</div>}
    {whole && d.estHide && <div className="note" style={{ marginTop: 10 }}>{T(HIDE[d.estHide])}</div>}
    <div className="ins-h3">{T("날짜별 증감")}</div>
    <div className={`ins-bars ${long ? "long" : ""}`} onPointerLeave={() => setHi(null)}>
      {cur && <span className="chart-tip ins-tip" style={{ left: `${Math.min(80, Math.max(20, ((hi! + 0.5) / d.days.length) * 100))}%` }}>
        {md(cur.date)} <b className="num">{cur.change == null ? T(cur.check ? "확인 필요" : "기록 없음") : `${sign(cur.change)}${T("명")}`}</b>
        {cur.follows != null && <> · {T("팔로우")} <b className="num">{fmt(cur.follows)}</b></>}{cur.unfollows != null && <> · {T("언팔로우")} <b className="num">{fmt(cur.unfollows)}</b></>}
        {cur.posts.map((p, i) => <span key={i} className="ins-tip-post">{p.pr ? "PR" : T("일반")}{p.noCard && ` · ${T("카드 없음")}`} · {p.title.slice(0, 24)}</span>)}</span>}
      {d.days.map((x, i) => (<div key={x.date} className={`ins-col ${hi === i ? "on" : ""}`} onPointerEnter={() => setHi(i)} onPointerDown={() => setHi(i)}>
        <div style={{ height: H, position: "relative" }}>
          <i className="ins-zero" style={{ top: zero }} />
          {x.change ? <i className={`ins-bar ${x.change > 0 ? "up" : "down"}`} style={{ height: Math.max(2, Math.abs(x.change) * unit), top: x.change > 0 ? zero - Math.max(2, x.change * unit) : zero }} /> : null}
        </div>
        <div className="ins-marks">{x.posts.slice(0, 3).map((p, j) => <i key={j} className={p.pr ? "pr" : ""} />)}</div>
        <div className="ins-day num">{long ? (x.date.endsWith("-01") ? md(x.date) : "") : d.days.length <= 10 || i % 7 === 0 ? md(x.date) : ""}</div>
      </div>))}
    </div>
    <div className="ins-legend"><span><i className="pr" /> {T("PR 게시일")}</span><span><i /> {T("일반 게시일")}</span><span>{T("최대")} ±{fmt(max)}{T("명")}</span></div>
    {d.connected && !anyFollow && <div className="note">{T("팔로우·언팔로우는 아직 받은 날이 없어요.")}</div>}
    <details className="ins-more"><summary>{T("날짜별 표로 보기")}</summary><div className="ins-scroll"><table><thead><tr><th>{T("날짜")}</th><th>{T("팔로워")}</th><th>{T("증감")}</th><th>{T("팔로우")}</th><th>{T("언팔로우")}</th><th>{T("투고 수")}</th></tr></thead>
      <tbody>{[...d.days].reverse().map((x) => <tr key={x.date}><td className="num">{md(x.date)}</td><td className="num">{x.est != null ? <>{fmt(x.est)} <Est /></> : <Val v={num(x.followers)} />}</td><td className={`num ${cls(x.change)}`}><Val v={x.change == null ? null : sign(x.change)} /></td>{x.check ? <td colSpan={2} className="ins-none" title={T("모든 값이 0인 날이 7일 이상 이어져 계산에서 뺐어요.")}>{T("확인 필요")}</td> : <><td className="num"><Val v={num(x.follows)} /></td><td className="num"><Val v={num(x.unfollows)} /></td></>}<td className="num">{x.posts.length || ""}</td></tr>)}</tbody></table></div></details>
  </div>);
}

// 자동 요약: 서버가 고른 항목을 문장으로
function sentence(s: SummaryItem, whole = false): [string, string] {
  const before = (v: string) => (whole ? "" : ` · ${T("이전 기간")} ${v}`); // 전체 기간은 비교할 이전 기간이 없음
  const ja = getLang() === "ja";
  switch (s.k) {
    case "nodata": return [T("데이터 없음"), T("이 기간에 요약할 수 있는 기록이 아직 부족해요.")];
    case "followers": return [T(s.change > 0 ? "팔로워 증가" : s.change < 0 ? "팔로워 감소" : "팔로워 변화 없음"), `${sign(s.change)}${T("명")} (${s.pct > 0 ? "+" : ""}${s.pct}%)${before(s.prev == null ? T("기록 부족") : sign(s.prev) + T("명"))}`];
    case "reach": return [T("도달 중앙값"), `${fmt(s.median)} (${s.posts}${T("건")})${before(s.prev == null ? "—" : fmt(s.prev))}`];
    case "best": return [T("저장률이 가장 높은 게시물"), ja ? `「${s.title}」 ${s.saveRate}%（期間全体 ${s.avg}%）` : `「${s.title}」 ${s.saveRate}% (기간 전체 ${s.avg}%)`];
    case "prown": return [T("PR과 일반 투고의 도달 중앙값"), `PR ${fmt(s.pr)} · ${T("일반")} ${fmt(s.own)}`];
  }
}
function SummaryCards({ items, hint, whole }: { items: SummaryItem[]; hint: string; whole?: boolean }) {
  return (<><div className="sec-h" style={{ margin: "0 0 12px" }}><h2>{T("자동 요약")}</h2><span className="hint">{hint}</span></div>
    {items.map((s) => { const [t, b] = sentence(s, whole); return <div key={s.k} className="ai-card"><span className="ic">★</span><div style={{ minWidth: 0 }}><div className="t">{t}</div><div className="s" style={{ overflowWrap: "anywhere" }}>{b}</div></div></div>; })}</>);
}
/** 크리에이터 상세 창의 「자동 요약」 (최근 30일) */
export function AutoSummary({ creator }: { creator: Creator }) {
  const { r, err } = useInsight({ view: "creator", period: "30d", id: creator.id }, [creator]);
  return <div className="card pad">{err ? <div className="note">{T("불러오지 못했어요")}: {err}</div> : !r ? <div className="note">{T("불러오는 중…")}</div>
    : <SummaryCards items={r.data?.summary ?? [{ k: "nodata" }]} hint={`${T("최근 30일")}${r.data ? ` · ${span(r.data.period.start, r.data.period.end)}` : ""}`} />}</div>;
}

function MonthCard({ d }: { d: CreatorInsight }) {
  const m = d.month, b = d.monthPrev;
  const items: [string, keyof MonthView, (n: number) => string][] = [["도달", "reach", fmt], ["비팔로워 비중", "nonFollowerPct", (n) => `${n}%`], ["조회수", "views", fmt], ["반응한 계정 수", "engaged", fmt], ["프로필 링크 클릭", "linkTaps", fmt]];
  const part = (x: MonthView | null, k: keyof MonthView) => (x?.[k] == null ? null : partOf(x.month, k === "views" ? x.viewsDays : x.reachDays));
  return (<div className="card pad ins-sec"><div className="sec-h" style={{ margin: "0 0 12px" }}><h2>{T("계정 성과 (월간)")}</h2><span className="hint num">{d.monthKey}</span></div>
    {!d.connected ? <NeedConnect /> : !m ? <div className="note">{T("지난달 계정 성과가 아직 없어요. 매월 1일에 받습니다.")}</div>
      : <div className="ins-month">{items.map(([l, k, f]) => { const v = m[k] as number | null, o = (b?.[k] ?? null) as number | null, days = part(m, k), was = part(b, k); return <div key={k}><div className="lab">{T(l)}</div><div className="v num"><Val v={v == null ? null : f(v)} />{days && <small>{days}</small>}</div><div className="ins-sub">{T("전월")} {o == null ? "—" : f(o)}{was && ` (${was})`}</div></div>; })}</div>}
  </div>);
}

const RANK: [string, "reach" | "saveRate" | "shareRate" | "watch" | "skipRate"][] = [["도달", "reach"], ["저장률", "saveRate"], ["공유율", "shareRate"], ["시청 시간", "watch"], ["스킵률", "skipRate"]];
function Ranking({ d, hint }: { d: CreatorInsight; hint: string }) {
  const [by, setBy] = useState<(typeof RANK)[number][1]>("reach");
  const [more, setMore] = useState(false);
  const sorted = !d.connected ? [...d.posts].sort((a, b) => (b.likes ?? -1) - (a.likes ?? -1)) : [...d.posts].sort((a, b) => (a[by] == null ? 1 : 0) - (b[by] == null ? 1 : 0) || (by === "skipRate" ? 1 : -1) * ((a[by] ?? 0) - (b[by] ?? 0)));
  const rows = more ? sorted : sorted.slice(0, 10), on = d.connected;
  const name = (p: PostView) => <>{p.pr && <span className="chip p-acc" style={{ marginRight: 6 }}>PR{p.noCard ? ` · ${T("카드 없음")}` : p.brand ? ` · ${p.brand}` : ""}</span>}{p.permalink ? <a href={p.permalink} target="_blank" rel="noreferrer">{p.title}</a> : p.title}</>;
  const when = (p: PostView) => <span className="num">{md(p.day)}{p.elapsed != null && <span className="ins-none"> · {p.elapsed}{T("일 경과")}</span>}</span>;
  // 연결이 끊긴 CC는 공개 데이터(좋아요·댓글)로만
  const cells = (p: PostView): [string, string | null][] => !on ? [["좋아요", num(p.likes)], ["댓글", num(p.comments)]] : [["도달", num(p.reach)], ["저장률", pc(p.saveRate)], ["공유율", pc(p.shareRate)], ["참여율(도달)", pc(p.engRate)], ["시청 시간", sec(p.watch)], ["스킵률", pc(p.skipRate)]];
  return (<div className="card pad ins-sec"><div className="sec-h" style={{ margin: "0 0 12px" }}><h2>{T("게시물 순위")}</h2><span className="hint">{hint} · {d.posts.length}{T("건")}</span></div>
    {!d.posts.length ? <div className="note">{T("이 기간에 올린 게시물이 없어요.")}</div> : <>
      {on && <div className="ins-seg" style={{ marginBottom: 10 }}>{RANK.map(([l, k]) => <button key={k} type="button" className={by === k ? "on" : ""} aria-pressed={by === k} title={k === "skipRate" ? T(SKIP_HELP) : undefined} onClick={() => setBy(k)}>{T(l)}{T("순")}</button>)}</div>}
      {on && by === "skipRate" && <div className="ins-foot" style={{ marginTop: 0 }}>{T("스킵률")}: {T(SKIP_HELP)}</div>}
      <div className="ins-scroll ins-pc"><table className="ins-table"><thead><tr><th>#</th><th>{T("게시물")}</th><th>{T("게시일")}</th>{cells(rows[0]).map(([l]) => <th key={l} className="r" title={l === "스킵률" ? T(SKIP_HELP) : undefined}>{T(l)}</th>)}</tr></thead>
        <tbody>{rows.map((p, i) => <tr key={p.id}><td className="num">{i + 1}</td><td className="ins-title">{name(p)}</td><td>{when(p)}</td>{cells(p).map(([l, v]) => <td key={l} className="num r"><Val v={v} /></td>)}</tr>)}</tbody></table></div>
      <div className="ins-cards">{rows.map((p, i) => <div key={p.id} className="ins-card"><div className="h"><b className="num">{i + 1}</b><span className="ins-title">{name(p)}</span></div><div className="ins-sub">{when(p)}</div><dl>{cells(p).map(([l, v]) => <div key={l}><dt>{T(l)}</dt><dd className="num"><Val v={v} /></dd></div>)}</dl></div>)}</div>
      {sorted.length > 10 && <button className="btn sm" style={{ marginTop: 10 }} onClick={() => setMore(!more)}>{more ? T("접기") : `${T("전체 보기")} (${sorted.length})`}</button>}
    </>}
  </div>);
}

function PrCompare({ d, hint }: { d: CreatorInsight; hint: string }) {
  const [open, setOpen] = useState(false), named = d.brands.filter((b) => !b.noCard && b.brand !== "—").length; // 이름을 아는 브랜드 수
  const row = (k: string, label: React.ReactNode, s: PostStats, sub = false) => <tr key={k} className={sub ? "ins-subrow" : ""}><td>{label}</td><td className="num r">{s.posts}{T("건")}</td><td className="num r"><Val v={num(s.reachMedian)} on={d.connected} /></td><td className="num r"><Val v={pc(s.saveRate)} on={d.connected} /></td><td className="num r"><Val v={sec(s.watch)} on={d.connected} /></td></tr>;
  return (<div className="card pad ins-sec"><div className="sec-h" style={{ margin: "0 0 12px" }}><h2>{T("PR·일반 비교")}</h2><span className="hint">{hint}</span></div>
    <div className="ins-scroll"><table className="ins-table ins-narrow"><thead><tr><th>{T("구분")}</th><th className="r">{T("투고 수")}</th><th className="r">{T("도달 중앙값")}</th><th className="r">{T("저장률")}</th><th className="r">{T("평균 시청 시간")}</th></tr></thead><tbody>
      {row("pr", d.brands.length ? <button type="button" className="ins-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} PR{named > 0 && <> ({T("브랜드")} {named})</>}</button> : "PR", d.pr)}
      {open && d.brands.map((b) => row(`b-${b.noCard ? "x" : ""}-${b.brand}`, b.noCard ? T("카드 없음") : b.brand, b, true))}
      {row("own", T("일반"), d.own)}
    </tbody></table></div></div>);
}

function AudienceCard({ d }: { d: CreatorInsight }) {
  const a = d.audience, e = d.engaged;
  return (<div className="ins-sec ins-half">
    <div className="card pad"><div className="sec-h" style={{ margin: "0 0 14px" }}><h2>{T("팔로워 구성")}</h2><span className="hint num">{a?.date ?? ""}</span></div>
      {!d.connected ? <NeedConnect /> : !a ? <div className="note">{T("팔로워 구성 데이터가 아직 없어요.")}</div> : <><GenderSplit aud={a} /><div className="ins-h3">{T("연령대")}</div><Bars items={a.ages} /><GeoList title={T("국가")} items={a.countries} /><GeoList title={T("도시")} items={a.cities} /></>}</div>
    <div className="card pad"><div className="sec-h" style={{ margin: "0 0 14px" }}><h2>{T("반응한 사람 구성")}</h2><span className="hint num">{e ? `${e.date} · ${T(e.timeframe === "this_week" ? "최근 7일" : "최근 30일")}` : ""}</span></div>
      {!d.connected ? <NeedConnect /> : !e ? <div className="note">{T("반응한 사람 구성이 아직 없어요. 반응이 적으면(100건 미만) 인스타가 값을 주지 않습니다.")}</div> : <><GenderSplit aud={e} basis="성별이 확인된 사람 기준" /><div className="ins-h3">{T("연령대")}</div><Bars items={e.ages} /></>}</div>
  </div>);
}

// 최근 스토리 (숫자만). 받은 스토리가 없으면 칸을 만들지 않음
function StoryCard({ d }: { d: CreatorInsight }) {
  if (!d.stories.length) return null;
  const cols: [string, (s: CreatorInsight["stories"][number]) => number | null][] = [["조회수", (s) => s.views], ["도달", (s) => s.reach], ["공유", (s) => s.shares], ["프로필 방문", (s) => s.profile_visits], ["팔로우", (s) => s.follows], ["다음으로", (s) => s.tap_forward], ["되돌려 봄", (s) => s.tap_back], ["나감", (s) => s.tap_exit], ["다음 계정으로", (s) => s.swipe_forward]];
  const when = (s: CreatorInsight["stories"][number]) => localDT(s.postedAt) ?? "—";
  return (<div className="card pad ins-sec"><div className="sec-h" style={{ margin: "0 0 12px" }}><h2>{T("최근 스토리")}</h2><span className="hint">{T("6시간마다 받은 마지막 값")} · {d.stories.length}{T("건")}</span></div>
    <div className="ins-scroll ins-pc"><table className="ins-table"><thead><tr><th>{T("게시일")}</th>{cols.map(([l]) => <th key={l} className="r">{T(l)}</th>)}</tr></thead>
      <tbody>{d.stories.map((s) => <tr key={s.id}><td className="num">{when(s)}</td>{s.insufficient ? <td colSpan={cols.length} className="ins-none">{T("데이터 부족 (시청자 5명 미만)")}</td> : cols.map(([l, f]) => <td key={l} className="num r"><Val v={num(f(s))} /></td>)}</tr>)}</tbody></table></div>
    <div className="ins-cards">{d.stories.map((s) => <div key={s.id} className="ins-card"><div className="h num">{when(s)}</div>{s.insufficient ? <div className="ins-sub">{T("데이터 부족 (시청자 5명 미만)")}</div> : <dl>{cols.map(([l, f]) => <div key={l}><dt>{T(l)}</dt><dd className="num"><Val v={num(f(s))} /></dd></div>)}</dl>}</div>)}</div>
  </div>);
}

// ── 전체 비교 ──
type SortKey = "name" | "followers" | "change" | "posts" | "reachMedian" | "saveRate" | "shareRate" | "watch" | "skipRate" | "nonFollowerPct" | "female" | "basis";
const COLS: [SortKey, string, string?][] = [["name", "CC"], ["followers", "팔로워"], ["change", "기간 증감"], ["posts", "투고 수"], ["reachMedian", "도달 중앙값"], ["saveRate", "저장률", "저장 ÷ 도달"], ["shareRate", "공유율", "공유 ÷ 도달"], ["watch", "평균 시청 시간", "조회수로 가중 평균"], ["skipRate", "스킵률", SKIP_HELP], ["nonFollowerPct", "비팔로워 비중 (지난달)"], ["female", "여성 비율", "성별이 확인된 팔로워 기준"], ["basis", "데이터 기준일"]];
function Compare({ creators, ids, period, onPick }: { creators: Creator[]; ids: Set<string>; period: PeriodKey; onPick: (id: string) => void }) {
  const viewer = useContext(ViewerMode);
  const { r, err } = useInsight({ view: "compare", period }, creators);
  const [sort, setSort] = useState<{ k: SortKey; asc: boolean }>({ k: "name", asc: true });
  if (err) return <div className="note">{T("불러오지 못했어요")}: {err}</div>;
  if (!r?.rows) return <div className="note">{T("불러오는 중…")}</div>;
  const order = new Map(creators.map((c, i) => [c.id, i])), lastMonth = prevMonthOf(jstDay().slice(0, 7)), part = partOf(lastMonth, 30);
  const val = (x: CompareRow) => (sort.k === "name" ? order.get(x.id) ?? 0 : x[sort.k]);
  const rows = r.rows.filter((x) => ids.has(x.id)).map((x) => (x.stored ? { ...x, connected: true } : x)).sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return (x == null ? 1 : 0) - (y == null ? 1 : 0); // 값 없는 CC는 항상 아래
    return (sort.asc ? 1 : -1) * (x < y ? -1 : x > y ? 1 : 0);
  });
  const pick = (k: SortKey) => setSort((s) => (s.k === k ? { k, asc: !s.asc } : { k, asc: k === "name" || k === "skipRate" }));
  const cell = (x: CompareRow, k: SortKey): React.ReactNode => {
    const v = (s: string | null) => <Val v={s} on={x.connected} />;
    switch (k) {
      case "name": return <><b>{withCode(x.name)}</b>{hiddenSuffix(creators.find((c) => c.id === x.id))}</>;
      case "followers": return <Val v={num(x.followers)} />;
      case "change": return x.change == null ? <span className="ins-none">{T("기록 부족")}</span> : <span className={cls(x.change)}>{sign(x.change)} <small>({x.changePct! > 0 ? "+" : ""}{x.changePct}%){period === "all" && <> · {md(x.followersFrom)}~</>}</small></span>;
      case "posts": return x.posts;
      case "reachMedian": return v(num(x.reachMedian));
      case "watch": return v(sec(x.watch));
      case "basis": return md(x.basis);
      default: return v(pc(x[k]));
    }
  };
  return (<>
    <div className="ins-basis">{T("기간")} <b className="num">{r.period && span(r.period.start, r.period.end)}</b> · {rows.length}{T("명")} · {T("CC를 누르면 상세로 이동합니다")}</div>
    <div className="ins-cards ins-sortbar"><select value={sort.k} onChange={(e) => pick(e.target.value as SortKey)} aria-label={T("정렬")}>{COLS.map(([k, l]) => <option key={k} value={k}>{T(l)}{T("순")}</option>)}</select><button className="btn sm" onClick={() => setSort({ ...sort, asc: !sort.asc })}>{sort.asc ? "▲" : "▼"}</button></div>
    <div className="tablewrap ins-pc"><table className="ins-table ins-compare"><thead><tr>{COLS.map(([k, l, help]) => <th key={k} className={k === "name" ? "" : "r"} title={help && T(help)} aria-sort={sort.k === k ? (sort.asc ? "ascending" : "descending") : "none"}><button type="button" onClick={() => pick(k)}>{T(l)}{sort.k === k ? (sort.asc ? " ▲" : " ▼") : ""}</button></th>)}</tr></thead>
      <tbody>{rows.map((x) => <tr key={x.id} tabIndex={0} className="ins-row" onClick={() => onPick(x.id)} onKeyDown={(e) => { if (e.key === "Enter") onPick(x.id); }}>{COLS.map(([k]) => <td key={k} className={k === "name" ? "" : "num r"}>{cell(x, k)}</td>)}</tr>)}</tbody></table></div>
    <div className="ins-cards">{rows.map((x) => <button key={x.id} type="button" className="ins-card" onClick={() => onPick(x.id)}><div className="h">{cell(x, "name")}</div><dl>{COLS.slice(1).map(([k, l]) => <div key={k}><dt>{T(l)}</dt><dd className="num">{cell(x, k)}</dd></div>)}</dl></button>)}</div>
    <div className="ins-foot">{T("스킵률")}: {T(SKIP_HELP)} · {T("여성 비율")}: {T("성별이 확인된 팔로워 기준")}{part && <> · {T("비팔로워 비중 (지난달)")}: {part}</>}</div>
    {period === "all" && !viewer && <AccuracyCard creators={creators} ids={ids} />}
  </>);
}

/** 추정 팔로워가 얼마나 맞는지: 실제 기록이 있는 구간에서 같은 방식으로 계산해 비교 (운영진만) */
function AccuracyCard({ creators, ids }: { creators: Creator[]; ids: Set<string> }) {
  const { r, err } = useInsight({ view: "accuracy", period: "all" }, creators);
  const order = new Map(creators.map((c, i) => [c.id, i]));
  const rows = (r?.accuracy ?? []).filter((x) => ids.has(x.id)).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const verdict: Record<string, string> = { few: "비교할 기록 부족 → 추정 숨김", error: "오차 2% 초과 → 추정 숨김", swapped: "팔로우·언팔로우 뒤바뀜 의심 → 추정 숨김" };
  return (<div className="card pad ins-sec"><div className="sec-h" style={{ margin: "0 0 6px" }}><h2>{T("팔로워 추정 정확도")}</h2><span className="hint">{T("실제 기록이 있는 기간에 같은 방식으로 계산해 비교")}</span></div>
    {err ? <div className="note">{T("불러오지 못했어요")}: {err}</div> : !r ? <div className="note">{T("불러오는 중…")}</div> : <>
      <div className="ins-foot" style={{ marginTop: 0 }}>{T("비교한 기간보다 더 과거로 갈수록 실제 오차는 이 표보다 커질 수 있어요.")}</div>
      <div className="ins-scroll"><table className="ins-table"><thead><tr>{["CC", "비교 기간", "비교한 날", "이어지지 않은 날", "평균 오차", "최대 오차", "판정"].map((l, i) => <th key={l} className={i > 1 && i < 6 ? "r" : ""}>{T(l)}</th>)}</tr></thead>
        <tbody>{rows.map((x) => <tr key={x.id}><td><b>{withCode(x.name)}</b></td><td className="num">{x.from ? span(x.from, x.to!) : "—"}</td><td className="num r">{x.compared}{T("일")}</td><td className="num r">{x.missing}{T("일")}</td><td className="num r"><Val v={pc(x.avgErr)} /></td><td className="num r"><Val v={x.maxErr == null ? null : `${x.maxErr}% (${sign(x.diff!)}${T("명")})`} /></td><td>{T(x.hide ? verdict[x.hide] : "추정 표시")}</td></tr>)}</tbody></table></div></>}
  </div>);
}
