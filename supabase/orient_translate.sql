-- 오리엔시트 문구 자동 번역(한국어↔일본어) 칸 — 2026-12 정비 2차 작업 1
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다. 기존 데이터는 바꾸지 않습니다. (drop·delete 없음)
--
-- 하는 일: orient_sheets 표에 번역본을 담는 칸을 추가합니다.
--   src_lang       원문 언어 (ko / ja / other)
--   title_ko, title_ja, description_ko, description_ja   언어별 제목·문구 (원문 언어 쪽은 원문 그대로)
--   tr_status      번역 상태 (done / failed)
--   tr_at          번역한 시각
-- 번역은 서버(/api/orient/translate)가 AI로 만들어 저장합니다. 권한(정책)은 바꾸지 않습니다.
--   (읽기: 로그인 사용자 · 쓰기: 관리자 전체, 브랜드는 자기 브랜드만 — 지금 그대로)
--
-- 실행 전에도 사이트는 정상 동작합니다. (번역 칸이 없으면 원문만 표시)
-- 실행 후: 오리엔시트 화면(관리자) 위 「既存分を翻訳 / 기존 등록분 번역」 버튼을 한 번 눌러 기존 등록분을 번역합니다.

alter table public.orient_sheets add column if not exists src_lang       text;
alter table public.orient_sheets add column if not exists title_ko       text;
alter table public.orient_sheets add column if not exists title_ja       text;
alter table public.orient_sheets add column if not exists description_ko text;
alter table public.orient_sheets add column if not exists description_ja text;
alter table public.orient_sheets add column if not exists tr_status      text;
alter table public.orient_sheets add column if not exists tr_at          timestamptz;

notify pgrst, 'reload schema';
