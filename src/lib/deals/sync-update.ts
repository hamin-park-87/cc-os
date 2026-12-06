// 정기체크 갱신 1건 처리 (/api/deals/sync POST 에서 사용)
// 허용 칸(SYNC_FIELDS)과 단계만 바꿈. 단계는 앞으로만, 뒤로는 이유 필수. 그 외 항목은 무시하고 ignored 로 알려줌.
import { logStepEvent } from "@/lib/deals/step";
import { applyDrop } from "@/lib/deals/drop";
import { isMissingSchema, SYNC_FIELDS, SYNC_COLS, STEP_NAMES, prNo, parsePrNo, parseStep, logSyncEvents, asText, SYNC_ACTOR } from "@/lib/deals/sync";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function applyOne(sb: any, u: any) {
  const key = { id: typeof u?.id === "string" ? u.id : undefined, prNo: u?.prNo ?? undefined };
  if (!u || typeof u !== "object") return { ...key, ok: false, error: "항목 형식이 잘못됨" };

  // 대상 찾기 (id 우선, 없으면 PR 번호)
  const seq = parsePrNo(u.prNo);
  if (!key.id && !seq) return { ...key, ok: false, error: "id 또는 prNo 가 필요합니다" };
  let q = sb.from("deals").select(["id", "pr_seq", "step", ...SYNC_COLS].join(", "));
  q = key.id ? q.eq("id", key.id) : q.eq("pr_seq", seq);
  const { data: cur, error: findErr } = await q.maybeSingle();
  if (findErr) {
    if (isMissingSchema(findErr)) return { ...key, ok: false, needDb: true, error: "DB 작업 필요" };
    // id 형식이 잘못된 경우(uuid 아님)도 "없는 안건"으로 처리
    return { ...key, ok: false, error: "안건을 찾을 수 없음" };
  }
  if (!cur) return { ...key, ok: false, error: "안건을 찾을 수 없음" };

  const ignored: string[] = [];
  const errors: Record<string, string> = {};
  const patch: Record<string, unknown> = {};
  const history: { deal_id: string; field: string; before: string | null; after: string | null }[] = [];

  for (const [k, v] of Object.entries(u)) {
    if (k === "id" || k === "prNo" || k === "step" || k === "stepBackReason" || k === "drop" || k === "dropReason") continue;
    const def = SYNC_FIELDS[k];
    if (!def) { ignored.push(k); continue; } // 금액·삭제·개인정보 등 허용 안 된 항목은 무시
    const p = def.parse(v);
    if (!p.ok) { errors[k] = p.error; continue; }
    const before = cur[def.col];
    const same = def.col === "last_activity_at" && before && p.value
      ? new Date(before).getTime() === new Date(p.value as string).getTime()
      : (before ?? null) === p.value;
    if (same) continue;
    patch[def.col] = p.value;
    history.push({ deal_id: cur.id, field: def.col, before: asText(before), after: asText(p.value) });
  }

  // 일반 칸 저장
  const changed: string[] = [];
  if (Object.keys(patch).length) {
    const { error } = await sb.from("deals").update(patch).eq("id", cur.id);
    if (error) return { id: cur.id, prNo: prNo(cur.pr_seq), ok: false, error: "저장 실패: " + error.message, ignored };
    changed.push(...Object.keys(patch));
    const logged = await logSyncEvents(sb, history);
    if (!logged) errors._history = "이력 기록 실패(갱신은 반영됨)";
  }

  // 단계: 기본은 앞으로만. 뒤로 돌릴 때는 stepBackReason 필수.
  let step: { from: number; to: number } | undefined;
  if (u.step !== undefined) {
    const to = parseStep(u.step);
    const from = typeof cur.step === "number" ? cur.step : 0;
    const reason = typeof u.stepBackReason === "string" ? u.stepBackReason.trim().slice(0, 500) : "";
    if (to === null) errors.step = `0~${STEP_NAMES.length - 1} 사이 정수여야 함`;
    else if (to < from && !reason) errors.step = "단계를 뒤로 돌리려면 stepBackReason(이유)이 필요합니다";
    else if (to !== from) {
      // 조건부 저장: 그 사이 다른 사람이 단계를 바꿨으면 반영하지 않음
      const { data: upd, error } = await sb.from("deals").update({ step: to }).eq("id", cur.id).eq("step", from).select("id");
      if (error) errors.step = "저장 실패: " + error.message;
      else if (!upd?.length) errors.step = "그 사이 단계가 바뀌어 반영하지 않음 — 다시 조회 후 시도";
      else {
        const src = to > from ? `sync:${SYNC_ACTOR} (${from}→${to})` : `sync:${SYNC_ACTOR}:back (${from}→${to}) 이유: ${reason}`;
        await logStepEvent(sb, cur.id, to, src);
        step = { from, to };
        changed.push("step");
      }
    }
  }

  // 見送り/드랍: drop=true(이유 dropReason 필수) / drop=false(되돌리기, 이유는 선택). 단계는 그대로 둠.
  let dropped: { dropped: boolean; droppedAt: string | null; droppedReason: string | null } | undefined;
  if (u.drop !== undefined) {
    const flag = u.drop === true || u.drop === "true" ? true : u.drop === false || u.drop === "false" ? false : null;
    if (flag === null) errors.drop = "true(드랍) 또는 false(되돌리기) 여야 함";
    else {
      const r = await applyDrop(sb, cur.id, flag, u.dropReason, SYNC_ACTOR);
      if (!r.ok) errors.drop = r.error; // SQL 실행 전이면 "DB 작업 필요" 로 알려줌(다른 칸 갱신은 유지)
      else {
        dropped = { dropped: !!r.droppedAt, droppedAt: r.droppedAt, droppedReason: r.droppedReason };
        if (r.changed) changed.push(flag ? "drop" : "undrop");
        if (!r.historyLogged) errors._history = "이력 기록 실패(갱신은 반영됨)";
      }
    }
  } else if (u.dropReason !== undefined) {
    ignored.push("dropReason"); // drop 없이 이유만 온 경우
  }

  const hasErr = Object.keys(errors).some((k) => k !== "_history");
  return {
    id: cur.id, prNo: prNo(cur.pr_seq), ok: !hasErr, changed,
    ...(step ? { step } : {}),
    ...(dropped ? dropped : {}),
    ...(ignored.length ? { ignored } : {}),
    ...(Object.keys(errors).length ? { errors } : {}),
  };
}
