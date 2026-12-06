-- PR 안건 「見送り/드랍」: 삭제하지 않고 종료 처리하기 위한 칸.
-- 드랍 시각(dropped_at)이 비어 있으면 진행 중, 값이 있으면 드랍. 진행 단계(step)는 그대로 둠(어느 단계에서 드랍됐는지 남김).
-- 기존 데이터는 바꾸지 않음. 여러 번 실행해도 안전(if not exists).
-- 먼저 supabase/deals_sync.sql 이 실행되어 있어야 함(이력 표 deal_sync_events).
-- 실행 위치: Supabase → SQL Editor → 이 파일 내용을 붙여 넣고 Run.

alter table public.deals add column if not exists dropped_at     timestamptz; -- 드랍 시각 (비어 있으면 진행 중)
alter table public.deals add column if not exists dropped_reason text;        -- 드랍 이유

-- 진행 중 안건만 빠르게 고르기 위한 색인
create index if not exists deals_active_idx on public.deals (pr_seq) where dropped_at is null;
