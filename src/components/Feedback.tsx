"use client";
/* CC 피드백 — 인사이트 + 참조자료(오리엔) 대조하며 피드백 작성 (REQ-005). 운영진과 인사이트 열람자가 같은 화면을 씀 (요청서 ⑧) */
import { useEffect, useRef, useState } from "react";
import type { Content, Creator } from "@/lib/types";
import { getOrientSheets } from "@/lib/data/writes";
import { BRAND_COLOR } from "@/lib/data/seed";
import { engRate, fmt, localDT, withCode } from "@/lib/format";
import { isHiddenCreator } from "@/lib/creatorState";
import type { FeedbackAttachment, FeedbackDoc } from "@/lib/feedback/types";
import { getFeedbackDoc, getViewerOrient, saveFeedbackDoc, uploadFeedbackImage, useViewerContents } from "@/lib/insightViewer/client";
import type { ViewerOrient } from "@/lib/insightViewer/types";
import { T } from "@/lib/i18n";
import { ContentArchive } from "./ContentArchive";
import { CreatorStateBadge } from "./CreatorStateBadge";
import { HiddenToggle, hiddenSuffix } from "./HiddenToggle";

const codeNo = (c: Creator) => +(c.code?.match(/\d+/)?.[0] ?? Infinity);
const Kpi = ({ lab, val, unit }: { lab: string; val: string | number; unit?: string }) => <div className="kpi"><div className="lab">{lab}</div><div className="val">{val}{unit && <small> {unit}</small>}</div></div>;

