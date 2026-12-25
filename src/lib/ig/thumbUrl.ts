// 인스타 썸네일 주소 판별 (서버·화면 공용). 인스타 이미지 주소에는 만료 시각(oe=16진수 초)이 들어 있음
/** 인스타·메타 이미지 서버의 https 주소만 내려받음 (다른 주소로 서버가 접속하지 않게) */
export function isIgImage(url?: string | null): url is string {
  try { const u = new URL(url ?? ""); return u.protocol === "https:" && !u.port && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i.test(u.hostname); } catch { return false; }
}
export function thumbExpired(url: string, now = Date.now()): boolean {
  const m = url.match(/[?&]oe=([0-9a-f]{8})(?:&|$)/i);
  return !!m && parseInt(m[1], 16) * 1000 <= now;
}
