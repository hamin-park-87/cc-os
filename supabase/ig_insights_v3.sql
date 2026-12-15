-- Instagram 인사이트 수집 주기 변경 · 지표 추가 · 과거분 채우기 · 스크린샷 예비 수단 (PR②)
-- Supabase → SQL Editor에 전체를 붙여 넣고 1회 실행. 다시 실행해도 안전(if not exists). 기존 데이터는 바꾸지 않음(삭제 없음).
-- 실행 전에도 사이트는 동작함(새 칸을 못 쓰면 기존 칸만으로 저장/표시).

-- ① 연결 계정: CC당 1개 규칙(upsert용) + 수집 진행 기록
do $$ begin
  if not exists (select 1 from public.ig_accounts group by creator_id having count(*) > 1) then
    create unique index if not exists ig_accounts_creator_uidx on public.ig_accounts (creator_id);
  else
    raise notice 'ig_accounts에 같은 CC 연결이 2개 이상 있어 고유 규칙을 만들지 않았습니다. 운영진 확인 필요.';
  end if;
end $$;
alter table public.ig_accounts add column if not exists backfill_done_at   timestamptz; -- 과거분(계약일 이후) 채우기 완료 시각. 비어 있으면 자동 작업이 채움
alter table public.ig_accounts add column if not exists last_periodic_at   timestamptz; -- 마지막 정기 수집(1일·16일) 완료 시각
alter table public.ig_accounts add column if not exists last_account_month text;        -- 마지막으로 계정 지표를 받은 달 (YYYY-MM)
alter table public.ig_accounts add column if not exists audience_error     text;        -- 팔로워 구성 수집 실패 원인 (성공하면 비움)
alter table public.ig_accounts add column if not exists audience_error_at  timestamptz;

-- ② 게시물 지표: 수집 시점 구분 + 새 지표
--    milestone: 'd7' / 'd30' / 'periodic' (기존 행은 비워 둠)
--    source: 'manual'(스크린샷 보고 운영진이 입력) / 비어 있으면 자동 수집
alter table public.content_metric_snapshots add column if not exists milestone      text;
alter table public.content_metric_snapshots add column if not exists source         text;
alter table public.content_metric_snapshots add column if not exists reposts        int;
alter table public.content_metric_snapshots add column if not exists skip_rate      numeric; -- 릴스 건너뛴 비율(%)
alter table public.content_metric_snapshots add column if not exists profile_visits int;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'cms_milestone_chk') then
    alter table public.content_metric_snapshots add constraint cms_milestone_chk check (milestone is null or milestone in ('d7','d30','periodic'));
  end if;
end $$;
-- D+7 / D+30 은 게시물당 1행만
create unique index if not exists cms_content_milestone_uidx on public.content_metric_snapshots (content_id, milestone) where milestone in ('d7','d30');

-- ③ 계정 지표(매월 1일, 지난달) — creator_account_snapshots 확장. 그 달 1일 날짜 행에 저장.
alter table public.creator_account_snapshots add column if not exists metrics_month       text;  -- 'YYYY-MM'
alter table public.creator_account_snapshots add column if not exists reach_followers     int;
alter table public.creator_account_snapshots add column if not exists reach_non_followers int;
alter table public.creator_account_snapshots add column if not exists accounts_engaged    int;
alter table public.creator_account_snapshots add column if not exists total_interactions  int;
alter table public.creator_account_snapshots add column if not exists follows             int;
alter table public.creator_account_snapshots add column if not exists unfollows           int;
alter table public.creator_account_snapshots add column if not exists profile_links_taps  int;
alter table public.creator_account_snapshots add column if not exists account_raw         jsonb; -- 원본 응답(재해석용)

-- ④ 스크린샷 예비 수단: 연결 안 된 CC의 전략 PR 게시물 D+7에 1회 요청
--    status: requested(요청 중) / uploaded(업로드됨, 운영진 입력 대기) / entered(입력 완료) / skipped(건너뜀) / expired(21일 지나 자동 종료)
create table if not exists public.content_insight_requests (
  content_id   uuid primary key references public.contents on delete cascade,
  creator_id   uuid not null references public.creators on delete cascade,
  requested_at timestamptz not null default now(),
  due_until    date not null,              -- 이날까지만 크리에이터 화면에 표시 (게시 후 21일째)
  status       text not null default 'requested' check (status in ('requested','uploaded','entered','skipped','expired')),
  image_path   text,                       -- 비공개 보관함(insight-shots) 안의 경로
  uploaded_at  timestamptz,
  entered_at   timestamptz,
  entered_by   uuid
);
create index if not exists cir_creator_idx on public.content_insight_requests (creator_id, status);
alter table public.content_insight_requests enable row level security;
drop policy if exists cir_admin on public.content_insight_requests;
create policy cir_admin on public.content_insight_requests for all using (is_admin()) with check (is_admin());
drop policy if exists cir_self on public.content_insight_requests;
create policy cir_self on public.content_insight_requests for select using (creator_id = my_creator_id()); -- 본인 요청만 보기(쓰기는 서버 경유)

-- 비공개 이미지 보관함 (서버만 올리고, 운영진은 서버가 만든 임시 주소로 봄)
insert into storage.buckets (id, name, public) values ('insight-shots', 'insight-shots', false)
on conflict (id) do nothing;

-- ⑤ 정기체크 조회 함수에 '스크린샷 입력 대기' 추가 (나머지는 PR①과 동일)
create or replace function public.ccos_ig_alerts() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select jsonb_build_object('kind', '끊김', 'cc', c.code, 'name', c.name, 'handle', c.handle,
             'since', a.last_error_at, 'error', a.last_error) as x
      from public.ig_accounts a join public.creators c on c.id = a.creator_id
     where a.status::text in ('disconnected', 'expired', 'revoked')
    union all
    select jsonb_build_object('kind', '3일 연속 오류', 'cc', c.code, 'name', c.name, 'days', a.fail_count,
             'error', a.last_error, 'at', a.last_error_at)
      from public.ig_accounts a join public.creators c on c.id = a.creator_id
     where a.status::text in ('error', 'expiring') and a.fail_count >= 3
    union all
    select jsonb_build_object('kind', '곧 만료(연장 실패)', 'cc', c.code, 'name', c.name, 'expires_at', a.expires_at, 'error', a.last_error)
      from public.ig_accounts a join public.creators c on c.id = a.creator_id
     where a.status::text = 'expiring'
    union all
    select jsonb_build_object('kind', '계정명 불일치', 'cc', c.code, 'name', c.name,
             'registered', r.registered_handle, 'tried', '@' || r.ig_username, 'at', r.created_at)
      from public.ig_link_requests r join public.creators c on c.id = r.creator_id
    union all
    select jsonb_build_object('kind', '스크린샷 입력 대기', 'cc', c.code, 'name', c.name, 'content_id', q.content_id, 'at', q.uploaded_at)
      from public.content_insight_requests q join public.creators c on c.id = q.creator_id
     where q.status = 'uploaded'
  ) s;
$$;
revoke all on function public.ccos_ig_alerts() from public, anon, authenticated;

notify pgrst, 'reload schema';
