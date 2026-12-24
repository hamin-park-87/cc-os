"use client";
import { useEffect, useState } from "react";
import type { Content, Creator, IgStatus } from "@/lib/types";
import { getSupabase, supabaseConfigured } from "@/lib/supabase/client";
import { T } from "@/lib/i18n";
import { Modal } from "./Modal";
import { ThumbImg } from "./Thumb";

// Instagram 본인 연결 — 크리에이터 홈 카드 · 연결 링크(/?ig_connect=<id>) 처리 · 연결 후 결과 표시
// 휴대폰(앱 설치) 기준 안내: 앱으로 넘어가 버릴 때의 대처 · 테스터 초대 승인 · 실패 원인별 안내

// ── 상태 구분 (화면용) ─────────────────────────────
export type IgBucket = "connected" | "expiring" | "disconnected" | "none";
export function igBucket(s?: IgStatus | null): IgBucket {
  if (!s) return "none";
  if (s === "active" || s === "error") return "connected";     // 일시 오류는 크리에이터에게 부담 주지 않음(운영진만 확인)
  if (s === "expiring") return "expiring";
  return "disconnected";                                        // disconnected / expired / revoked
}

// ── 테스터 초대 승인 페이지 ──
// Instagram iOS 앱은 instagram.com 주소를 가로채지만, 주소 끝에 "#weblink" 가 있으면 브라우저에 남김
// (Instagram의 apple-app-site-association 예외 규칙). /accounts/login/ 도 예외 → 로그인 후 next 로 이동.
const MANAGE_URL = "https://www.instagram.com/accounts/manage_access/#weblink";
const MANAGE_VIA_LOGIN_URL = "https://www.instagram.com/accounts/login/?next=%2Faccounts%2Fmanage_access%2F#weblink";
const MANAGE_PLAIN = "https://www.instagram.com/accounts/manage_access/";

// LINE·Slack 등 앱 안의 브라우저에서 열려 있는지
function inAppBrowser(): string {
  if (typeof navigator === "undefined") return "";
  const ua = navigator.userAgent;
  return /\bLine\//i.test(ua) ? "LINE" : /Slack/i.test(ua) ? "Slack" : /Instagram/i.test(ua) ? "Instagram"
    : /FBAN|FBAV/i.test(ua) ? "Facebook" : /KAKAOTALK/i.test(ua) ? "KakaoTalk" : "";
}

// ── 연결 시작: 서버에서 본인 확인 후 Instagram 동의 화면 주소를 받음 ──
async function fetchIgConnectUrl(creatorId?: string): Promise<{ url?: string; error?: string }> {
  if (!supabaseConfigured()) return { error: T("내 PC 연습 모드에서는 연결할 수 없습니다") };
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) return { error: T("로그인이 필요합니다") };
  const res = await fetch("/api/ig/start", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify(creatorId ? { creatorId } : {}),
  });
  const j = await res.json().catch(() => ({}));
  if (res.ok && j.url) return { url: j.url };
  if (j.error === "forbidden") return { error: T("이 계정으로는 연결할 수 없습니다") };
  return { error: T("연결을 시작하지 못했습니다") + (j.error ? ` (${j.error})` : "") };
}
const TRY_KEY = "creatoros.igTry"; // 연결을 시작한 시각 (돌아오지 않았을 때 안내용)
export async function startIgConnect(creatorId?: string): Promise<string | null> {
  const r = await fetchIgConnectUrl(creatorId);
  if (r.url) {
    try { localStorage.setItem(TRY_KEY, String(Date.now())); } catch { /* noop */ }
    window.location.href = r.url; return null;
  }
  return r.error ?? T("연결을 시작하지 못했습니다");
}

