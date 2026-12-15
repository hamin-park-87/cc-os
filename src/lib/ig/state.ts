import crypto from "crypto";

// OAuth state 서명 (creatorId + 연결을 시작한 로그인 사용자 바인딩 + 위변조/재사용 방지). IG_APP_SECRET로 HMAC.
// 형식: base64url("<creatorId>.<userId>.<ts>").<sig>
const secret = () => process.env.IG_APP_SECRET ?? process.env.META_APP_SECRET ?? "dev-secret";

export function signState(creatorId: string, userId: string): string {
  const payload = `${creatorId}.${userId}.${Date.now()}`;
  const sig = crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
  return `${Buffer.from(payload).toString("base64url")}.${sig}`;
}

export function verifyState(state: string): { creatorId: string; userId: string } | null {
  try {
    const [b64, sig] = state.split(".");
    if (!b64 || !sig) return null;
    const payload = Buffer.from(b64, "base64url").toString();
    const expect = crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
    if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
    const parts = payload.split(".");
    if (parts.length !== 3) return null; // 옛 형식(로그인 확인 없음) state는 거부
    const [creatorId, userId, tsStr] = parts;
    if (!creatorId || !userId) return null;
    if (Date.now() - Number(tsStr) > 1000 * 60 * 15) return null; // 15분 유효
    return { creatorId, userId };
  } catch { return null; }
}
