// 외부 PR 정기체크(Claude 예약 작업) ↔ cc-os PR 안건 동기화 — 서버 전용.
// 인증: 요청 헤더 x-sync-secret === DEALS_SYNC_SECRET (주소에 넣지 않음).
// 바꿀 수 있는 것: SYNC_FIELDS 의 칸 + 진행 단계(step). 금액·삭제·개인정보는 손대지 않음.
// DB 작업(supabase/deals_sync.sql) 전이면 "DB 작업 필요"로 응답하고 사이트의 다른 기능에는 영향 없음.
import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any;

export const SYNC_ACTOR = "정기체크";
export const STEP_NAMES = ["인입", "매니저 검토", "크리에이터 협의", "의뢰사 전달", "계약 성사", "제작·업로드", "청구서 발행", "입금 확인", "CC 입금 완료"];
export const MAX_STEP = STEP_NAMES.length - 1; // 8

// ── 인증 ─────────────────────────────────────────
// 통과하면 null, 아니면 거절 응답을 돌려줌.
export function checkSyncAuth(req: NextRequest): NextResponse | null {
  const secret = process.env.DEALS_SYNC_SECRET;
  if (!secret) return NextResponse.json({ error: "server not configured (DEALS_SYNC_SECRET)" }, { status: 503 });
  const given = req.headers.get("x-sync-secret") || "";
  const a = Buffer.from(given), b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return null;
}

// DB 관리자 연결 (키가 없으면 null)
export function syncDb(): Sb | null {
  try { return getAdminClient(); } catch { return null; }
}
export const noDbResponse = () => NextResponse.json({ error: "server not configured (SUPABASE_SERVICE_ROLE_KEY)" }, { status: 503 });

// 새 칸이 아직 없을 때(SQL 실행 전) 나는 오류인지
export function isMissingSchema(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42703" || err.code === "42P01" || err.code === "PGRST204" || err.code === "PGRST205"
    || /column .* does not exist|relation .* does not exist|could not find/i.test(err.message || "");
}
export const needDbResponse = () =>
  NextResponse.json({ error: "DB 작업 필요: supabase/deals_sync.sql 을 Supabase SQL Editor에서 실행해 주세요." }, { status: 503 });

// ── 바꿀 수 있는 칸 ───────────────────────────────
const BALL: Record<string, string> = {
  us: "us", "우리": "us", creator: "creator", "크리에이터": "creator",
  client: "client", "의뢰사": "client", accounting: "accounting", "경리": "accounting",
};
export const BALL_LABEL: Record<string, string> = { us: "우리", creator: "크리에이터", client: "의뢰사", accounting: "경리" };

type Parsed = { ok: true; value: string | boolean | null } | { ok: false; error: string };
const text = (max: number) => (v: unknown): Parsed => {
  if (v == null || v === "") return { ok: true, value: null };
  if (typeof v !== "string") return { ok: false, error: "문자열이어야 함" };
  const t = v.trim();
  return { ok: true, value: t ? t.slice(0, max) : null };
};
const date = (v: unknown): Parsed => {
  if (v == null || v === "") return { ok: true, value: null };
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) return { ok: false, error: "YYYY-MM-DD 형식이어야 함" };
  return { ok: true, value: v };
};
const timestamp = (v: unknown): Parsed => {
  if (v == null || v === "") return { ok: true, value: null };
  if (typeof v !== "string" || isNaN(Date.parse(v))) return { ok: false, error: "날짜·시각(ISO 형식)이어야 함" };
  return { ok: true, value: new Date(v).toISOString() };
};
const url = (v: unknown): Parsed => {
  if (v == null || v === "") return { ok: true, value: null };
  if (typeof v !== "string" || !/^https:\/\/\S+$/.test(v.trim())) return { ok: false, error: "https:// 로 시작하는 주소여야 함" };
  return { ok: true, value: v.trim().slice(0, 1000) };
};
const bool = (v: unknown): Parsed => {
  if (typeof v === "boolean") return { ok: true, value: v };
  if (v === "true" || v === "false") return { ok: true, value: v === "true" };
  return { ok: false, error: "true 또는 false 여야 함" };
};
const ball = (v: unknown): Parsed => {
  if (v == null || v === "") return { ok: true, value: null };
  const code = typeof v === "string" ? BALL[v.trim()] ?? BALL[v.trim().toLowerCase()] : undefined;
  return code ? { ok: true, value: code } : { ok: false, error: "us/creator/client/accounting (우리/크리에이터/의뢰사/경리) 중 하나여야 함" };
};

// 요청 키(camelCase) → DB 칸 + 검사 함수
export const SYNC_FIELDS: Record<string, { col: string; parse: (v: unknown) => Parsed }> = {
  nextAction:       { col: "next_action",        parse: text(500) },
  nextActionDue:    { col: "next_action_due",    parse: date },
  ballHolder:       { col: "ball_holder",        parse: ball },
  lastActivityAt:   { col: "last_activity_at",   parse: timestamp },
  gmailThreadUrl:   { col: "gmail_thread_url",   parse: url },
  slackThreadUrl:   { col: "slack_thread_url",   parse: url },
  needsCheck:       { col: "needs_check",        parse: bool },
  needsCheckReason: { col: "needs_check_reason", parse: text(1000) },
};
export const SYNC_COLS = Object.values(SYNC_FIELDS).map((f) => f.col);

export const prNo = (seq: unknown) => (typeof seq === "number" && seq > 0 ? "PR-" + String(seq).padStart(3, "0") : "");

// "PR-012" / "12" / 12 → 12
export function parsePrNo(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  if (typeof v !== "string") return null;
  const m = v.trim().match(/^(?:PR-?)?0*(\d+)$/i);
  return m ? Number(m[1]) : null;
}

// 단계 값 검사 (0~8 정수)
export function parseStep(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_STEP ? n : null;
}

// 변경 이력 기록 (실패해도 갱신 자체는 유지)
export async function logSyncEvents(sb: Sb, rows: { deal_id: string; field: string; before: string | null; after: string | null }[]): Promise<boolean> {
  if (!rows.length) return true;
  try {
    const { error } = await sb.from("deal_sync_events").insert(rows.map((r) => ({ ...r, actor: SYNC_ACTOR })));
    if (error) { console.warn("[deal_sync_events]", error.message); return false; }
    return true;
  } catch { return false; }
}

export const asText = (v: unknown): string | null => (v == null ? null : String(v));
