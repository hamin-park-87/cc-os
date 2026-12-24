import type { SupabaseClient } from "@supabase/supabase-js";
import { IgApiError, refreshToken, fetchProfile } from "@/lib/ingest/meta";
import { scrubTokens } from "./rules";

// IG 연결 상태 관리 (자동 연장 · 끊김/일시 오류 구분 · 연속 실패 횟수).
// 상태: active / expiring(만료 14일 이내인데 연장 실패) / disconnected(토큰 무효) / error(일시 오류) / expired·revoked(옛 값)
// SQL(ig_insights_v2.sql) 실행 전이어도 고장 나지 않도록, 새 칸·새 상태 저장이 실패하면 옛 방식으로 다시 저장한다.

export type ErrKind = "token_invalid" | "permission" | "rate_limit" | "network" | "unknown";

const DAY = 86400000;
export const REFRESH_WITHIN_DAYS = 20; // 만료까지 20일 이내면 연장
export const EXPIRING_DAYS = 14;       // 14일 이내인데 연장 실패 → expiring
export const ALERT_FAIL_DAYS = 3;      // 일시 오류 3일 연속 → 운영진 알림

// 오류 분류: OAuthException 190 계열만 "토큰 무효(끊김)". 나머지는 일시 오류.
export function classifyError(e: unknown): ErrKind {
  if (e instanceof IgApiError) {
    if (e.code === 190 || e.code === 102 || e.code === 463 || e.code === 467) return "token_invalid";
    if (e.code === 10 || e.code === 200 || (e.code != null && e.code >= 200 && e.code < 300)) return "permission";
    if (e.code === 4 || e.code === 17 || e.code === 32 || e.code === 613) return "rate_limit";
    // 메시지만 있는 경우 (예: 토큰 갱신 실패 응답)
    if (/expired|invalid.*token|session has been invalidated|validating access token/i.test(e.message)) return "token_invalid";
    return "unknown";
  }
  const msg = (e as Error)?.message ?? "";
  if (/fetch failed|ECONN|ETIMEDOUT|network|socket/i.test(msg)) return "network";
  return "unknown";
}

// last_error 저장 형식: "<kind>: <원문>" — 화면에서 kind를 사람이 읽는 문장으로 바꿔 표시
export function errText(kind: ErrKind, e: unknown): string {
  return `${kind}: ${scrubTokens(String((e as Error)?.message ?? e)).slice(0, 300)}`;
}

// 새 칸/새 상태를 먼저 시도하고, 실패하면(SQL 실행 전) 옛 칸만으로 저장
async function patchAccount(admin: SupabaseClient, creatorId: string, full: Record<string, unknown>, legacy: Record<string, unknown>) {
  const { error } = await admin.from("ig_accounts").update(full).eq("creator_id", creatorId);
  if (!error) return;
  if (Object.keys(legacy).length) await admin.from("ig_accounts").update(legacy).eq("creator_id", creatorId);
}

type AcctRow = { creator_id: string; token?: string | null; status?: string | null; expires_at?: string | null; linked_at?: string | null; fail_count?: number | null; last_error_at?: string | null };

// 성공: active 복귀 + 실패 기록 초기화
export async function recordSuccess(admin: SupabaseClient, creatorId: string, extra: Record<string, unknown> = {}) {
  await patchAccount(admin, creatorId,
    { status: "active", fail_count: 0, last_error: null, last_error_at: null, ...extra },
    { status: "active", ...pickLegacy(extra) });
}

// 실패: 토큰 무효 → disconnected / 그 외 → error + 연속 실패 일수(+1은 하루 1번만)
export async function recordFailure(admin: SupabaseClient, acct: AcctRow, e: unknown): Promise<ErrKind> {
  const kind = classifyError(e);
  const now = new Date();
  const text = errText(kind, e);
  if (kind === "token_invalid") {
    await patchAccount(admin, acct.creator_id,
      { status: "disconnected", last_error: text, last_error_at: now.toISOString() },
      { status: "expired" });
    return kind;
  }
  const sameDay = acct.last_error_at && new Date(acct.last_error_at).toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const failCount = (acct.fail_count ?? 0) + (sameDay ? 0 : 1);
  // 만료 14일 이내인데 실패 중이면 expiring, 아니면 error
  const left = acct.expires_at ? new Date(acct.expires_at).getTime() - now.getTime() : Infinity;
  const status = left <= EXPIRING_DAYS * DAY ? "expiring" : "error";
  // 옛 방식에서는 일시 오류로 끊김 처리하지 않음(상태 유지)
  await patchAccount(admin, acct.creator_id,
    { status, fail_count: failCount, last_error: text, last_error_at: now.toISOString() }, {});
  return kind;
}

function pickLegacy(extra: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of ["token", "expires_at", "last_synced_at"]) if (k in extra) out[k] = extra[k];
  return out;
}

// 매일 점검 1건: 만료 20일 이내면 연장 → 그 다음 프로필 조회로 토큰 상태 확인
export async function maintainAccount(admin: SupabaseClient, acct: AcctRow): Promise<{ creatorId: string; refreshed: boolean; status: string; error?: string }> {
  const creatorId = acct.creator_id;
  let token = acct.token ?? "";
  if (!token) return { creatorId, refreshed: false, status: acct.status ?? "—", error: "토큰 없음" };
  const now = Date.now();
  const expMs = acct.expires_at ? new Date(acct.expires_at).getTime() : null;
  const linkedMs = acct.linked_at ? new Date(acct.linked_at).getTime() : 0;
  const due = (expMs == null || expMs - now <= REFRESH_WITHIN_DAYS * DAY) && now - linkedMs > DAY; // 발급 24시간 후부터 연장 가능
  let refreshed = false;
  try {
    if (due) {
      const r = await refreshToken(token);
      token = r.accessToken;
      refreshed = true;
      const expiresAt = new Date(now + r.expiresIn * 1000).toISOString();
      await patchAccount(admin, creatorId,
        { token, expires_at: expiresAt, last_refreshed_at: new Date().toISOString() },
        { token, expires_at: expiresAt });
    }
    await fetchProfile(token);
    await recordSuccess(admin, creatorId);
    return { creatorId, refreshed, status: "active" };
  } catch (e) {
    const kind = await recordFailure(admin, acct, e);
    return { creatorId, refreshed, status: kind === "token_invalid" ? "disconnected" : "error", error: errText(kind, e) };
  }
}
