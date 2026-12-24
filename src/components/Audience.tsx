"use client";
// 팔로워 구성 표시 (성별·국가·도시) — 운영진 인사이트, CC 본인 화면, ah!channel 화면 공용
import type { AudienceView } from "@/lib/ig/sync";
import { T } from "@/lib/i18n";
import { Donut } from "./charts";

// 성별 비율: 성별이 확인된 팔로워 기준. 미확인(보통 절반 이상)을 「남성」으로 보여 주지 않고 기준을 함께 적음
export function GenderSplit({ aud, basis = "성별이 확인된 팔로워 기준" }: { aud: Pick<AudienceView, "female" | "unknown">; basis?: string }) {
  if (aud.female == null) return <div className="note">{T("성별 데이터가 없어요.")}</div>;
  return <>
    <div className="donut-wrap"><Donut pct={aud.female} label={T("여성")} /><div className="legend"><div className="it"><span className="sw" style={{ background: "var(--accent)" }} />{T("여성")} <b className="num">{aud.female}%</b></div><div className="it"><span className="sw" style={{ background: "var(--surface-3)" }} />{T("남성")} <b className="num">{100 - aud.female}%</b></div></div></div>
    <div className="gender-basis">{T(basis)}{aud.unknown != null && <> · {T("미확인")} {aud.unknown}%</>}</div>
  </>;
}

// 국가 코드 → 표시명(간단 매핑; 없으면 코드 그대로)
const COUNTRY_LABEL: Record<string, string> = { JP: "일본", KR: "한국", US: "미국", TW: "대만", CN: "중국", TH: "태국", VN: "베트남", HK: "홍콩", ID: "인도네시아", PH: "필리핀", SG: "싱가포르", GB: "영국", FR: "프랑스", DE: "독일", CA: "캐나다", AU: "호주" };
// 국가/도시 상위 목록 렌더 (막대)
export function GeoList({ title, items }: { title: string; items: [string, number][] }) {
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
