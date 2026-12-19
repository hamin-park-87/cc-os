-- 계약 상태 연동 테스트 (contract_status_sync.sql 실행 후)
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 맨 아래 결과 표의 pass 칸이 모두 true 여야 합니다.
-- 데이터는 바뀌지 않습니다: 쓰기가 들어가는 시험은 블록 끝에서 일부러 오류를 내서 전부 되돌립니다.
-- 기존 열람 제한 테스트(supabase/tests/contract_registry_rls.sql)도 이어서 한 번 더 돌려 주세요.

drop table if exists pg_temp._r;
create temp table _r (no int, scenario text, expected text, actual text, pass boolean);
drop table if exists pg_temp._who;
create temp table _who as
select
  (select id from auth.users where lower(email) = 'y-iwakami@81degree.com') as viewer,
  (select p.id from profiles p join auth.users u on u.id = p.id
     where p.role = 'admin' and p.status = 'active' and p.id not in (select user_id from contract_viewers)
     order by (lower(u.email) like 'shiho%') desc, u.email limit 1) as admin_nv,
  -- 비활성화 시험용: 로그인 계정이 연결된 active CC 1명 (시험 후 되돌림)
  (select c.id from creators c join profiles p on p.id = c.user_id
     where p.status = 'active' and coalesce(c.category,'') <> 'media' order by c.code limit 1) as cc_with_login;

