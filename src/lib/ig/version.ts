// 인스타(메타) API 버전 — 이 파일 한 곳에서만 정함 (매일 수집·스토리·공개 조회·ah!channel 모두 이 값을 씀).
// 문제가 생기면 Vercel 환경변수 IG_API_VERSION 에 예전 버전(예: v25.0)을 넣고 다시 배포하면 되돌아감.
// 버전 종료일: v21.0 2027-01-21 · v22.0 2027-05-20 · v23.0 2027-10-08 · v24.0 2028-02-18 · v25.0 2028-07-29 (메타 공식 문서, 2026-12-24 확인)
const DEFAULT = "v26.0";
export function igApiVersion(): string {
  const v = process.env.IG_API_VERSION?.trim() ?? "";
  return /^v\d{2,3}\.\d$/.test(v) ? v : DEFAULT; // 잘못 적은 값이면 기본 버전
}
