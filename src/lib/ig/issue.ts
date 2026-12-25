import type { Creator } from "@/lib/types";
import { isContractEnded } from "@/lib/creatorState";

// 조치가 필요한 인스타 연동 (요청서 ⑩-B-3). 대시보드 「연동 이슈」 숫자와 리스크 목록이 이 기준 하나를 같이 씀.
//  lost: 끊김(옛 값 expired·revoked 포함) · expiring: 만료 임박(자동 연장 실패) · failing: 3일 이상 이어진 오류. 계약이 끝난 CC는 뺌
export type IgIssue = "lost" | "expiring" | "failing";
const FAIL_DAYS = 3;
export function igIssue(c: Pick<Creator, "ig" | "contractState">): IgIssue | null {
  if (!c.ig || isContractEnded(c)) return null;
  const { status, failCount } = c.ig;
  if (status === "disconnected" || status === "expired" || status === "revoked") return "lost";
  if (status === "expiring") return "expiring";
  return status === "error" && (failCount ?? 0) >= FAIL_DAYS ? "failing" : null;
}
