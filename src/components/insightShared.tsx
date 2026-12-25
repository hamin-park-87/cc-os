"use client";
// 인사이트 화면(CC별·전체 비교·월별 이력)이 함께 쓰는 표시 방법과 데이터 받기
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { Creator } from "@/lib/types";
import { monthEnd } from "@/lib/ig/rules";
import { accuracyRow, buildCreator, compareRow, type AccuracyRow, periodRange, type CompareRow, type Period, type CreatorInsight, type PeriodKey } from "@/lib/insights/calc";
import { monthly, type Monthly } from "@/lib/insights/monthly";
import { fmt } from "@/lib/format";
import { getSupabase, supabaseConfigured } from "@/lib/supabase/client";
import { T } from "@/lib/i18n";
import { TrendLine } from "./charts";

export const md = (d?: string | null) => (d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : "—");
export const span = (a: string, b: string) => `${md(a)}~${md(b)}`;
export const sign = (n: number) => `${n > 0 ? "+" : ""}${fmt(n)}`;
export const cls = (n: number | null) => (n == null || n === 0 ? "" : n > 0 ? "ins-up" : "ins-down");
export const num = (n: number | null | undefined) => (n == null ? null : fmt(n));
export const pc = (n: number | null | undefined) => (n == null ? null : `${n}%`);
/** 저장률·공유율·참여율: 소수 2자리 */
export const rate = (n: number | null | undefined) => (n == null ? null : `${n.toFixed(2)}%`);
/** 스킵률·비팔로워 비중: 소수 1자리 */
export const pc1 = (n: number | null | undefined) => (n == null ? null : `${n.toFixed(1)}%`);
/** 시청 시간: 소수 1자리 */
export const sec = (n: number | null | undefined) => (n == null ? null : `${n.toFixed(1)}${T("초")}`);
/** 월간 값이 그 달 전체가 아닐 때 며칠치인지 (인스타의 월간 값은 30일까지만 나와서 31일인 달은 1~30일) */
export const partOf = (month: string, days: number | null) => (days != null && days < +monthEnd(month).slice(8, 10) ? `1~${days}${T("일 기준")}` : null);
export const jstDay = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);

export const Est = () => <span className="ins-est" title={T("실제 기록이 아니라 팔로우·언팔로우 수로 거꾸로 계산한 값")}>{T("추정")}</span>;
const HIDE: Record<string, string> = { few: "실제 기록과 비교할 날이 부족해 추정을 보여 주지 않아요.", error: "추정이 실제 기록과 평균 2% 넘게 다르거나, 첫 실제 기록까지 2% 넘게 벌어져 보여 주지 않아요.", swapped: "팔로우·언팔로우 값이 뒤바뀐 것으로 보여 추정을 보여 주지 않아요." };
// 값이 없을 때: 연결이 끊긴 CC면 「연결 필요」, 아니면 「—」
export const Val = ({ v, on = true }: { v: string | null; on?: boolean }) => (v != null ? <>{v}</> : <span className="ins-none">{on ? "—" : T("연결 필요")}</span>);
// 열람자는 「연동 상태」 화면에 갈 수 없으므로 그 안내를 뺌
export const ViewerMode = createContext(false);
export const NeedConnect = () => <div className="note">{T("연결 필요")} — {T(useContext(ViewerMode) ? "인스타 연결이 끊겨 공개 데이터(팔로워·게시물·좋아요·댓글)만 보여요." : "인스타 연결이 끊겨 공개 데이터(팔로워·게시물·좋아요·댓글)만 보여요. 「연동 상태」에서 다시 연결해 주세요.")}</div>;

/** 팔로워 추이: 실제 기록은 실선, 추정은 점선. 계약 시작 표시는 운영진에게만 (열람자에게는 날짜를 보내지 않음) */
export function FollowerTrend({ d, h }: { d: CreatorInsight; h: number }) {
  const pts = d.days.flatMap((x) => (x.followers == null ? [] : [{ date: x.date, value: x.followers }])), est = d.days.flatMap((x) => (x.est == null ? [] : [{ date: x.date, value: x.est }])), whole = d.period.key === "all";
  return (<>
    {pts.length || est.length ? <TrendLine points={pts} est={est} estLabel={T("추정")} gap={est.length ? 1 : undefined} mark={d.contractStart && whole ? { date: d.contractStart, label: T("계약 시작") } : undefined} from={d.period.start} to={d.period.end} h={h} /> : <div className="note">{T("기록 부족")}</div>}
    {est.length > 0 && <div className="ins-foot" style={{ marginBottom: 0 }}>{T("실선은 실제 기록, 점선은 추정이에요.")} <Est /> {T("실제 기록이 아니라 팔로우·언팔로우 수로 거꾸로 계산한 값")}</div>}
    {whole && d.estHide && <div className="note" style={{ marginTop: 10 }}>{T(HIDE[d.estHide])}</div>}
  </>);
}

type Reply = { accuracy?: AccuracyRow[]; data?: CreatorInsight; rows?: CompareRow[]; period?: Period; monthly?: Monthly };
/** 서버에서 계산 결과를 받음. Supabase 키가 없으면(연습 모드) 예시 데이터로 같은 계산을 함 */
export function useInsight(q: { view: "creator" | "compare" | "accuracy" | "monthly"; period: PeriodKey; id?: string }, creators: Creator[]) {
  const [st, setSt] = useState<{ key: string; r?: Reply; err?: string }>({ key: "" });
  const key = `${q.view}|${q.period}|${q.id ?? ""}`;
  const load = useCallback(async (): Promise<Reply> => {
    if (!supabaseConfigured()) {
      const { sampleClosings, sampleRaw } = await import("@/lib/insights/sample");
      const today = jstDay(), raws = sampleRaw(creators, today);
      if (q.view === "accuracy") return { accuracy: raws.map(accuracyRow) };
      if (q.view === "monthly") return { monthly: monthly(raws, sampleClosings(raws, today), today) };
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
