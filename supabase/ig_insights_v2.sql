-- Instagram 연결 유지 · 본인 연결 · 계정명 불일치 보류 · 운영진 알림 (PR①)
-- Supabase → SQL Editor에 전체를 붙여 넣고 1회 실행. 다시 실행해도 안전(if not exists). 기존 데이터는 바꾸지 않음.

-- ① 연결 상태 종류 추가: expiring(곧 만료·연장 실패) / disconnected(끊김: 비밀번호 변경·권한 해제 등) / error(일시 오류)
--    기존 값(active / expired / revoked)은 그대로 둠. 화면에서는 expired도 '끊김'으로 표시.
alter type ig_account_status add value if not exists 'expiring';
alter type ig_account_status add value if not exists 'disconnected';
alter type ig_account_status add value if not exists 'error';

-- ② 연결 계정에 오류 기록 칸 추가
alter table public.ig_accounts add column if not exists fail_count        int not null default 0; -- 일시 오류 연속 일수
alter table public.ig_accounts add column if not exists last_error        text;                   -- "종류: 원문" (화면에서 쉬운 문장으로 표시)
alter table public.ig_accounts add column if not exists last_error_at     timestamptz;
alter table public.ig_accounts add column if not exists last_refreshed_at timestamptz;            -- 마지막 자동 연장 시각
alter table public.ig_accounts add column if not exists ig_username       text;                   -- 실제 연결된 IG 계정명

-- ③ 계정명 불일치로 보류된 연결 (운영진 승인 전). 토큰이 들어 있으므로 서버(service_role)만 접근.
create table if not exists public.ig_link_requests (
  creator_id        uuid primary key references public.creators on delete cascade,
  ig_user_id        text,
  ig_username       text,          -- 연결 시도한 IG 계정명
  registered_handle text,          -- 등록돼 있던 핸들
  token             text,
  expires_at        timestamptz,
  requested_by      uuid,          -- 연결을 시작한 로그인 사용자
  created_at        timestamptz not null default now()
);
alter table public.ig_link_requests enable row level security;   -- 정책 없음 = 화면(브라우저)에서는 못 읽음
revoke all on table public.ig_link_requests from anon, authenticated;

-- ④ 정기체크 보고용 조회 함수: 끊김 · 3일 연속 오류 · 계정명 불일치 · 곧 만료
--    사용: select public.ccos_ig_alerts();   (빈 배열이면 이상 없음)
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
  ) s;
$$;
revoke all on function public.ccos_ig_alerts() from public, anon, authenticated;

notify pgrst, 'reload schema';
