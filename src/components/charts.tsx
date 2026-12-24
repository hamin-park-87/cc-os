"use client";
import { useState } from "react";
import { addDays, diffDays, splitSegments, GAP_DAYS } from "@/lib/ig/rules";

export function Spark({ data, w = 520, h = 120 }: { data: number[]; w?: number; h?: number }) {
  const mn = Math.min(...data), mx = Math.max(...data), sp = mx - mn || 1;
  const pts = data.map((v, i) => [i / (data.length - 1) * w, h - ((v - mn) / sp) * (h - 8) - 4]);
  const d = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const area = `M0 ${h} ` + pts.map((p) => "L" + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ") + ` L${w} ${h} Z`;
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} fill="none" style={{ display: "block" }}>
      <defs><linearGradient id="spk" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--accent)" stopOpacity=".28" /><stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
      </linearGradient></defs>
      <path d={area} fill="url(#spk)" />
      <path d={d} stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r="4" fill="var(--accent)" />
    </svg>
  );
}

// 날짜가 있는 추이 선. 가로 위치는 실제 날짜 간격대로, 기록이 gap일 넘게 없는 기간은 선을 잇지 않고 끊는다.
// 마우스·손가락을 올리면 그 날짜의 값을 보여 줌.
// est: 추정값. 실제 기록(실선)과 섞지 않고 점선으로 따로 그림. mark: 세로 표시선(계약 시작일 등)
type P = { date: string; value: number };
export function TrendLine({ points: real, est = [], estLabel, mark, gap = GAP_DAYS, h = 150, from, to }: { points: P[]; est?: P[]; estLabel?: string; mark?: { date: string; label: string }; gap?: number; h?: number; from?: string; to?: string }) {
  const [hi, setHi] = useState<number | null>(null);
  const points: (P & { est?: boolean })[] = est.length ? [...real, ...est.map((p) => ({ ...p, est: true }))].sort((a, b) => (a.date < b.date ? -1 : 1)) : real;
  if (!points.length) return null;
  const w = 640, padT = 14, padB = 6;
  const d0 = from ?? points[0].date, span = Math.max(1, diffDays(d0, to ?? points[points.length - 1].date));
  const vals = points.map((p) => p.value), mn = Math.min(...vals), mx = Math.max(...vals), sp = mx - mn || 1;
  const X = (d: string) => (diffDays(d0, d) / span) * w, Y = (v: number) => padT + (1 - (v - mn) / sp) * (h - padT - padB);
  const segs = splitSegments(real, gap), realAt = new Map(real.map((p) => [p.date, p]));
  const dashes = splitSegments(est, 1).map((s) => [realAt.get(addDays(s[0].date, -1)), ...s, realAt.get(addDays(s[s.length - 1].date, 1))].filter((p): p is P => !!p)); // 바로 옆 실제 기록과 이어 줌
  const line = (s: P[]) => s.map((p, j) => `${j ? "L" : "M"}${X(p.date).toFixed(1)} ${Y(p.value).toFixed(1)}`).join(" ");
  const markX = mark && mark.date >= d0 && mark.date <= (to ?? points[points.length - 1].date) ? X(mark.date) : null;
  const cur = hi == null ? null : points[hi];
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * w;
    let best = 0; points.forEach((p, i) => { if (Math.abs(X(p.date) - x) < Math.abs(X(points[best].date) - x)) best = i; });
    setHi(best);
  };
  const md = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
  return (
    <div className="trend">
      <div className="trend-plot" style={{ height: h }} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHi(null)}>
        <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" fill="none" aria-hidden="true">
          {[mn, mx].map((v, i) => <line key={i} x1="0" x2={w} y1={Y(v)} y2={Y(v)} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
          {markX != null && <line x1={markX} x2={markX} y1="0" y2={h} stroke="var(--muted)" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
          {dashes.map((s, i) => <path key={"e" + i} d={line(s)} stroke="var(--muted)" strokeWidth="2" strokeDasharray="4 4" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
          {segs.map((s, i) => <path key={i} d={s.length > 1 ? line(s) : `M${X(s[0].date).toFixed(1)} ${Y(s[0].value).toFixed(1)}h.01`}
            stroke="var(--accent)" strokeWidth={s.length > 1 ? 2 : 6} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
          {cur && <line x1={X(cur.date)} x2={X(cur.date)} y1="0" y2={h} stroke="var(--border-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
        </svg>
        <span className="trend-y" style={{ top: Y(mx) - 15 }}>{mx.toLocaleString("en-US")}</span>
        {mx !== mn && <span className="trend-y" style={{ top: Y(mn) - 15, ...(vals[0] < vals[vals.length - 1] ? { left: "auto", right: 0 } : {}) }}>{mn.toLocaleString("en-US")}</span>}
        {markX != null && <span className="trend-mark" style={markX > w / 2 ? { right: `${100 - (markX / w) * 100}%` } : { left: `${(markX / w) * 100}%` }}>{mark!.label} {md(mark!.date)}</span>}
        {cur && <><span className={`trend-dot ${cur.est ? "est" : ""}`} style={{ left: `${(X(cur.date) / w) * 100}%`, top: Y(cur.value) }} />
          <span className="chart-tip" style={{ left: `${Math.min(82, Math.max(18, (X(cur.date) / w) * 100))}%` }}><b className="num">{cur.value.toLocaleString("en-US")}</b> {md(cur.date)}{cur.est ? ` · ${estLabel ?? ""}` : ""}</span></>}
      </div>
      <div className="trend-x"><span>{md(d0)}</span><span>{md(to ?? points[points.length - 1].date)}</span></div>
    </div>
  );
}

export function MiniSpark({ data, w = 72, h = 30 }: { data: number[]; w?: number; h?: number }) {
  const mn = Math.min(...data), mx = Math.max(...data), sp = mx - mn || 1;
  const pts = data.map((v, i) => [i / (data.length - 1) * w, h - ((v - mn) / sp) * (h - 6) - 3]);
  const d = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const area = `M0 ${h} ` + pts.map((p) => "L" + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ") + ` L${w} ${h} Z`;
  const last = pts[pts.length - 1];
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} fill="none">
      <defs><linearGradient id="mspk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--accent)" stopOpacity=".28" /><stop offset="1" stopColor="var(--accent)" stopOpacity="0" /></linearGradient></defs>
      <path d={area} fill="url(#mspk)" />
      <path d={d} stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last[0].toFixed(1)} cy={last[1].toFixed(1)} r="3" fill="var(--accent)" />
    </svg>
  );
}

export function Donut({ pct, label }: { pct: number; label: string }) {
  return (
    <svg width="96" height="96" viewBox="0 0 42 42">
      <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--surface-3)" strokeWidth="7" />
      <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--accent)" strokeWidth="7"
        strokeDasharray={`${pct} ${100 - pct}`} strokeDashoffset="25" strokeLinecap="round" />
      <text x="21" y="20" textAnchor="middle" fontSize="8" fontWeight="600" fill="var(--ink)">{pct}%</text>
      <text x="21" y="27" textAnchor="middle" fontSize="3.6" fill="var(--faint)">{label}</text>
    </svg>
  );
}

export function Bars({ items }: { items: [string, number][] }) {
  const max = Math.max(...items.map((i) => i[1]), 1);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {items.map(([l, v]) => (
        <div key={l} style={{ display: "grid", gridTemplateColumns: "60px 1fr 42px", alignItems: "center", gap: 10, fontSize: 12 }}>
          <span>{l}</span>
          <div style={{ height: 8, background: "var(--surface-3)", borderRadius: 5, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${v / max * 100}%`, background: "var(--accent)", borderRadius: 5 }} />
          </div>
          <span className="num" style={{ textAlign: "right", color: "var(--muted)" }}>{v}%</span>
        </div>
      ))}
    </div>
  );
}

// 이름 기반 결정적 성장 시계열/오디언스 (프로토타입과 동일 로직)
// 실데이터 전용: 팔로워 시계열 스냅샷이 없으므로 현재값으로 평탄 (가짜 성장 곡선 제거)
// 팔로워 추이: 과거 스냅샷을 보관하지 않으므로 빈 값 (가짜 추이 제거). 연동 후 실데이터로 대체.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function growthSeries(..._args: unknown[]): number[] {
  return [];
}
// 오디언스: Instagram 인사이트 연동 전에는 빈 값 (가짜 데이터 제거). female<0 = 데이터 없음.
export function audienceOf(_name: string) {
  const ages: [string, number][] = [["13–17", 0], ["18–24", 0], ["25–34", 0], ["35–44", 0], ["45+", 0]];
  return { female: -1, ages, regions: [] as [string, number][] };
}
