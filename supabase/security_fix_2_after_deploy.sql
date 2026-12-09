-- 보안 수정 2단계 — 반드시 "코드 반영(PR 머지·배포) 후"에 실행.
-- 먼저 실행하면 브랜드 화면에서 크리에이터 이름이 사라짐.
-- 브랜드 계정이 크리에이터 표 전체(계좌·주소 포함)를 읽던 권한을 제거. 브랜드는 creators_directory만 사용.
drop policy if exists creators_brand_directory on creators;
notify pgrst, 'reload schema';
