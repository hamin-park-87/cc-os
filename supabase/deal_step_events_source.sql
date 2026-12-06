-- 단계 이력(deal_step_events)에 "어떻게 바뀌었는지" 기록 칸 추가.
-- 예) "auto:invoice_upload (3→6)" = 청구서 업로드로 3→6 자동 이동, "manual (2→4)" = 관리자 수동 변경.
-- 기존 기록은 비어 있는 채로 유지. 재실행 안전.
alter table public.deal_step_events add column if not exists source text;