// ── 연결 후 돌아왔을 때의 결과(?ig=...&ig_msg=...) — 한 번만 읽고 주소창에서 지움 ──
let igResultCache: string | null | undefined;
let igMsgCache: string | null = null;
const LINK_KEY = "creatoros.igConnect";
function readIgParams() {
  if (igResultCache !== undefined || typeof window === "undefined") return;
  const u = new URL(window.location.href);
  igResultCache = u.searchParams.get("ig");
  igMsgCache = u.searchParams.get("ig_msg");
  const connect = u.searchParams.get("ig_connect");
  // 결과를 받았으면 "시작했지만 돌아오지 않음" 표시는 끔
  if (igResultCache) { try { localStorage.removeItem(TRY_KEY); } catch { /* noop */ } }
  // 로그인 전에 링크를 연 경우를 위해 잠시 보관 (30분)
  if (connect) { try { localStorage.setItem(LINK_KEY, JSON.stringify({ id: connect, ts: Date.now() })); } catch { /* noop */ } }
  if (igResultCache || connect) {
    u.searchParams.delete("ig"); u.searchParams.delete("ig_msg"); u.searchParams.delete("ig_connect");
    try { history.replaceState(null, "", u.pathname + (u.search || "") + u.hash); } catch { /* noop */ }
  }
}
export function captureIgLinkParams() { readIgParams(); } // 로그인 화면에서도 호출(링크 보관)
function useIgResult(): { result: string | null; detail: string | null } {
  const [r, setR] = useState<{ result: string | null; detail: string | null }>({ result: null, detail: null });
  useEffect(() => { readIgParams(); setR({ result: igResultCache ?? null, detail: igMsgCache }); }, []);
  return r;
}
function takePendingLink(): string | null {
  readIgParams();
  try {
    const raw = localStorage.getItem(LINK_KEY);
    if (!raw) return null;
    localStorage.removeItem(LINK_KEY);
    const { id, ts } = JSON.parse(raw);
    return Date.now() - ts < 30 * 60000 ? String(id) : null;
  } catch { return null; }
}
// 연결을 시작한 뒤 결과 없이 돌아온 경우(앱으로 넘어감·Instagram 화면에서 오류 등) — 3시간 이내
function readStuck(): boolean {
  try { const ts = Number(localStorage.getItem(TRY_KEY) || 0); return !!ts && Date.now() - ts < 3 * 3600000; } catch { return false; }
}
function clearStuck() { try { localStorage.removeItem(TRY_KEY); } catch { /* noop */ } }
const testerKey = (id: string) => `creatoros.igTesterOk.${id}`;

const RESULT_MSG: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "연결되었습니다" },
  pending: { ok: true, text: "연결을 접수했습니다. 운영진이 계정명을 확인한 뒤 반영됩니다" },
  mismatch: { ok: false, text: "등록된 계정명과 달라서 연결하지 못했습니다. 운영진에게 연락해 주세요" },
  denied: { ok: false, text: "연결이 취소되었습니다. 다시 시도해 주세요" },
  tester: { ok: false, text: "Instagram 테스터 초대를 승인해 주세요" },
  not_pro: { ok: false, text: "프로 계정(크리에이터/비즈니스)으로 전환해 주세요" },
  forbidden: { ok: false, text: "이 계정으로는 연결할 수 없습니다" },
  invalid: { ok: false, text: "연결하지 못했습니다. 다시 시도해 주세요" },
  failed: { ok: false, text: "연결하지 못했습니다" },
};

const md = (dt?: string | null) => dt ? `${new Date(dt).getMonth() + 1}/${new Date(dt).getDate()}` : "—";
const HELP = [
  "게시물의 도달·저장 수 등을 평가와 브랜드 보고에 사용합니다",
  "비밀번호는 Instagram 화면에서 입력합니다 (81degree에는 전달되지 않습니다)",
  "비밀번호를 변경하면 다시 연결해 주세요",
];

const small: React.CSSProperties = { fontSize: 12.5, color: "var(--muted)", lineHeight: 1.65 };
const linkBtn: React.CSSProperties = { background: "none", border: 0, padding: 0, color: "var(--accent-ink)", textDecoration: "underline", fontSize: 12.5, cursor: "pointer", fontFamily: "inherit" };
const bigBtn: React.CSSProperties = { width: "100%", padding: "13px 16px", fontSize: 15, fontWeight: 700, display: "block", textAlign: "center", textDecoration: "none", boxSizing: "border-box" };

