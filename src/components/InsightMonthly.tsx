"use client";
// 「월별 이력」 (요청서 ⑩-B-1): 전원 표 + CC 상세. 숫자는 서버(/api/insights?view=monthly)가 계산해서 보냄 — 여기서는 보여 주기만 함.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Creator } from "@/lib/types";
import { monthEnd } from "@/lib/ig/rules";
import { rowTotal, sortRows, type Metric, type MonthCell, type MonthlyRow, type MonthState } from "@/lib/insights/monthly";
import { fmt, withCode } from "@/lib/format";
import { T } from "@/lib/i18n";
import { hiddenSuffix } from "./HiddenToggle";
import { cls, Est, FollowerTrend, md, partOf, rate, sign, useInsight } from "./insightShared";

export const METRICS: [Metric, string][] = [["change", "팔로워 증감"], ["followers", "월말 팔로워"], ["views", "조회수"], ["reach", "도달"], ["posts", "투고 수"], ["saveRate", "저장률"]];
const STATE: Record<Exclude<MonthState, "ended">, string> = { closed: "마감", open: "마감 전", running: "진행 중" };
const REACH_WAIT = "이번 달 도달은 달이 끝난 뒤에 인스타에서 받을 수 있어 비워 두었어요.";
/** 첫 달과 1월에는 연도를 붙임 */
const monthName = (m: string, withYear = false) => `${withYear || m.endsWith("-01") ? `${m.slice(0, 4)}${T("년")} ` : ""}${+m.slice(5, 7)}${T("월")}`;
const None = ({ why }: { why?: string }) => <span className="ins-none" title={why}>–</span>;

/** 값 1개. 아래 줄에 추정·며칠치·마감 전을 붙임. tag: 「마감 전」을 칸마다 붙일지 (그 달 전원이 마감 전이면 머리글에만) */
function Value({ c, metric, tag = false }: { c: MonthCell; metric: Metric | "shareRate" | "follows" | "unfollows"; tag?: boolean }) {
  if (c.state === "ended") return <span className="ins-none">{T("종료")}</span>;
  const v = c[metric], est = metric === "change" ? c.changeEst : metric === "followers" ? c.followersEst : false;
  if (v == null) return <None why={metric === "reach" && c.state === "running" ? T(REACH_WAIT) : undefined} />;
  // 며칠치인지(월간 값은 30일까지만), 월말이 아닌 날의 팔로워 기록이면 그 날짜
  const note = metric === "views" ? partOf(c.month, c.viewsDays) : metric === "reach" ? partOf(c.month, c.reachDays) : metric === "followers" && c.followersAt && c.followersAt !== monthEnd(c.month) ? `${md(c.followersAt)}${T(" 기준")}` : null;
  const open = tag && c.state === "open";
  return (<>
    {metric === "change" ? <span className={cls(v)}>{sign(v)}{c.changePct != null && <small> ({c.changePct > 0 ? "+" : ""}{c.changePct.toFixed(2)}%)</small>}</span> : metric === "saveRate" || metric === "shareRate" ? rate(v) : fmt(v)}
    {(est || note || open) && <span className="mon-sub">{est && <Est />}{note && <span>{note}</span>}{open && <span>{T(STATE.open)}</span>}</span>}
  </>);
}

