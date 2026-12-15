-- 인스타 공개 데이터 수집(회사 계정 1개 + Business Discovery)용 표 2개.
-- Supabase → SQL Editor에서 1회 실행. 기존 데이터는 바꾸지 않으며, 다시 실행해도 안전합니다.

-- 1) CC별 팔로워 수·게시물 수 — 날짜별 기록
create table if not exists public.creator_follower_snapshots (
  creator_id  uuid not null references public.creators on delete cascade,
  date        date not null,
  followers   int,
  media_count int,
  captured_at timestamptz not null default now(),
  primary key (creator_id, date)
);

-- 2) CC별 공개 데이터 수집 상태 — 마지막 수집 시각·실패 사유
create table if not exists public.ig_discovery_status (
  creator_id       uuid primary key references public.creators on delete cascade,
  username         text,                 -- 조회에 쓴 인스타 사용자명
  ok               boolean,              -- 마지막 시도 성공 여부
  error_code       text,                 -- not_found / not_business / rate_limit / token / other
  error_message    text,                 -- 인스타가 돌려준 오류 문구 (토큰 값은 들어가지 않음)
  last_attempt_at  timestamptz,          -- 마지막 시도 시각
  last_success_at  timestamptz,          -- 마지막 성공 시각
  backfill_done_at timestamptz,          -- 과거분 일괄 수집 완료 시각
  updated_at       timestamptz not null default now()
);

-- 읽기: 관리자만. 쓰기: 서버(service_role)만 → 쓰기 정책은 만들지 않음.
alter table public.creator_follower_snapshots enable row level security;
alter table public.ig_discovery_status enable row level security;
drop policy if exists cfs_admin_read on public.creator_follower_snapshots;
create policy cfs_admin_read on public.creator_follower_snapshots for select to authenticated using (is_admin());
drop policy if exists igds_admin_read on public.ig_discovery_status;
create policy igds_admin_read on public.ig_discovery_status for select to authenticated using (is_admin());

-- 기존 팔로워 추이 표(creator_account_snapshots)에도 날짜별로 적기 위한 유니크 인덱스 (이미 있으면 건너뜀)
create unique index if not exists cas_creator_date on public.creator_account_snapshots (creator_id, date);

notify pgrst, 'reload schema';

-- 환경변수(Vercel에 설정, 코드에는 넣지 않음):
--   IG_DISCOVERY_USER_ID = 회사 인스타 프로페셔널 계정 ID
--   IG_DISCOVERY_TOKEN   = 회사 계정 토큰