-- 1) viewer 가 아닌 admin(shiho)이 creators.contract_state 를 직접 바꾸기 → 실패
do $$ declare w record; res text; ok boolean; n int; begin
  select * into w from _who;
  perform set_config('request.jwt.claims', json_build_object('sub', w.admin_nv, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    update creators set contract_state = 'ended' where id = (select id from creators order by code limit 1);
    get diagnostics n = row_count; res := 'update ' || n || '행 성공'; ok := n = 0;
  exception when insufficient_privilege then res := '거부'; ok := true; end;
  begin
    update creators set contract_ended_on = current_date where id = (select id from creators order by code limit 1);
    get diagnostics n = row_count; res := res || ' / 종료일 ' || n || '행 성공'; ok := ok and n = 0;
  exception when insufficient_privilege then res := res || ' / 종료일 거부'; end;
  execute 'reset role';
  insert into _r values (1, 'shiho가 creators.contract_state·contract_ended_on 직접 update', '거부', res, w.admin_nv is not null and ok);
end $$;

-- 2~5) viewer 가 종료·재계약 등록 → creators 연동 / 비활성화 체크 끔·켬  (모두 되돌림)
do $$
declare w record; t_cr uuid; t_pc uuid; t_pc2 uuid; uid uuid;
  s_end text; s_ren text; p_before text; p_off text; p_on text; s_multi text; s7 text;
begin
  select * into w from _who;
  begin
    -- 시험용 CC + 계약 (계약 관리 함수와 같은 방식으로 상태 칸을 만짐)
    insert into creators (name, code, status) values ('__status_test__', 'CC999', 'active') returning id into t_cr;
    insert into party_contracts (category, creator_id, party_code, party_name, start_date, end_date)
      values ('creator', t_cr, 'CC999', '__status_test__', current_date - 60, current_date - 1) returning id into t_pc;

    perform set_config('request.jwt.claims', json_build_object('sub', w.viewer, 'role', 'authenticated', 'email', 'test')::text, true);
    execute 'set local role authenticated';
    perform register_party_contract_event(t_pc, _pc_today(), 'end', '{}'::jsonb);
    execute 'reset role';
    select contract_state || ' / ' || coalesce(contract_ended_on::text, '-') into s_end from creators where id = t_cr;

    execute 'set local role authenticated';
    perform register_party_contract_event(t_pc, _pc_today(), 'renewal', jsonb_build_object('end_date', jsonb_build_object('after', (current_date + 365)::text)));
    execute 'reset role';
    select contract_state || ' / ' || coalesce(contract_ended_on::text, '-') into s_ren from creators where id = t_cr;

    -- 계약이 2줄: 하나만 종료하면 active 유지
    insert into party_contracts (category, creator_id, party_code, party_name, start_date, end_date)
      values ('creator', t_cr, 'CC999', '__status_test__2', current_date, current_date + 365) returning id into t_pc2;
    execute 'set local role authenticated';
    perform register_party_contract_event(t_pc, _pc_today(), 'end', '{}'::jsonb);
    execute 'reset role';
    select contract_state into s_multi from creators where id = t_cr;

    -- 7개 인자(옛 화면 방식) 호출도 그대로 동작하는지
    execute 'set local role authenticated';
    perform register_party_contract_event(p_contract_id => t_pc2, p_event_date => _pc_today(), p_event_type => 'change',
      p_changes => '{"pay_cycle":{"after":"test"}}'::jsonb, p_reason_tags => '{}', p_reason => null, p_doc_url => null);
    execute 'reset role';
    s7 := 'ok';

    -- 비활성화: 로그인 계정이 있는 CC에 시험 계약을 붙여 종료 (체크 끔 → 그대로 / 켬 → disabled)
    if w.cc_with_login is not null then
      select user_id into uid from creators where id = w.cc_with_login;
      select status into p_before from profiles where id = uid;
      insert into party_contracts (category, creator_id, party_name) values ('creator', w.cc_with_login, '__status_test__3') returning id into t_pc;
      execute 'set local role authenticated';
      perform register_party_contract_event(t_pc, _pc_today(), 'end', '{}'::jsonb, '{}', null, null, false);
      execute 'reset role';
      select status into p_off from profiles where id = uid;
      execute 'set local role authenticated';
      perform register_party_contract_event(t_pc, _pc_today(), 'end', '{}'::jsonb, '{}', null, null, true);
      execute 'reset role';
      select status into p_on from profiles where id = uid;
    end if;

    raise exception 'test-rollback';
  exception when others then
    if sqlerrm <> 'test-rollback' then s7 := coalesce(s7, '오류: ' || sqlerrm); end if;
  end;
  execute 'reset role';
  insert into _r values (2, 'viewer가 종료 등록 → creators', 'ended / 오늘', coalesce(s_end, '-'), s_end = 'ended / ' || _pc_today()::text);
  insert into _r values (3, '재계약 등록 → creators', 'active / -', coalesce(s_ren, '-'), s_ren = 'active / -');
  insert into _r values (4, '계약 2줄 중 1줄만 종료', 'active', coalesce(s_multi, '-'), s_multi = 'active');
  insert into _r values (5, '비활성화 체크 끔 → profiles.status', coalesce(p_before, '?') || ' (변화 없음)', coalesce(p_off, '대상 CC 없음'), p_off is not distinct from p_before and p_off is not null);
  insert into _r values (6, '비활성화 체크 켬 → profiles.status', 'disabled', coalesce(p_on, '대상 CC 없음'), p_on = 'disabled');
  insert into _r values (7, '옛 방식(인자 7개) 호출', 'ok', coalesce(s7, '-'), s7 = 'ok');
end $$;

-- 8) 마이그레이션 결과: seina · nanako · rua 만 ended, 나머지 CC 는 active
do $$ declare ended text; ok boolean; begin
  select string_agg(name, ', ' order by name) into ended from creators where contract_state = 'ended' and coalesce(category,'') <> 'media';
  ok := coalesce(ended, '') = (select string_agg(n, ', ' order by n) from unnest(array['nanako','rua','seina']) n);
  insert into _r values (8, '계약종료 CC 목록', 'nanako, rua, seina', coalesce(ended, '없음'), ok);
end $$;

-- 9) 휴면(dormant)은 이번 SQL이 바꾸지 않음 → 참고용으로 현재 값 표시
do $$ declare s text; begin
  select string_agg(name || '=' || case when dormant then '휴면' else '-' end, ', ' order by name) into s
    from creators where lower(name) in ('seina','nanako','rua');
  insert into _r values (9, '(참고) 3명의 휴면 값 — SQL 실행 전과 같아야 함', '변경 없음', coalesce(s, '-'), true);
end $$;

-- 10) 옛 7개 인자 함수가 남아 있지 않은지 (남아 있으면 호출이 「not unique」 오류)
do $$ declare n int; begin
  select count(*) into n from pg_proc where proname = 'register_party_contract_event' and pronamespace = 'public'::regnamespace;
  insert into _r values (10, 'register_party_contract_event 함수 개수', '1', n::text, n = 1);
end $$;

select no, scenario, expected, actual, pass from _r order by no;
