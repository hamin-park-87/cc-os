-- Instagram 연결 시도 기록 (운영진 「連携状態」 화면에서 CC별 마지막 연결 시도 결과·막힌 원인 표시용)
-- 새 표만 만듭니다. 기존 데이터는 바꾸지 않고, 여러 번 실행해도 안전합니다. (drop / delete 없음)
-- 이 SQL을 실행하기 전에도 사이트·연결은 그대로 동작합니다 (기록만 건너뜀).
--
-- result: connected / pending / mismatch / denied(취소) / tester(테스터 미승인) / not_pro(프로 계정 아님)
--         / forbidden / invalid / failed(그 외) / 비어 있음(시작했지만 돌아오지 않음)
-- 쓰기는 서버(관리 키)만, 읽기는 운영진만.

create table if not exists public.ig_connect_attempts (
  id bigserial primary key,
  creator_id uuid not null,
  started_by uuid,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  result text,
  detail text,
  device text,
  messaging boolean not null default false
);

create index if not exists ig_connect_attempts_creator_idx
  on public.ig_connect_attempts (creator_id, started_at desc);

alter table public.ig_connect_attempts enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'ig_connect_attempts' and policyname = 'ica_admin_read'
  ) then
    create policy ica_admin_read on public.ig_connect_attempts for select using (is_admin());
  end if;
end $$;
