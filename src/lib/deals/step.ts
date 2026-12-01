// PR 안건 진행 단계 변경 + 이력(deal_step_events) 기록 — 서버(service_role)·브라우저(관리자 세션) 공용.
// 원칙: 자동 변경은 "앞으로만". 이미 같은 단계 이상이면 아무것도 바꾸지 않음.
// 이력의 source 칸(deal_step_events_source.sql)에 수동/자동 + 계기 + (이전→이후) 를 남김.
//   예) "auto:invoice_upload (3→6)", "manual (2→4)"
// source 칸이 아직 없으면(DB 작업 전) source 없이 기록 → 기존처럼 동작.

// 단계 번호 (dashboards.tsx DEAL_STEPS_KO 와 동일 순서)
export const DEAL_STEP = { PRODUCTION: 5, INVOICE: 6, PAYMENT: 7, DONE: 8 } as const;

export type StepTrigger =
  | "invoice_upload"   // 청구서 업로드
  | "payment_register" // 의뢰사 입금 등록 / 입금일 입력
  | "draft_upload"     // 초안 업로드(파일·링크)
  | "content_url";     // 업로드 주소(콘텐츠 URL) 입력

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any;

const label = (kind: string, from: number | null, to: number) => `${kind} (${from ?? "?"}→${to})`;

// 이력 1건 기록. source 칸이 없으면 source 없이 다시 시도. 실패해도 예외를 던지지 않음.
export async function logStepEvent(sb: Sb, dealId: string, step: number, source: string, at?: string): Promise<void> {
  const base: Record<string, unknown> = { deal_id: dealId, step, ...(at ? { at } : {}) };
  try {
    const { error } = await sb.from("deal_step_events").insert({ ...base, source });
    if (!error) return;
    await sb.from("deal_step_events").insert(base);
  } catch { /* noop */ }
}

export const manualSource = (from: number | null, to: number) => label("manual", from, to);

// 자동 단계 이동(앞으로만). 실제로 바뀐 경우에만 이력 기록. 결과로 이전/이후 단계 반환.
export async function autoAdvanceStep(sb: Sb, dealId: string, target: number, trigger: StepTrigger): Promise<{ changed: boolean; from: number | null; to: number | null }> {
  try {
    const { data: cur } = await sb.from("deals").select("step").eq("id", dealId).maybeSingle();
    if (!cur) return { changed: false, from: null, to: null };
    const from = typeof cur.step === "number" ? cur.step : 0;
    if (from >= target) return { changed: false, from, to: from };
    // 조건부 업데이트: 그 사이 누가 더 뒤 단계로 옮겼으면 아무 행도 바뀌지 않음(되돌림 방지)
    const { data: upd, error } = await sb.from("deals").update({ step: target }).eq("id", dealId).lt("step", target).select("id");
    if (error || !upd?.length) return { changed: false, from, to: from };
    await logStepEvent(sb, dealId, target, label(`auto:${trigger}`, from, target));
    return { changed: true, from, to: target };
  } catch (e) {
    console.warn("[autoAdvanceStep]", (e as Error).message);
    return { changed: false, from: null, to: null };
  }
}