/** viewer: 인사이트 열람자. 게시물·오리엔시트를 전용 API에서 CC별로 받음 */
export function FeedbackView({ creators, contents = [], month, viewer = false }: { creators: Creator[]; contents?: Content[]; month: string; viewer?: boolean }) {
  // 선택한 월 기준으로 종료·휴면 CC 숨김 (계약종료는 종료한 달까지 보임). 선택 중인 CC는 「(종료)」를 붙여 남김
  const [showHidden, setShowHidden] = useState(false);
  const allActives = [...creators].filter((c) => c.status === "active").sort((a, b) => codeNo(a) - codeNo(b) || a.name.localeCompare(b.name));
  const [id, setId] = useState(() => (allActives.find((c) => !isHiddenCreator(c, month)) ?? allActives[0])?.id ?? "");
  const hiddenN = allActives.filter((c) => isHiddenCreator(c, month)).length;
  const actives = showHidden ? allActives : allActives.filter((c) => !isHiddenCreator(c, month) || c.id === id);
  const cr = creators.find((c) => c.id === id), name = cr?.name ?? "";
  const own = useViewerContents(cr, viewer);
  const [orient, setOrient] = useState<ViewerOrient[]>([]);
  useEffect(() => {
    let off = false;
    setOrient([]);
    const load = viewer ? (id ? getViewerOrient(id, month) : Promise.resolve([])) : getOrientSheets().then((all) => all.filter((o) => o.yearMonth === month).map((o): ViewerOrient => ({ brandName: o.brandName, title: o.title, description: o.description ?? null, fileUrl: o.fileUrl ?? null })));
    load.then((r) => { if (!off) setOrient(r); }, () => { });
    return () => { off = true; };
  }, [viewer, viewer ? id : "", month]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = viewer ? own.list ?? [] : contents.filter((c) => c.creatorName === name);
  const wait = viewer && !own.list;
  const ups = mine.filter((c) => c.status === "uploaded" && c.views > 0);
  const avgEng = ups.length ? (ups.reduce((s, c) => s + parseFloat(engRate(c)), 0) / ups.length).toFixed(1) : "—";
  const totViews = ups.reduce((s, c) => s + c.views, 0);
  return (<>
    <div className="filterbar">
      <select value={id} onChange={(e) => setId(e.target.value)} aria-label="CC">{actives.map((c) => <option key={c.id} value={c.id}>{withCode(c.name)} · {c.handle}{hiddenSuffix(c, month)}</option>)}</select>
      <HiddenToggle n={hiddenN} on={showHidden} onChange={setShowHidden} />
      {cr && isHiddenCreator(cr, month) && <CreatorStateBadge c={cr} small />}
      <span className="count">{month.slice(0, 4)}. {+month.slice(5)}{T("월")}</span>
    </div>
    <div className="grid-kpi" style={{ marginBottom: 16 }}>
      <Kpi lab={T("팔로워")} val={fmt(cr?.followers ?? 0)} />
      <Kpi lab={T("평균 참여율")} val={avgEng} unit={avgEng === "—" ? "" : "%"} />
      <Kpi lab={T("총 조회수")} val={ups.length ? fmt(totViews) : "—"} />
      <Kpi lab={T("업로드")} val={wait ? "—" : mine.filter((c) => c.status === "uploaded").length} unit={T("건")} />
    </div>
    <div className="two">
      <div>
        <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("인사이트 · 작업물")}</h2><span className="hint">{withCode(name)}</span></div>
        {wait ? <div className="placeholder">{own.err ? `${T("불러오지 못했어요")}: ${T(own.err)}` : T("불러오는 중…")}</div>
          : <ContentArchive contents={mine} showCreator={false} showBrand={false} compact limit={6} />}
      </div>
      <div>
        <div className="sec-h" style={{ marginTop: 0 }}><h2>{T("참조자료")}</h2><span className="hint">{T("이번 달 오리엔시트")}</span></div>
        {!orient.length ? <div className="placeholder" style={{ padding: 20 }}>{T("등록된 오리엔시트가 없어요.")}</div> :
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
            {orient.map((o, i) => (
              <div key={i} className="card pad" style={{ padding: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className="chip"><span className="sw" style={{ background: BRAND_COLOR[o.brandName] ?? "var(--surface-3)" }} />{o.brandName}</span>
                  <b style={{ fontSize: 13 }}>{o.title}</b>
                  {o.fileUrl && <a className="btn sm" href={o.fileUrl} target="_blank" rel="noreferrer" style={{ marginLeft: "auto" }}>⬇ {T("파일")}</a>}
                </div>
                {o.description && <div style={{ marginTop: 6, fontSize: 12, color: "var(--muted)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{o.description}</div>}
              </div>
            ))}
          </div>}
        {id && <Editor key={id + month} creatorId={id} month={month} />}
      </div>
    </div>
  </>);
}

const stIn = { fontFamily: "var(--body)", fontSize: 13, padding: "8px 11px", borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)" } as const;
const lastSaved = (d: FeedbackDoc) => `${T("마지막 저장")}: ${d.savedBy ? T(d.savedBy) + " · " : ""}${localDT(d.savedAt) ?? "—"}`;

/** CC 1명 × 1개월의 피드백 칸. CC나 월을 바꾸면 새로 만들어짐(key) → 다른 칸의 글이 섞이지 않음 */
function Editor({ creatorId, month }: { creatorId: string; month: string }) {
  const [doc, setDoc] = useState<FeedbackDoc | null>(null); // 마지막으로 확인한 저장본 (null = 아직 못 불러옴 → 저장 막음)
  const [err, setErr] = useState("");
  const [body, setBodyState] = useState("");
  const bodyRef = useRef(""); // 이미지가 올라가는 동안 더 쓴 글도 함께 저장되게
  const setBody = (s: string) => { bodyRef.current = s; setBodyState(s); };
  const [atts, setAtts] = useState<FeedbackAttachment[]>([]);
  const [other, setOther] = useState<FeedbackDoc | null>(null); // 다른 사람이 먼저 저장한 내용
  const [upBusy, setUpBusy] = useState(false), [busy, setBusy] = useState(false), [saved, setSaved] = useState(false);
  useEffect(() => {
    let off = false;
    getFeedbackDoc(creatorId, month).then((d) => { if (!off) { setDoc(d); setBody(d.body); setAtts(d.attachments); } }, (e) => { if (!off) setErr((e as Error).message); });
    return () => { off = true; };
  }, [creatorId, month]);

  async function save(next = atts, base = doc) {
    if (!base) return;
    setBusy(true);
    try {
      const r = await saveFeedbackDoc({ creatorId, month, body: bodyRef.current, attachments: next, version: base.version });
      if (r.conflict) setOther(r.doc); // 저장되지 않음. 쓰던 글·첨부는 그대로 둠
      else { setDoc(r.doc); setOther(null); setSaved(true); setTimeout(() => setSaved(false), 1600); }
    } catch (e) { alert(T("저장 실패: ") + T((e as Error).message)); }
    setBusy(false);
  }
  async function addCapture(file: File) {
    setUpBusy(true);
    try { const url = await uploadFeedbackImage(file); const next = [...atts, { url, name: file.name }]; setAtts(next); await save(next); }
    catch (e) { alert(T("업로드 실패: ") + T((e as Error).message)); }
    setUpBusy(false);
  }
  async function removeCapture(i: number) { const next = atts.filter((_, idx) => idx !== i); setAtts(next); await save(next); }
  // 먼저 저장된 내용을 확인한 뒤 고르는 두 가지
  function keepMine() {
    if (!other) return;
    const next = [...other.attachments, ...atts.filter((a) => !other.attachments.some((b) => b.url === a.url))]; // 다른 사람이 올린 이미지는 남김
    setAtts(next); save(next, other);
  }
  function takeOther() {
    if (!other || !confirm(T("지금 쓰던 글은 사라져요. 먼저 저장된 내용을 불러올까요?"))) return;
    setDoc(other); setBody(other.body); setAtts(other.attachments); setOther(null);
  }
  const off = !doc || busy || upBusy;
  return (<>
    <div className="sec-h" style={{ marginTop: 0 }}><h2>✍ {T("피드백")}</h2></div>
    <div style={{ fontSize: 12.5, padding: "8px 12px", marginBottom: 8, borderRadius: 9, background: "var(--surface-2)", color: "var(--muted)" }}>{T("지금은 CC 본인 화면에 나오지 않아요. 운영진과 인사이트 담당자만 볼 수 있어요")}</div>
    {err && <div className="note" style={{ marginBottom: 8 }}>{T("불러오지 못했어요")}: {T(err)}</div>}
    {other && <div role="alert" style={{ fontSize: 12.5, padding: "10px 12px", marginBottom: 8, borderRadius: 9, border: "1px solid var(--critical)", background: "var(--critical-weak)" }}>
      <b>{T("다른 사람이 먼저 저장했어요. 내용을 확인해 주세요")}</b>
      <div style={{ marginTop: 4, color: "var(--muted)" }}>{T("내 글은 아직 저장되지 않았고, 아래에 그대로 있어요.")}</div>
      <div style={{ marginTop: 8, padding: "8px 10px", borderRadius: 8, background: "var(--surface)", maxHeight: 220, overflowY: "auto" }}>
        <div style={{ color: "var(--muted)", marginBottom: 4 }}>{lastSaved(other)}{other.attachments.length > 0 && ` · 📎 ${other.attachments.length}`}</div>
        <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{other.body || "—"}</div>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
        <button className="btn sm" disabled={off} onClick={takeOther}>{T("먼저 저장된 내용 불러오기")}</button>
        <button className="btn sm" disabled={off} onClick={keepMine}>{T("확인했어요. 내 글로 바꿔 저장")}</button>
      </div>
    </div>}
    <textarea style={{ ...stIn, width: "100%", minHeight: 160, resize: "vertical" }} disabled={!doc} placeholder={!doc && !err ? T("불러오는 중…") : T("인사이트·참조자료를 보고 크리에이터에게 전달할 피드백을 작성하세요.")} value={body} onChange={(e) => { setBody(e.target.value); setSaved(false); }} />
    <div style={{ marginTop: 10 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 6 }}>📎 {T("인사이트 캡쳐 · 참고 이미지")}</div>
      {atts.length > 0 && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
        {atts.map((a, i) => (
          <div key={i} style={{ position: "relative", width: 84, height: 84, borderRadius: 9, overflow: "hidden", border: "1px solid var(--border)" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <a href={a.url} target="_blank" rel="noreferrer"><img src={a.url} alt={a.name} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} /></a>
            <button disabled={off} onClick={() => removeCapture(i)} title={T("삭제")} style={{ position: "absolute", top: 2, right: 2, width: 18, height: 18, borderRadius: 9, border: 0, background: "rgba(0,0,0,.6)", color: "#fff", fontSize: 11, cursor: "pointer", lineHeight: 1 }}>✕</button>
          </div>
        ))}
      </div>}
      <label className="btn sm" style={{ cursor: "pointer" }}>{upBusy ? T("업로드 중…") : "+ " + T("캡쳐 업로드")}
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" style={{ display: "none" }} disabled={off} onChange={(e) => { const f = e.target.files?.[0]; if (f) addCapture(f); e.currentTarget.value = ""; }} /></label>
    </div>
    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 10, marginTop: 8 }}>
      {doc?.savedAt && <span style={{ fontSize: 12, color: "var(--faint)", marginRight: "auto" }}>{lastSaved(doc)}</span>}
      <button className="btn acc" disabled={off} onClick={() => save()}>{saved ? "✓ " + T("저장됨") : busy ? T("저장 중…") : T("피드백 저장")}</button>
    </div>
  </>);
}
