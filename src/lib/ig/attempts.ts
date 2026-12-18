import type { SupabaseClient } from "@supabase/supabase-js";

// IG 연결 시도 기록 (운영진 「連携状態」에서 누가 어디서 막혔는지 보기용).
// 테이블: ig_connect_attempts (supabase/ig_connect_attempts.sql). SQL 실행 전에는 조용히 건너뜀 — 연결 자체에는 영향 없음.

// 연결 결과(복귀 주소 ?ig=…)와 같은 이름을 씀
export type IgResult =
  | "connected" | "pending" | "mismatch"   // 성공·보류
  | "denied"      // 사용자가 취소
  | "tester"      // 테스터 초대 미승인 (開発者の役割が不十分 / insufficient developer role)
  | "not_pro"     // 프로 계정(크리에이터/비즈니스)이 아님
  | "forbidden" | "invalid" | "failed";

// 오류 원문 → 원인 분류
export function classifyIgError(text: string): "tester" | "not_pro" | "denied" | null {
  const s = text.toLowerCase();
  if (/developer role|insufficient.*role|not.*tester|tester|開発者の役割|役割が不十分|开发者/.test(s)) return "tester";
  if (/professional|business account|creator account|not.*business|personal account|プロアカウント|ビジネスアカウント/.test(s)) return "not_pro";
  if (/user_denied|access_denied|user denied|cancel/.test(s)) return "denied";
  return null;
}

// 접속 기기 (User-Agent로 대략 구분: iPhone/Android/PC + 앱 안 브라우저)
export function deviceOf(ua: string): string {
  const os = /iPhone|iPad|iPod/i.test(ua) ? "iPhone" : /Android/i.test(ua) ? "Android" : "PC";
  const app = /\bLine\//i.test(ua) ? "LINE" : /Slack/i.test(ua) ? "Slack" : /Instagram/i.test(ua) ? "Instagram"
    : /FBAN|FBAV/i.test(ua) ? "Facebook" : /KAKAOTALK/i.test(ua) ? "KakaoTalk" : "";
  return app ? `${os}·${app}` : os;
}

export async function recordStart(admin: SupabaseClient, p: { creatorId: string; userId: string; device: string; messaging: boolean }) {
  try {
    const { error } = await admin.from("ig_connect_attempts").insert({
      creator_id: p.creatorId, started_by: p.userId, device: p.device, messaging: p.messaging,
    });
    if (error) console.warn("[ig/attempts] 시작 기록 건너뜀:", error.message);
  } catch (e) { console.warn("[ig/attempts]", (e as Error).message); }
}

// 결과 기록: 30분 안에 시작한 미완료 시도가 있으면 그 줄에 결과를 적고, 없으면 새 줄로 남김
export async function recordResult(admin: SupabaseClient, creatorId: string, result: IgResult, detail?: string) {
  try {
    const since = new Date(Date.now() - 30 * 60000).toISOString();
    const row = { result, detail: detail ? detail.slice(0, 500) : null, finished_at: new Date().toISOString() };
    const { data, error } = await admin.from("ig_connect_attempts").select("id")
      .eq("creator_id", creatorId).is("finished_at", null).gte("started_at", since)
      .order("started_at", { ascending: false }).limit(1);
    if (error) { console.warn("[ig/attempts] 결과 기록 건너뜀:", error.message); return; }
    if (data?.length) await admin.from("ig_connect_attempts").update(row).eq("id", data[0].id);
    else await admin.from("ig_connect_attempts").insert({ creator_id: creatorId, ...row });
  } catch (e) { console.warn("[ig/attempts]", (e as Error).message); }
}
