// PR 안건 「見送り/드랍」 처리 — 관리자 화면(브라우저)과 정기체크 API(서버)에서 공용.
// 삭제하지 않고 dropped_at(시각)·dropped_reason(이유)만 채움. 진행 단계(step)는 그대로 둠.
// 이력: deal_sync_events 에 field="drop"(드랍) / "undrop"(되돌리기), actor=누가, at=언제, after/before=이유.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any;

export const DROP_REASON_MAX = 300;

export type DropResult =
  | { ok: true; changed: boolean; droppedAt: string | null; droppedReason: string | null; historyLogged: boolean }
  | { ok: false; error: string; needDb?: boolean };

const missing = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === "42703" || e.code === "PGRST204" || /dropped_(at|reason)/.test(e.message || ""));

export const isDropped = (d: { droppedAt?: string | null }) => !!d.droppedAt;

// drop=true: 드랍(이유 필수) / drop=false: 되돌리기(이유는 선택)
export async function applyDrop(sb: Sb, dealId: string, drop: boolean, reasonRaw: unknown, actor: string): Promise<DropResult> {
  const reason = typeof reasonRaw === "string" ? reasonRaw.trim().slice(0, DROP_REASON_MAX) : "";
  if (drop && !reason) return { ok: false, error: "드랍하려면 이유(dropReason)가 필요합니다" };

  const { data: cur, error: findErr } = await sb.from("deals").select("id, dropped_at, dropped_reason").eq("id", dealId).maybeSingle();
  if (findErr) return missing(findErr) ? { ok: false, needDb: true, error: "DB 작업 필요: supabase/deal_drop.sql" } : { ok: false, error: findErr.message };
  if (!cur) return { ok: false, error: "안건을 찾을 수 없음" };

  const isDroppedNow = !!cur.dropped_at;
  if (drop === isDroppedNow) {
    // 이미 원하는 상태 — 바꾸지 않음
    return { ok: true, changed: false, droppedAt: cur.dropped_at, droppedReason: cur.dropped_reason, historyLogged: true };
  }

  const patch = drop ? { dropped_at: new Date().toISOString(), dropped_reason: reason } : { dropped_at: null, dropped_reason: null };
  // 조건부 저장: 그 사이 다른 사람이 바꿨으면 반영하지 않음
  let q = sb.from("deals").update(patch).eq("id", dealId);
  q = drop ? q.is("dropped_at", null) : q.not("dropped_at", "is", null);
  const { data: upd, error } = await q.select("id");
  if (error) return missing(error) ? { ok: false, needDb: true, error: "DB 작업 필요: supabase/deal_drop.sql" } : { ok: false, error: "저장 실패: " + error.message };
  if (!upd?.length) return { ok: false, error: "그 사이 상태가 바뀌어 반영하지 않음 — 다시 조회 후 시도" };

  let historyLogged = true;
  try {
    const { error: logErr } = await sb.from("deal_sync_events").insert(drop
      ? { deal_id: dealId, actor, field: "drop", before: null, after: reason }
      : { deal_id: dealId, actor, field: "undrop", before: cur.dropped_reason ?? null, after: reason || null });
    if (logErr) { console.warn("[deal_sync_events]", logErr.message); historyLogged = false; }
  } catch { historyLogged = false; }

  return { ok: true, changed: true, droppedAt: patch.dropped_at, droppedReason: patch.dropped_reason, historyLogged };
}