export function InsightMonthly({ creators, ids, metric }: { creators: Creator[]; ids: Set<string>; metric: Metric }) {
  const { r, err } = useInsight({ view: "monthly", period: "all" }, creators), d = r?.monthly;
  const [sort, setSort] = useState<{ k: string; asc: boolean }>({ k: "cc", asc: true });
  const [open, setOpen] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null), detail = useRef<HTMLDivElement>(null);
  // 처음 열 때와 지표를 바꿀 때 이번 달이 보이게 (좁은 화면에서는 표가 옆으로 넘어감)
  useLayoutEffect(() => {
    const el = box.current, ths = [...(el?.querySelectorAll<HTMLElement>("thead th") ?? [])], cur = ths.find((x) => x.classList.contains("mon-now"));
    if (!el || !cur) return;
    const need = cur.offsetLeft + cur.offsetWidth - el.clientWidth, name = ths[0].offsetWidth;
    if (need > 0) el.scrollLeft = (ths.find((x, i) => i > 0 && x.offsetLeft - name >= need) ?? cur).offsetLeft - name; // 칸 중간에서 잘리지 않게
  }, [!!d, metric]); // eslint-disable-line react-hooks/exhaustive-deps -- 지표마다 칸 너비가 달라서 바꿀 때도 다시 맞춤
  useEffect(() => { if (open) detail.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [open]);
  if (err) return <div className="note">{T("불러오지 못했어요")}: {err}</div>;
  if (!d) return <div className="note">{T("불러오는 중…")}</div>;
  const order = new Map(creators.map((c, i) => [c.id, i])), by = new Map(creators.map((c) => [c.id, c]));
  const rows = sortRows(d.rows.filter((x) => ids.has(x.id)), order, metric, sort.k, sort.asc), now = d.months.at(-1), picked = rows.find((x) => x.id === open);
  const states = new Map(d.months.map((m, i) => { const s = new Set(rows.map((x) => x.months[i].state)); return [m, m === now ? "running" : s.has("closed") ? "closed" : "open"] as const; })); // 한 명이라도 마감됐으면 「마감」, 아직인 CC에는 칸에 「마감 전」
  const total = rows[0] ? rowTotal(rows[0], metric) !== null : false;
  const pick = (k: string) => setSort((s) => (s.k === k ? { k, asc: !s.asc } : { k, asc: k === "cc" }));
  const arrow = (k: string) => (sort.k === k ? (sort.asc ? " ▲" : " ▼") : "");
  const aria = (k: string) => (sort.k === k ? (sort.asc ? "ascending" : "descending") : "none");
  const toggle = (id: string) => setOpen((x) => (x === id ? null : id));
  return (<>
    <div className="ins-basis">{T("CC를 누르면 표 아래에 월별 상세가 열려요. 월을 누르면 그 달 값으로 정렬해요.")}</div>
    <div className="tablewrap mon-box" ref={box}><table className="ins-table ins-compare mon">
      <thead><tr>
        <th className="mon-name" aria-sort={aria("cc")}><button type="button" onClick={() => pick("cc")}>CC{arrow("cc")}</button></th>
        {d.months.map((m, i) => <th key={m} className={`r ${m === now ? "mon-now" : ""}`} aria-sort={aria(m)}><button type="button" onClick={() => pick(m)}>{monthName(m, !i)}{arrow(m)}<small>{T(STATE[states.get(m)!])}</small></button></th>)}
        {total && <th className="r" aria-sort={aria("sum")}><button type="button" onClick={() => pick("sum")}>{T("합계")}{arrow("sum")}</button></th>}
      </tr></thead>
      <tbody>{rows.map((x) => { const t = rowTotal(x, metric); return (
        <tr key={x.id} tabIndex={0} aria-expanded={open === x.id} className={`ins-row ${open === x.id ? "on" : ""}`} onClick={() => toggle(x.id)} onKeyDown={(e) => { if (e.key === "Enter") toggle(x.id); }}>
          <td className="mon-name"><b>{withCode(x.name)}</b>{hiddenSuffix(by.get(x.id))}{metric === "posts" && x.noLink && <small>{T("등록된 게시물만")}</small>}</td>
          {x.months.map((c) => <td key={c.month} className={`num r ${c.month === now ? "mon-now" : ""}`}><Value c={c} metric={metric} tag={states.get(c.month) === "closed"} /></td>)}
          {t && <td className="num r">{t.value == null ? <None /> : <><b className={metric === "change" ? cls(t.value) : ""}>{metric === "change" ? sign(t.value) : fmt(t.value)}</b>{(t.est || t.n < t.of) && <span className="mon-sub">{t.est && <Est />}{t.n < t.of && <span>{t.n}{T("개월분")}</span>}</span>}</>}</td>}
        </tr>); })}</tbody>
    </table></div>
    <div className="ins-foot">
      {metric === "reach" && <div>{T(REACH_WAIT)}</div>}
      <Legend day={d.day} />
    </div>
    <div ref={detail} className="mon-detail">{picked && <History key={picked.id} row={picked} creators={creators} day={d.day} onClose={() => setOpen(null)} />}</div>
  </>);
}