function useCopy(): [string, (text: string) => void] {
  const [copied, setCopied] = useState("");
  return [copied, (text: string) => {
    const done = () => { setCopied(text); setTimeout(() => setCopied(""), 2500); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done).catch(() => window.prompt(T("이 링크를 복사해 주세요"), text));
    else window.prompt(T("이 링크를 복사해 주세요"), text);
  }];
}

// ── 테스터 초대 승인 안내 (처음 연결할 때 · 「開発者の役割が不十分です」가 나왔을 때) ──
function TesterSteps() {
  const [copied, copy] = useCopy();
  return (
    <div>
      <div style={{ ...small, marginBottom: 8 }}>{T("81degree의 연결 앱은 지금은 테스터 초대를 승인한 분만 쓸 수 있습니다. 처음 한 번만 아래 순서로 승인해 주세요.")}</div>
      <ol style={{ ...small, margin: "0 0 12px", paddingLeft: 20 }}>
        <li>{T("아래 「승인 페이지 열기」를 누릅니다 (브라우저에서 Instagram이 열립니다. 로그인 화면이 나오면 연결할 계정으로 로그인)")}</li>
        <li>{T("「테스터 초대」 탭을 열고 「81degree CC」의 「승인」을 누릅니다")}</li>
        <li>{T("이 화면으로 돌아와 「연결하기」를 누릅니다")}</li>
      </ol>
      <a className="btn acc" style={{ ...bigBtn, fontSize: 14, padding: "11px 14px" }} href={MANAGE_URL} target="_blank" rel="noreferrer">{T("승인 페이지 열기")}</a>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 10 }}>
        <a style={{ ...linkBtn }} href={MANAGE_VIA_LOGIN_URL} target="_blank" rel="noreferrer">{T("열리지 않을 때 (로그인 화면에서 열기)")}</a>
        <button style={linkBtn} onClick={() => copy(MANAGE_PLAIN)}>{copied ? T("복사됨 ✓") : T("링크 복사")}</button>
      </div>
      {copied && <div style={{ ...small, marginTop: 6 }}>{T("복사했습니다. Safari·Chrome 주소창에 붙여 넣어 열어 주세요")}</div>}
      <details style={{ marginTop: 10 }}>
        <summary style={{ ...small, cursor: "pointer" }}>{T("「테스터 초대」 탭이 보이지 않을 때 (PC용 웹사이트로 열기)")}</summary>
        <ul style={{ ...small, margin: "6px 0 0", paddingLeft: 18 }}>
          <li>{T("iPhone(Safari): 주소창 왼쪽 「ぁあ」 → 「데스크톱용 웹사이트 표시」")}</li>
          <li>{T("Android(Chrome): 오른쪽 위 「⋮」 → 「PC 버전 사이트」에 체크")}</li>
          <li>{T("Instagram 앱이 열려 버리면 「링크 복사」 후 Safari·Chrome 주소창에 붙여 넣어 주세요")}</li>
          <li>{T("그래도 어려우면 PC에서 instagram.com/accounts/manage_access/ 를 열어 승인해도 됩니다")}</li>
        </ul>
      </details>
    </div>
  );
}

