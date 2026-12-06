-- 외부 PR 정기체크(Claude 예약 작업)가 PR 안건을 읽고 갱신하기 위한 칸 + 변경 이력 표.
-- 기존 데이터는 바꾸지 않음. 여러 번 실행해도 안전(if not exists).
-- 실행 위치: Supabase → SQL Editor → 이 파일 내용을 붙여 넣고 Run.

-- 1) 안건(deals)에 칸 추가
alter table public.deals add column if not exists next_action        text;         -- 다음 할 일
alter table public.deals add column if not exists next_action_due    date;         -- 다음 할 일 기한
alter table public.deals add column if not exists ball_holder        text;         -- 지금 누구 차례: us(우리) / creator(크리에이터) / client(의뢰사) / accounting(경리)
alter table public.deals add column if not exists last_activity_at   timestamptz;  -- 마지막 활동 시각
alter table public.deals add column if not exists gmail_thread_url   text;         -- 메일 대화 주소(Gmail 링크)
alter table public.deals add column if not exists slack_thread_url   text;         -- 창구 스레드 주소(슬랙 링크)
alter table public.deals add column if not exists needs_check        boolean not null default false; -- 확인 필요 표시
alter table public.deals add column if not exists needs_check_reason text;         -- 확인 필요 이유
alter table public.deals add column if not exists brand              text;         -- 대상 브랜드(신규 등록 시)

-- 같은 메일 대화로 중복 등록되는 것을 빠르게 찾기 위한 색인
create index if not exists deals_gmail_thread_url_idx on public.deals (gmail_thread_url) where gmail_thread_url is not null;

-- 2) 단계 외 항목 변경 이력 (단계 변경은 기존 deal_step_events 에 기록)
create table if not exists public.deal_sync_events (
  id       uuid primary key default gen_random_uuid(),
  deal_id  uuid not null references public.deals(id) on delete cascade,
  at       timestamptz not null default now(),   -- 언제
  actor    text not null default '정기체크',       -- 누가
  field    text not null,                        -- 무엇을 (칸 이름, 신규 등록은 'created')
  before   text,                                 -- 이전 값
  after    text                                  -- 이후 값
);
create index if not exists deal_sync_events_idx on public.deal_sync_events (deal_id, at);
alter table public.deal_sync_events enable row level security;
drop policy if exists deal_sync_events_admin on public.deal_sync_events;
create policy deal_sync_events_admin on public.deal_sync_events for all using (is_admin()) with check (is_admin());