const Legend = ({ day }: { day: string }) => (<div>
  <Est /> {T("팔로우·언팔로우 수로 계산한 값이라 실제와 조금 다를 수 있어요.")} · {T("마감 전")}: {T("아직 확정되지 않아 바뀔 수 있어요.")} · {T("진행 중")}: {md(day)}{T("까지의 값")} · –: {T("값이 없음 (0이 아님)")}</div>);

// ── CC 상세: 성장 그래프 + 월별 표 + 그 달의 상위 게시물 ──
const COLS: [string, Metric | "follows" | "unfollows" | "shareRate"][] = [["월말 팔로워", "followers"], ["증감", "change"], ["팔로우", "follows"], ["언팔로우", "unfollows"], ["조회수", "views"], ["도달", "reach"], ["투고 수", "posts"], ["저장률", "saveRate"], ["공유율", "shareRate"]];
function History({ row, creators, day, onClose }: { row: MonthlyRow; creators: Creator[]; day: string; onClose: () => void }) {
  const { r, err } = useInsight({ view: "creator", period: "all", id: row.id }, creators), d = r?.data; // 그래프는 날짜별 값으로 그림
  const months = [...row.months].reverse(), [month, setMonth] = useState(() => (months.find((c) => c.top.length) ?? months[0]).month);
  const cur = row.months.find((c) => c.month === month), first = row.months[0].month;
  return (<div className="card pad">
    <div className="mon-head"><h2>{withCode(row.name)} {T("월별 이력")}</h2><button type="button" className="btn sm" onClick={onClose}>{T("닫기")}</button></div>
    {err ? <div className="note">{T("불러오지 못했어요")}: {err}</div> : !d ? <div className="note">{T("불러오는 중…")}</div> : <FollowerTrend d={d} h={150} />}
    <div className="ins-scroll mon-box" style={{ marginTop: 14 }}><table className="ins-table mon">
      <thead><tr><th className="mon-name">{T("월")}</th>{COLS.map(([l, k]) => <th key={k} className="r">{T(l)}{k === "posts" && row.noLink && <small>{T("등록된 게시물만")}</small>}</th>)}</tr></thead>
      <tbody>{months.map((c) => <tr key={c.month} className={`ins-row ${c.month === month ? "on" : ""}`} onClick={() => setMonth(c.month)}>
        <td className="mon-name"><button type="button" className="ins-link" aria-pressed={c.month === month}>{monthName(c.month, c.month === first)}</button>{c.state !== "ended" && <small>{T(STATE[c.state])}</small>}</td>
        {c.state === "ended" ? <td colSpan={COLS.length} className="ins-none">{T("종료")}</td> : COLS.map(([, k]) => <td key={k} className="num r"><Value c={c} metric={k} /></td>)}
      </tr>)}</tbody>
    </table></div>
    <div className="ins-foot"><div>{T("「팔로우 − 언팔로우」와 증감은 인스타가 따로 집계한 숫자라 조금 다를 수 있어요.")}</div><div>{T(REACH_WAIT)}</div><Legend day={day} /></div>
    <div className="ins-h3">{monthName(month)} {T("상위 게시물")} <span className="ins-none">{T("도달이 많은 순")}</span></div>
    {!cur?.top.length ? <div className="note">{T("이 달에는 도달을 받은 게시물이 없어요. 다른 달을 눌러 보세요.")}</div>
      : <ol className="mon-top">{cur.top.map((p, i) => <li key={i}><div className="ins-title">{p.pr && <span className="chip p-acc" style={{ marginRight: 6 }}>PR</span>}{p.permalink ? <a href={p.permalink} target="_blank" rel="noreferrer">{p.title}</a> : p.title}</div>
        <div className="ins-sub"><span className="num">{md(p.day)}</span> · {T("도달")} <b className="num">{fmt(p.reach)}</b> · {T("조회수")} <b className="num">{p.views == null ? "–" : fmt(p.views)}</b></div></li>)}</ol>}
  </div>);
}
