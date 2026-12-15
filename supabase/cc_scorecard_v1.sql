-- CC 평가 스코어카드 v1 (2026-12 작업 C) — 새 테이블 3개
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다(if not exists).
-- 기존 테이블·데이터는 바꾸지 않습니다. 세 테이블 모두 운영진(admin)만 읽기·쓰기 가능합니다.
-- 실행 전에도 사이트는 정상 동작합니다. (평가 화면에서 E축·게이트·기간별 약속 건수만 「DB 준비 필요」로 표시)

-- 1) 기간별 월 약속 건수 (있으면 creators.monthly_quota 보다 우선). from_month 부터 적용.
create table if not exists creator_quota_periods (
  id          uuid primary key default gen_random_uuid(),
  creator_id  uuid not null references creators on delete cascade,
  from_month  text not null check (from_month ~ '^\d{4}-\d{2}$'),
  quota       int  not null check (quota >= 0),
  note        text,
  created_at  timestamptz not null default now(),
  unique (creator_id, from_month)
);

-- 2) E축 프로페셔널리즘 수기 평가 (1~5, 항목별 코멘트)
create table if not exists creator_reviews (
  id                     uuid primary key default gen_random_uuid(),
  creator_id             uuid not null references creators on delete cascade,
  period                 text not null,                 -- 평가 기간 (예: 2026-12)
  reviewer               text not null,                 -- 평가자 (운영진 이메일)
  responsiveness         smallint check (responsiveness between 1 and 5),
  responsiveness_comment text,
  promise                smallint check (promise between 1 and 5),
  promise_comment        text,
  feedback               smallint check (feedback between 1 and 5),
  feedback_comment       text,
  teamwork               smallint check (teamwork between 1 and 5),
  teamwork_comment       text,
  risk                   smallint check (risk between 1 and 5),
  risk_comment           text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (creator_id, period, reviewer)
);

-- 3) 게이트 기록 (1건이라도 있으면 CC 이름 앞 빨간 표시)
create table if not exists creator_gate_events (
  id          uuid primary key default gen_random_uuid(),
  creator_id  uuid not null references creators on delete cascade,
  date        date not null,
  type        text not null check (type in ('스테마 위반','무단 경쟁사 PR','대외 비방','심각한 무단 결근')),
  note        text,
  created_by  text,
  created_at  timestamptz not null default now()
);
create index if not exists creator_gate_events_creator_idx on creator_gate_events (creator_id);

-- 권한: 운영진만 (크리에이터·브랜드는 조회 불가)
alter table creator_quota_periods enable row level security;
alter table creator_reviews       enable row level security;
alter table creator_gate_events   enable row level security;
revoke all on creator_quota_periods, creator_reviews, creator_gate_events from anon;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'creator_quota_periods' and policyname = 'cqp_admin') then
    create policy cqp_admin on creator_quota_periods for all to authenticated using (is_admin()) with check (is_admin());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'creator_reviews' and policyname = 'creview_admin') then
    create policy creview_admin on creator_reviews for all to authenticated using (is_admin()) with check (is_admin());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'creator_gate_events' and policyname = 'cgate_admin') then
    create policy cgate_admin on creator_gate_events for all to authenticated using (is_admin()) with check (is_admin());
  end if;
end $$;

notify pgrst, 'reload schema';
