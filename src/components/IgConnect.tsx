"use client";
import { useEffect, useState } from "react";
import type { Creator, IgStatus } from "@/lib/types";
import { getSupabase, supabaseConfigured } from "@/lib/supabase/client";
import { T } from "@/lib/i18n";
import { Modal } from "./Modal";

// Instagram 본인 연결 — 크리에이터 홈 카드 · 연결 링크(/?ig_connect=<id>) 처리 · 연결 후 결과 표시

// ── 상태 구분 (화면용) ─────────────────────────────
export type IgBucket = "connected" | "expiring" | "disconnected" | "none";
export function igBucket(s?: IgStatus | null): IgBucket {
  if (!s) return "none";
  if (s === "active" || s === "error") return "connected";     // 일시 오류는 크리에이터에게 부담 주지 않음(운영진만 확인)
  if (s === "expiring") return "expiring";
  return "disconnected";                                        // disconnected / expired / revoked
}

// ── 연결 시작: 서버에서 본인 확인 후 Instagram 동의 화면 주소를 받아 이동 ──
export async function startIgConnect(creatorId?: string): Promise<string | null> {
  if (!supabaseConfigured()) return T("내 PC 연습 모드에서는 연결할 수 없습니다");
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session) return T("로그인이 필요합니다");
  const res = await fetch("/api/ig/start", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify(creatorId ? { creatorId } : {}),
  });
  const j = await res.json().catch(() => ({}));
  if (res.ok && j.url) { window.location.href = j.url; return null; }
  if (j.error === "forbidden") return T("이 계정으로는 연결할 수 없습니다");
  return T("연결을 시작하지 못했습니다") + (j.error ? ` (${j.error})` : "");
}

// ── 연결 후 돌아왔을 때의 결과(?ig=...) — 한 번만 읽고 주소창에서 지움 ──
let igResultCache: string | null | undefined;
const LINK_KEY = "creatoros.igConnect";
function readIgParams() {
  if (igResultCache !== undefined || typeof window === "undefined") return;
  const u = new URL(window.location.href);
  igResultCache = u.searchParams.get("ig");
  const connect = u.searchParams.get("ig_connect");
  // 로그인 전에 링크를 연 경우를 위해 잠시 보관 (30분)
  if (connect) { try { localStorage.setItem(LINK_KEY, JSON.stringify({ id: connect, ts: Date.now() })); } catch { /* noop */ } }
  if (igResultCache || connect) {
    u.searchParams.delete("ig"); u.searchParams.delete("ig_connect");
    try { history.replaceState(null, "", u.pathname + (u.search || "") + u.hash); } catch { /* noop */ }
  }
}
export function captureIgLinkParams() { readIgParams(); } // 로그인 화면에서도 호출(링크 보관)
function useIgResult(): string | null {
  const [r, setR] = useState<string | null>(null);
  useEffect(() => { readIgParams(); setR(igResultCache ?? null); }, []);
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

const RESULT_MSG: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "연결되었습니다" },
  pending: { ok: true, text: "연결을 접수했습니다. 운영진이 계정명을 확인한 뒤 반영됩니다" },
  mismatch: { ok: false, text: "등록된 계정명과 달라서 연결하지 못했습니다. 운영진에게 연락해 주세요" },
  denied: { ok: false, text: "연결이 취소되었습니다" },
  forbidden: { ok: false, text: "이 계정으로는 연결할 수 없습니다" },
  invalid: { ok: false, text: "연결하지 못했습니다. 다시 시도해 주세요" },
  failed: { ok: false, text: "연결하지 못했습니다. 다시 시도해 주세요" },
};

const md = (dt?: string | null) => dt ? `${new Date(dt).getMonth() + 1}/${new Date(dt).getDate()}` : "—";
const HELP = [
  "게시물의 도달·저장 수 등을 평가와 브랜드 보고에 사용합니다",
  "비밀번호는 Instagram 화면에서 입력합니다 (81degree에는 전달되지 않습니다)",
  "비밀번호를 변경하면 다시 연결해 주세요",
];

// ── 크리에이터 홈 상단 카드 (본인 연결 상태만 표시) ──
export function IgCard({ creator }: { creator?: Creator }) {
  const result = useIgResult();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!creator) return null;
  const b = igBucket(creator.ig?.status);
  const msg = result ? RESULT_MSG[result] : null;
  async function go() {
    setBusy(true); setErr("");
    const e = await startIgConnect(creator!.id);
    if (e) { setErr(e); setBusy(false); }
  }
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
  return (
    <div className="card pad" style={{ marginBottom: 18, ...(urgent ? { background: "var(--critical-weak)", borderLeft: "3px solid var(--critical)" } : {}) }}>
      {resultLine}
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6, color: urgent ? "var(--critical)" : undefined }}>
        {b === "disconnected" ? T("Instagram 연결이 끊겼습니다") : b === "expiring" ? T("Instagram 연결이 곧 끊깁니다") : T("Instagram 연결")}
      </div>
      <ul style={{ margin: "0 0 12px", paddingLeft: 18, fontSize: 12.5, color: "var(--muted)", lineHeight: 1.6 }}>
        {HELP.map((h) => <li key={h}>{T(h)}</li>)}
      </ul>
      <button className="btn acc" style={{ width: "100%", padding: "13px 16px", fontSize: 15, fontWeight: 700 }} disabled={busy} onClick={go}>
        {busy ? T("이동 중…") : b === "none" ? T("연결하기") : T("다시 연결하기")}
      </button>
      {errLine}
    </div>
  );
}

// ── 연결 링크(/?ig_connect=<id>) 처리 + 운영진용 결과 표시 — AppShell에 1개 둠 ──
export function IgLinkHandler({ role, myCreatorId, ready }: { role: string; myCreatorId?: string | null; ready: boolean }) {
  const result = useIgResult();
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [closedResult, setClosedResult] = useState(false);
  useEffect(() => { if (ready) setLink(takePendingLink()); }, [ready]);
  // 운영진: 연결 결과를 작은 창으로 (크리에이터는 홈 카드에 표시)
  const adminResult = role === "admin" && result && !closedResult ? RESULT_MSG[result] : null;
  if (adminResult) return (
    <Modal title={T("Instagram 연결")} width={400} onClose={() => setClosedResult(true)}
      footer={<button className="btn acc" onClick={() => setClosedResult(true)}>{T("확인")}</button>}>
      <div style={{ fontSize: 14, color: adminResult.ok ? "var(--success)" : "var(--critical)" }}>{T(adminResult.text)}</div>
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
  return (
    <Modal title={T("Instagram 연결")} width={420} onClose={close}>
      <ul style={{ margin: "0 0 16px", paddingLeft: 18, fontSize: 13, color: "var(--muted)", lineHeight: 1.7 }}>
        {HELP.map((h) => <li key={h}>{T(h)}</li>)}
      </ul>
      <button className="btn acc" style={{ width: "100%", padding: "13px 16px", fontSize: 15, fontWeight: 700 }} disabled={busy} onClick={go}>
        {busy ? T("이동 중…") : T("연결하기")}
      </button>
      {err && <div style={{ fontSize: 12.5, color: "var(--critical)", marginTop: 8 }}>{err}</div>}
    </Modal>
  );
}
