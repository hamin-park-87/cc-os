-- 출근봇 v1.2 — 출근 시간 + 크리에이터가 아닌 사람(SHIHO 등) 등록
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다. creators 등 기존 테이블은 바꾸지 않습니다.

-- 1) 기본 시간 / 날짜별 시간 (둘 다 비어 있으면 「時間未定」)
alter table shift_settings add column if not exists display_name text; -- 크리에이터가 아닌 사람의 표시 이름
alter table shift_settings add column if not exists base_start time;
alter table shift_settings add column if not exists base_end   time;
alter table shift_days     add column if not exists start_time time;
alter table shift_days     add column if not exists end_time   time;
alter table shift_settings drop constraint if exists shift_settings_time_chk;
alter table shift_settings add  constraint shift_settings_time_chk check ((base_start is null and base_end is null) or (base_start is not null and base_end is not null and base_start < base_end));
alter table shift_days     drop constraint if exists shift_days_time_chk;
alter table shift_days     add  constraint shift_days_time_chk     check ((start_time is null and end_time is null) or (start_time is not null and end_time is not null and start_time < end_time));

-- 2) 출근봇 명단을 creators 와 분리 (크리에이터가 아닌 사람도 넣을 수 있게)
alter table shift_settings alter column creator_id set default gen_random_uuid();
alter table shift_settings drop constraint if exists shift_settings_creator_id_fkey;
alter table shift_requests drop constraint if exists shift_requests_creator_id_fkey;
alter table shift_days     drop constraint if exists shift_days_creator_id_fkey;
alter table shift_requests add constraint shift_requests_creator_id_fkey foreign key (creator_id) references shift_settings (creator_id) on delete cascade;
alter table shift_days     add constraint shift_days_creator_id_fkey     foreign key (creator_id) references shift_settings (creator_id) on delete cascade;

-- 3) 날짜 저장: 그 달의 "오늘 이후"만 바꿈. 남는 날짜의 시간은 유지, 새 날짜는 기본 시간으로 넣음. p_reset 이면 전부 기본 시간으로 새로 넣음
create or replace function shift_save_days(p_creator uuid, p_ym text, p_dates date[], p_today date, p_confirm boolean, p_actor text, p_reset boolean)
returns void language plpgsql set search_path = public as $$
declare m0 date := (p_ym || '-01')::date; m1 date := (m0 + interval '1 month')::date;
begin
  delete from shift_days where creator_id = p_creator and date >= greatest(m0, p_today) and date < m1 and (p_reset or not (date = any (p_dates)));
  insert into shift_days (creator_id, date, start_time, end_time)
    select p_creator, d, s.base_start, s.base_end from unnest(p_dates) d join shift_settings s on s.creator_id = p_creator
    where d >= greatest(m0, p_today) and d < m1
    on conflict do nothing;
  if p_confirm then
    update shift_requests set status = 'confirmed', confirmed_at = now(), confirmed_by = p_actor where creator_id = p_creator and ym = p_ym;
  end if;
end $$;
revoke all on function shift_save_days(uuid, text, date[], date, boolean, text, boolean) from public, anon, authenticated;
grant execute on function shift_save_days(uuid, text, date[], date, boolean, text, boolean) to service_role;
drop function if exists shift_save(uuid, text, date[], date, boolean, text); -- v1 함수 정리

-- 4) SHIHO 등록 (꺼진 상태로 넣음)
delete from shift_settings where slack_user_id = 'U0BNBT19J8N' and display_name is null; -- 시험 때 ah!channel 자리를 빌린 줄이 남아 있으면 정리
insert into shift_settings (slack_user_id, display_name, active) values ('U0BNBT19J8N', 'SHIHO', false)
  on conflict (slack_user_id) do update set display_name = excluded.display_name;

notify pgrst, 'reload schema';
select count(*) as total, count(*) filter (where active) as active_now from shift_settings; -- total 12 (CC 11 + SHIHO), active_now 0 이 정상
