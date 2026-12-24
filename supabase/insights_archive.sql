-- 인사이트 과거 데이터 + 아카이빙 (요청서 ⑨) — 표·칸·함수 추가만. 기존 데이터는 바꾸지 않음. DROP/DELETE 없음. 다시 실행해도 안전.
-- 전제: ig_insights_v3.sql, ig_insights_v4.sql, ig_discovery.sql 실행 완료.
--
-- ⚠ 실행 순서: 「사이트 배포가 끝난 뒤」에 실행하세요.
--   이 파일을 실행하면 과거분 수집이 시작됩니다. 평가 화면이 과거분을 빼고 계산하는 코드가 먼저 올라가 있어야
--   평가 숫자가 바뀌지 않습니다. 실행 전에 배포돼도 기존 화면과 매일 수집은 그대로 동작합니다.

-- ── 1) 과거분 채우기: CC별 진행 기록 ──
alter table public.ig_accounts add column if not exists archive_since    date;        -- 목표 시작일. 코드의 시작일이 더 빨라지면 다시 이어서 받음
alter table public.ig_accounts add column if not exists archive_until    date;        -- 계약 종료일 (계약 중이면 비어 있음)
alter table public.ig_accounts add column if not exists archive_date     date;        -- 일별 지표를 여기까지 거슬러 확인함
alter table public.ig_accounts add column if not exists archive_done     boolean not null default false;
alter table public.ig_accounts add column if not exists archive_empty    date[]  not null default '{}'; -- 물어봤지만 인스타가 값을 주지 않은 날 (0으로 채우지 않음)
alter table public.ig_accounts add column if not exists archive_posts_at timestamptz; -- 과거 게시물 지표를 끝낸 시각
alter table public.ig_accounts add column if not exists archive_last_at  timestamptz; -- 마지막으로 과거분을 받은 시각
alter table public.ig_accounts add column if not exists archive_error    text;        -- 마지막 실패 사유 (성공하면 비움). 토큰은 들어가지 않음

-- 과거분 표시: 평가(스코어카드)는 이 표시가 있는 것을 빼고 계산함 → 과거분을 채워도 평가 숫자가 바뀌지 않음
--   content_metric_snapshots.source = 'archive' 도 같은 뜻 (칸은 v3에서 이미 있음)
alter table public.contents                  add column if not exists from_archive   boolean; -- 과거분 채우기에서 새로 찾은 일반 투고
alter table public.creator_account_snapshots add column if not exists metrics_source text;    -- 'archive' = 이 행의 월간 성과는 나중에 소급해서 받은 값


-- ── 2) 게시물·지표가 있는 CC는 삭제 불가 (화면을 거치지 않아도 막힘) ──
-- CC를 지우면 게시물과 지표가 함께 사라지므로. 지표가 없는 CC(예시 데이터 등)는 지금처럼 삭제할 수 있음.
create or replace function public.ccos_block_creator_delete() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text; found_row boolean;
begin
  if exists (select 1 from public.contents c where c.creator_id = old.id and (c.status::text = 'uploaded' or c.ig_media_id is not null
       or exists (select 1 from public.content_metric_snapshots m where m.content_id = c.id))) then
    raise exception '게시물이나 지표가 있는 CC는 삭제할 수 없습니다. 「휴면」으로 바꿔 주세요.' using errcode = 'P0001';
  end if;
  foreach t in array array['creator_account_snapshots','creator_follower_snapshots','creator_daily_metrics','audience_snapshots','ig_story_metrics','creator_month_closings'] loop
    if to_regclass('public.' || t) is not null then
      execute format('select exists (select 1 from public.%I where creator_id = $1)', t) into found_row using old.id;
      if found_row then raise exception '게시물이나 지표가 있는 CC는 삭제할 수 없습니다. 「휴면」으로 바꿔 주세요.' using errcode = 'P0001'; end if;
    end if;
  end loop;
  return old;
end $$;
revoke all on function public.ccos_block_creator_delete() from public, anon, authenticated;
create or replace trigger creators_block_delete before delete on public.creators for each row execute function public.ccos_block_creator_delete();

-- ── 3) 썸네일 보관 (비공개 저장소. 서버만 올리고, 볼 때는 권한 확인 후 임시 주소를 만듦) ──
alter table public.contents add column if not exists thumb_path       text;        -- 보관한 썸네일 위치
alter table public.contents add column if not exists thumb_checked_at timestamptz; -- 새 주소를 찾아봤지만 저장하지 못한 시각 (7일 뒤 다시)
insert into storage.buckets (id, name, public) values ('insight-thumbs', 'insight-thumbs', false) on conflict (id) do nothing;

-- ── 4) 월 마감 기록: CC·달마다 한 줄. 한번 저장하면 바꾸거나 지울 수 없음 ──
create table if not exists public.creator_month_closings (
  creator_id           uuid not null references public.creators(id) on delete restrict,
  month                text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  followers_start      int,          -- 실제 기록만. 추정은 아래 _est 칸에만 들어감
  followers_start_date date,
  followers_end        int,
  followers_end_date   date,
  followers_change     int,          -- 시작·끝이 모두 실제 기록일 때만
  followers_start_est  int,          -- 추정 (실제 기록이 없을 때만)
  followers_end_est    int,
  posts                int not null,
  reach                int,
  views                int,
  accounts_engaged     int,
  save_rate            numeric,      -- % (저장 합계 ÷ 도달 합계)
  share_rate           numeric,
  top_posts            jsonb not null default '[]',
  female_pct           int,          -- 그 달에 잰 값이 있을 때만
  female_date          date,
  needs_check          boolean not null default false, -- 모든 값이 0인 날이 7일 이상 이어진 구간이 있음
  retro                boolean not null default false, -- 소급: 달이 끝난 직후가 아니라 나중에 만든 기록
  closed_at            timestamptz not null default now(),
  primary key (creator_id, month)
);
alter table public.creator_month_closings enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'creator_month_closings' and policyname = 'cmc_admin_read') then
    create policy cmc_admin_read on public.creator_month_closings for select to authenticated using (public.is_admin());
  end if;
end $$;
revoke all on public.creator_month_closings from anon, authenticated;
grant select on public.creator_month_closings to authenticated;
create or replace function public.ccos_block_closing_change() returns trigger
language plpgsql set search_path = public as $$
begin raise exception '월 마감 기록은 바꾸거나 지울 수 없습니다.' using errcode = 'P0001'; end $$;
create or replace trigger closings_no_change before update or delete on public.creator_month_closings for each row execute function public.ccos_block_closing_change();
create or replace trigger closings_no_empty before truncate on public.creator_month_closings for each statement execute function public.ccos_block_closing_change();

-- ── 5) 데이터 받기 기록: 누가 언제 누구의 데이터를 받았는지 (서버만 저장. 저장하지 못하면 파일도 주지 않음) ──
create table if not exists public.insight_exports (
  id              uuid primary key default gen_random_uuid(),
  created_at      timestamptz not null default now(),
  user_id         uuid not null,     -- 받은 운영진 계정 (계정이 지워져도 기록은 남음)
  creator_ids     uuid[] not null,
  creator_names   text[] not null,
  date_from       date not null,
  date_to         date not null,
  include_clients boolean not null default false
);
alter table public.insight_exports enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'insight_exports' and policyname = 'ie_admin_read') then
    create policy ie_admin_read on public.insight_exports for select to authenticated using (public.is_admin());
  end if;
end $$;
revoke all on public.insight_exports from anon, authenticated;
grant select on public.insight_exports to authenticated;

notify pgrst, 'reload schema'; -- 새 표·칸을 사이트가 바로 알아보게 함