// ── 「Instagramアプリが開いてしまう場合」 안내 ──
function AppOpensHelp({ creatorId, onClose }: { creatorId: string; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [err, setErr] = useState("");
  const [copied, copy] = useCopy();
  const inApp = inAppBrowser();
  useEffect(() => {
    // 미리 링크를 받아 둠 (휴대폰은 탭한 순간에만 복사가 허용되므로)
    fetchIgConnectUrl(creatorId).then((r) => { if (r.url) setUrl(r.url); else setErr(r.error ?? ""); });
  }, [creatorId]);
  function open() { try { localStorage.setItem(TRY_KEY, String(Date.now())); } catch { /* noop */ } }
  return (
    <Modal title={T("Instagram 앱이 열려 버리는 경우")} width={440} onClose={onClose}
      footer={<button className="btn" onClick={onClose}>{T("닫기")}</button>}>
      {inApp && <div className="note" style={{ ...small, color: "var(--warning)", marginBottom: 12 }}>
        {T("지금 LINE·Slack 등 앱 안의 화면에서 열려 있습니다. 메뉴(「…」 또는 공유 버튼)에서 「브라우저로 열기」를 고른 뒤 다시 시도해 주세요.")} ({inApp})
      </div>}
      <ol style={{ ...small, margin: "0 0 12px", paddingLeft: 20 }}>
        <li>{T("아래 「연결 링크 복사」를 누릅니다")}</li>
        <li>{T("Safari(Android는 Chrome)를 열고 주소창에 붙여 넣어 엽니다")}</li>
        <li>{T("Instagram 로그인 화면이 나오면 로그인 → 「허용」을 누르면 이 사이트로 돌아옵니다")}</li>
      </ol>
      <button className="btn acc" style={{ ...bigBtn, fontSize: 14, padding: "11px 14px" }} disabled={!url} onClick={() => { open(); copy(url); }}>
        {copied ? T("복사됨 ✓") : url ? T("연결 링크 복사") : err ? T("연결을 시작하지 못했습니다") : T("링크 준비 중…")}
      </button>
      {err && <div style={{ fontSize: 12.5, color: "var(--critical)", marginTop: 8 }}>{err}</div>}
      <div style={{ ...small, marginTop: 6 }}>{T("링크는 15분 동안 유효합니다")}</div>
      {url && <div style={{ marginTop: 10 }}><a style={linkBtn} href={url} onClick={open}>{T("이 브라우저에서 바로 열기")}</a></div>}
      <ul style={{ ...small, margin: "14px 0 0", paddingLeft: 18 }}>
        <li>{T("「あなたが探しているプロフィールは存在しません」이 나와도 Instagram 앱을 닫고 위 순서대로 브라우저에서 열어 주세요")}</li>
        <li>{T("PC가 있으면 PC에서 cc-os에 로그인해 연결해도 됩니다")}</li>
      </ul>
    </Modal>
  );
}

// ── 실패 원인별 안내 ──
function FailGuide({ result, detail }: { result: string; detail: string | null }) {
  if (result === "tester") return <TesterSteps />;
  if (result === "not_pro") return (
    <div style={small}>
      <ol style={{ margin: "0 0 6px", paddingLeft: 20 }}>
        <li>{T("Instagram 앱 → 프로필 → 오른쪽 위 「≡」 → 「계정 유형 및 도구」 → 「프로 계정으로 전환」 → 「크리에이터」 선택")}</li>
        <li>{T("전환한 뒤 이 화면에서 다시 「연결하기」를 눌러 주세요")}</li>
      </ol>
    </div>
  );
  if (result === "failed" || result === "invalid" || result === "mismatch" || result === "forbidden") return (
    <div style={small}>
      {detail && <div style={{ fontFamily: "var(--mono, monospace)", fontSize: 11.5, background: "var(--surface-2)", borderRadius: 8, padding: "6px 9px", margin: "0 0 6px", wordBreak: "break-all" }}>{T("오류 내용")}: {detail}</div>}
      {T("운영진에게 연락해 주세요 (이 화면의 스크린샷을 보내 주시면 빠릅니다)")}
    </div>
  );
  return null;
}

// ── 크리에이터 홈 상단 카드 (본인 연결 상태만 표시) ──
export function IgCard({ creator }: { creator?: Creator }) {
  const { result, detail } = useIgResult();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [help, setHelp] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [testerOk, setTesterOk] = useState(true);
  const [testerOpen, setTesterOpen] = useState(false);
  useEffect(() => {
    if (!creator) return;
    setStuck(readStuck());
    try { setTesterOk(localStorage.getItem(testerKey(creator.id)) === "1"); } catch { setTesterOk(false); }
  }, [creator]);
  if (!creator) return null;
  const b = igBucket(creator.ig?.status);
  const msg = result ? RESULT_MSG[result] : null;
  async function go() {
    setBusy(true); setErr("");
    const e = await startIgConnect(creator!.id);
    if (e) { setErr(e); setBusy(false); }
  }
  const markTester = (v: boolean) => { setTesterOk(v); try { if (v) localStorage.setItem(testerKey(creator.id), "1"); else localStorage.removeItem(testerKey(creator.id)); } catch { /* noop */ } };
  const resultLine = msg && <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, color: msg.ok ? "var(--success)" : "var(--critical)" }}>{msg.ok ? "✓ " : ""}{T(msg.text)}</div>;
  const errLine = err && <div style={{ fontSize: 12.5, color: "var(--critical)", marginTop: 8 }}>{err}</div>;

  // 연결됨 → 작게, 방해 안 되게
  if (b === "connected") return (
    <div style={{ marginBottom: 14 }}>
      {resultLine}
      <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ color: "var(--success)", fontWeight: 700 }}>✓</span>
        {T("Instagram 연결됨")} · {T("마지막 업데이트")} {md(creator.ig?.lastSyncedAt ?? creator.ig?.linkedAt)}
      </div>
    </div>
  );

  const urgent = b === "disconnected" || b === "expiring";
  const failed = !!msg && !msg.ok;
  // 처음 연결하는 CC: 테스터 초대 승인 단계부터 (이미 승인했으면 「承認しました」로 넘어감). 테스터 오류가 나면 그 안내가 대신 나옴.
  const needTesterStep = b === "none" && !testerOk && result !== "tester";
  return (
    <div className="card pad" style={{ marginBottom: 18, ...(urgent ? { background: "var(--critical-weak)", borderLeft: "3px solid var(--critical)" } : {}) }}>
      {resultLine}
      {failed && <div style={{ marginBottom: 14 }}><FailGuide result={result!} detail={detail} /></div>}
      {!failed && stuck && (
        <div style={{ background: "var(--surface-2)", borderRadius: 10, padding: "10px 12px", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            <b style={{ fontSize: 13 }}>{T("연결이 잘 되지 않았나요?")}</b>
            <button className="iconbtn" style={{ marginLeft: "auto" }} onClick={() => { clearStuck(); setStuck(false); }}>✕</button>
          </div>
          <div style={{ ...small, marginTop: 4 }}>{T("Instagram 화면에 아래 표시가 나왔다면:")}</div>
          <ul style={{ ...small, margin: "4px 0 0", paddingLeft: 18 }}>
            <li>{T("「開発者の役割が不十分です」 → 테스터 초대 승인이 필요합니다")} <button style={linkBtn} onClick={() => setTesterOpen((v) => !v)}>{testerOpen ? T("닫기") : T("승인 방법 보기")}</button></li>
            <li>{T("「プロフィールは存在しません」 / Instagram 앱이 열림")} → <button style={linkBtn} onClick={() => setHelp(true)}>{T("브라우저에서 여는 방법")}</button></li>
          </ul>
          {testerOpen && <div style={{ marginTop: 10 }}><TesterSteps /></div>}
        </div>
      )}
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6, color: urgent ? "var(--critical)" : undefined }}>
        {b === "disconnected" ? T("Instagram 연결이 끊겼습니다") : b === "expiring" ? T("Instagram 연결이 곧 끊깁니다") : T("Instagram 연결")}
      </div>
      <ul style={{ margin: "0 0 12px", paddingLeft: 18, fontSize: 12.5, color: "var(--muted)", lineHeight: 1.6 }}>
        {HELP.map((h) => <li key={h}>{T(h)}</li>)}
      </ul>
      {needTesterStep ? (
        <div style={{ border: "1px solid var(--border)", borderRadius: 11, padding: "12px 14px" }}>
          <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 6 }}>{T("① 먼저 테스터 초대 승인이 필요합니다")}</div>
          <TesterSteps />
          <button className="btn" style={{ ...bigBtn, fontSize: 14, padding: "11px 14px", marginTop: 12 }} onClick={() => markTester(true)}>{T("승인했습니다 (다음으로)")}</button>
          <div style={{ ...small, marginTop: 6, fontSize: 12 }}>{T("이미 승인한 분은 「승인했습니다」를 눌러 주세요")}</div>
        </div>
      ) : (<>
        {b === "none" && result !== "tester" && <div style={{ ...small, marginBottom: 8 }}>✓ {T("테스터 초대 승인됨")} · <button style={linkBtn} onClick={() => markTester(false)}>{T("순서 다시 보기")}</button></div>}
        <button className="btn acc" style={bigBtn} disabled={busy} onClick={go}>
          {busy ? T("이동 중…") : b === "none" ? T("연결하기") : T("다시 연결하기")}
        </button>
        <div style={{ marginTop: 8, textAlign: "center" }}>
          <button style={linkBtn} onClick={() => setHelp(true)}>{T("Instagram 앱이 열려 버리는 경우는 여기")}</button>
        </div>
      </>)}
      {errLine}
      {help && <AppOpensHelp creatorId={creator.id} onClose={() => setHelp(false)} />}
    </div>
  );
}

