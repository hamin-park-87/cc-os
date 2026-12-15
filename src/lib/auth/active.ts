import { getAdminClient } from "@/lib/supabase/admin";

// 비활성화(퇴사·계약 종료)된 계정인지 확인. 서버 API의 로그인 확인 직후에 호출.
// 이미 로그인된 세션(토큰이 아직 살아 있음)도 다음 요청부터 막기 위해, 매 요청마다 profiles.status를 봄.
export async function isDisabledUser(userId: string): Promise<boolean> {
  try {
    const { data } = await getAdminClient().from("profiles").select("status").eq("id", userId).maybeSingle();
    return data?.status === "disabled";
  } catch { return false; }
}
export const DISABLED_MSG = "비활성화된 계정입니다";
