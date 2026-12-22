-- 출근봇 v1 — 새 테이블 3개 + 저장 함수 1개
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다. 기존 테이블·데이터는 바꾸지 않습니다.

-- 1) 봇 대상 CC 명단 (여기에 있는 사람에게만 보냄)
create table if not exists shift_settings (
  creator_id     uuid primary key references creators on delete cascade,
  slack_user_id  text not null unique,
  base_weekdays  smallint[] not null default '{}' check (base_weekdays <@ array[1,2,3,4,5,6,7]::smallint[]), -- 1=월 … 7=일
  active         boolean not null default true
);

-- 2) CC별·월별 요청 1건
create table if not exists shift_requests (
  creator_id    uuid not null references creators on delete cascade,
  ym            text not null check (ym ~ '^\d{4}-\d{2}$'),
  status        text not null default 'pending' check (status in ('pending','confirmed')),
  slack_channel text,
  slack_ts      text,
  reminded_at   timestamptz,
  confirmed_at  timestamptz,
  confirmed_by  text,                       -- 누른 사람의 Slack ID (대리 입력 확인용)
  created_at    timestamptz not null default now(),
  primary key (creator_id, ym)
);

-- 3) 출근일
create table if not exists shift_days (
  creator_id  uuid not null references creators on delete cascade,
  date        date not null,
  primary key (creator_id, date)
);

-- 저장: 그 달의 "오늘 이후" 날짜만 통째로 바꿈. 지난 날짜는 건드리지 않음. 한 번에 처리되어 중간 상태가 없음.
create or replace function shift_save(p_creator uuid, p_ym text, p_dates date[], p_today date, p_confirm boolean, p_actor text)
returns void language plpgsql set search_path = public as $$
declare m0 date := (p_ym || '-01')::date; m1 date := (m0 + interval '1 month')::date;
begin
  delete from shift_days where creator_id = p_creator and date >= greatest(m0, p_today) and date < m1;
  insert into shift_days (creator_id, date)
    select p_creator, d from unnest(p_dates) d where d >= greatest(m0, p_today) and d < m1
    on conflict do nothing;
  if p_confirm then
    update shift_requests set status = 'confirmed', confirmed_at = now(), confirmed_by = p_actor
      where creator_id = p_creator and ym = p_ym;
  end if;
end $$;
revoke all on function shift_save(uuid, text, date[], date, boolean, text) from public, anon, authenticated;
grant execute on function shift_save(uuid, text, date[], date, boolean, text) to service_role;

-- 권한: 운영진만 직접 조회. CC는 Slack 봇으로만 입력
alter table shift_settings enable row level security;
alter table shift_requests enable row level security;
alter table shift_days     enable row level security;
revoke all on shift_settings, shift_requests, shift_days from anon;
do $$
declare t text;
begin
  foreach t in array array['shift_settings','shift_requests','shift_days'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_admin') then
      execute format('create policy %I on %I for all to authenticated using (is_admin()) with check (is_admin())', t || '_admin', t);
    end if;
  end loop;
end $$;

-- 대상 11명 등록 (이름으로 찾음. ah!channel 은 넣지 않음)
insert into shift_settings (creator_id, slack_user_id)
select c.id, v.slack from (values
  ('chihiro','U0BJR5VGRND'), ('hina','U0B49HADF5M'), ('hirota momo','U0BEP9RV4BG'), ('koharu','U0BTNRH5JH2'),
  ('merumi','U0B4F4BTP0S'), ('momoco','U0BEMQ32K32'), ('momoka','U0BQQEH9PRD'), ('noa','U0BMHCKBY4W'),
  ('rico','U0CEQR2N823'), ('rui','U0B751BGP0T'), ('ryuoong','U0B01FC86P6')
) v(name, slack) join creators c on c.name = v.name
on conflict (creator_id) do nothing;

notify pgrst, 'reload schema';
-- 확인: 11 이 나와야 정상
select count(*) as registered from shift_settings;