// ── 연결 링크(/?ig_connect=<id>) 처리 + 운영진용 결과 표시 — AppShell에 1개 둠 ──
export function IgLinkHandler({ role, myCreatorId, ready }: { role: string; myCreatorId?: string | null; ready: boolean }) {
  const { result, detail } = useIgResult();
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [help, setHelp] = useState(false);
  const [tester, setTester] = useState(false);
  const [closedResult, setClosedResult] = useState(false);
  useEffect(() => { if (ready) setLink(takePendingLink()); }, [ready]);
  // 운영진: 연결 결과를 작은 창으로 (크리에이터는 홈 카드에 표시)
  const adminResult = role === "admin" && result && !closedResult ? RESULT_MSG[result] : null;
  if (adminResult) return (
    <Modal title={T("Instagram 연결")} width={400} onClose={() => setClosedResult(true)}
      footer={<button className="btn acc" onClick={() => setClosedResult(true)}>{T("확인")}</button>}>
      <div style={{ fontSize: 14, color: adminResult.ok ? "var(--success)" : "var(--critical)" }}>{T(adminResult.text)}</div>
      {detail && !adminResult.ok && <div style={{ ...small, marginTop: 8, wordBreak: "break-all" }}>{T("오류 내용")}: {detail}</div>}
    </Modal>
  );
  if (!link) return null;
  const close = () => setLink(null);
  const isMine = role === "creator" && !!myCreatorId && myCreatorId === link;
  if (!isMine) return (
    <Modal title={T("Instagram 연결")} width={400} onClose={close} footer={<button className="btn" onClick={close}>{T("닫기")}</button>}>
      <div style={{ fontSize: 14, lineHeight: 1.6 }}>
        {role === "admin"
          ? T("이 링크는 크리에이터 본인용입니다. 운영진이 직접 연결하려면 ‘연동 상태’ 화면의 ‘Instagram 연동 시작’을 사용하세요.")
          : T("이 링크는 다른 크리에이터용입니다. 본인 계정으로 로그인했는지 확인해 주세요.")}
      </div>
    </Modal>
  );
  async function go() {
    setBusy(true); setErr("");
    const e = await startIgConnect(link!);
    if (e) { setErr(e); setBusy(false); }
  }
  if (help) return <AppOpensHelp creatorId={link} onClose={() => setHelp(false)} />;
  return (
    <Modal title={T("Instagram 연결")} width={420} onClose={close}>
      <ul style={{ margin: "0 0 16px", paddingLeft: 18, fontSize: 13, color: "var(--muted)", lineHeight: 1.7 }}>
        {HELP.map((h) => <li key={h}>{T(h)}</li>)}
      </ul>
      <div style={{ ...small, marginBottom: 12 }}>
        {T("처음 연결하는 분은 먼저 테스터 초대 승인이 필요합니다")} · <button style={linkBtn} onClick={() => setTester((v) => !v)}>{tester ? T("닫기") : T("승인 방법 보기")}</button>
      </div>
      {tester && <div style={{ border: "1px solid var(--border)", borderRadius: 11, padding: "12px 14px", marginBottom: 14 }}><TesterSteps /></div>}
      <button className="btn acc" style={bigBtn} disabled={busy} onClick={go}>
        {busy ? T("이동 중…") : T("연결하기")}
      </button>
      <div style={{ marginTop: 8, textAlign: "center" }}>
        <button style={linkBtn} onClick={() => setHelp(true)}>{T("Instagram 앱이 열려 버리는 경우는 여기")}</button>
      </div>
      {err && <div style={{ fontSize: 12.5, color: "var(--critical)", marginTop: 8 }}>{err}</div>}
    </Modal>
  );
}

// ── 스크린샷 요청 카드 (연결 안 된 CC의 전략 PR 게시물 D+7, 게시물당 1회) ──
// 업로드하거나 「スキップ」하면 닫힘. 게시 후 21일째가 지나면 자동으로 안 보임.
type ShotReq = { content_id: string; due_until: string };
export function InsightShotRequests({ contents }: { contents: Content[] }) {
  const [reqs, setReqs] = useState<ShotReq[]>([]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (!supabaseConfigured()) return;
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    getSupabase().from("content_insight_requests").select("content_id, due_until")
      .eq("status", "requested").gte("due_until", today)
      .then(({ data, error }) => { if (!error) setReqs((data ?? []) as ShotReq[]); });
  }, []);
  const byId = new Map(contents.map((c) => [c.id, c]));
  const list = reqs.filter((r) => byId.has(r.content_id));
  if (!list.length && !msg) return null;
  async function send(contentId: string, file?: File) {
    setBusy(contentId); setMsg("");
    try {
      const { data: { session } } = await getSupabase().auth.getSession();
      if (!session) throw new Error(T("로그인이 필요합니다"));
      let res: Response;
      if (file) {
        const fd = new FormData(); fd.append("contentId", contentId); fd.append("file", file);
        res = await fetch("/api/ig/insight-shot", { method: "POST", headers: { Authorization: `Bearer ${session.access_token}` }, body: fd });
      } else {
        res = await fetch("/api/ig/insight-shot", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ contentId, action: "skip" }) });
      }
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error === "too_large" ? T("이미지가 너무 큽니다 (10MB까지)") : j.error === "image_only" ? T("이미지 파일만 올릴 수 있습니다") : (j.error || String(res.status)));
      setReqs((rs) => rs.filter((r) => r.content_id !== contentId));
      if (file) setMsg(T("보내 주셔서 감사합니다"));
    } catch (e) { setMsg((e as Error).message); }
    setBusy("");
  }
  return (
    <div className="card pad" style={{ marginBottom: 18, borderLeft: "3px solid var(--warning)" }}>
      {msg && <div style={{ fontSize: 13, fontWeight: 600, marginBottom: list.length ? 10 : 0 }}>{msg}</div>}
      {list.map((r) => {
        const c = byId.get(r.content_id)!;
        return (
          <div key={r.content_id} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "6px 0" }}>
            <ThumbImg id={c.id} url={c.thumbnailUrl} style={{ width: 52, height: 70, objectFit: "cover", borderRadius: 8, flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.brandName ? `${c.brandName} · ` : ""}{c.product}</div>
              <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 10 }}>{T("이 게시물의 인사이트 화면 스크린샷을 1장 올려 주세요")}</div>
              <div style={{ display: "flex", gap: 8 }}>
                <label className="btn acc" style={{ flex: 1, textAlign: "center", padding: "11px 12px", fontSize: 14, fontWeight: 700, cursor: "pointer", opacity: busy ? 0.6 : 1 }}>
                  {busy === r.content_id ? T("보내는 중…") : T("스크린샷 올리기")}
                  <input type="file" accept="image/*" style={{ display: "none" }} disabled={!!busy}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) send(r.content_id, f); }} />
                </label>
                <button className="btn" style={{ padding: "11px 14px", fontSize: 13 }} disabled={!!busy} onClick={() => send(r.content_id)}>{T("건너뛰기")}</button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
