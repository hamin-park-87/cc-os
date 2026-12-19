-- 계약 관리 우회 열람 테스트 (contract_registry.sql 실행 후)
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 맨 아래 결과 표의 pass 칸이 모두 true 여야 합니다.
-- 데이터는 바뀌지 않습니다. (시험용 쓰기는 모두 실패하거나, 블록 끝에서 되돌림)
--
-- 방식: 각 시나리오마다 set local role authenticated(또는 anon) + request.jwt.claims = {"sub": "<uuid>"} 로
--       「그 계정이 Supabase에 직접 요청(REST·JS 클라이언트)했을 때」와 같은 조건을 만들어 확인합니다.
-- 계정 고르기: viewer = y-iwakami@81degree.com / 비 viewer admin = shiho… 우선(없으면 viewer가 아닌 다른 active admin) /
--              creator·brand = 각 역할의 active 계정 중 하나.

drop table if exists pg_temp._r;
create temp table _r (no int, scenario text, expected text, actual text, pass boolean);

-- 시험에 쓸 계정 uuid
drop table if exists pg_temp._who;
create temp table _who as
select
  (select id from auth.users where lower(email) = 'y-iwakami@81degree.com') as viewer,
  (select p.id from profiles p join auth.users u on u.id = p.id
     where p.role = 'admin' and p.status = 'active' and p.id not in (select user_id from contract_viewers)
     order by (lower(u.email) like 'shiho%') desc, u.email limit 1) as admin_nv,
  (select p.id from profiles p where p.role = 'creator' and p.status = 'active' limit 1) as creator,
  (select p.id from profiles p where p.role = 'brand' and p.status = 'active' limit 1) as brand;

-- 1) viewer(유타) → 전체 행
do $$ declare w record; total int; n int; begin
  select * into w from _who; select count(*) into total from party_contracts;
  perform set_config('request.jwt.claims', json_build_object('sub', w.viewer, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from party_contracts;
  execute 'reset role';
  insert into _r values (1, 'viewer(유타) select * from party_contracts', '전체 ' || total || '행', n || '행', w.viewer is not null and n = total);
end $$;

-- 2~4) viewer가 아닌 admin / creator / brand → 0행 (계약·이력·로그 모두)
do $$ declare w record; k text; uid uuid; n1 int; n2 int; n3 int; i int := 2; begin
  select * into w from _who;
  foreach k in array array['admin_nv','creator','brand'] loop
    uid := case k when 'admin_nv' then w.admin_nv when 'creator' then w.creator else w.brand end;
    perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into n1 from party_contracts;
    select count(*) into n2 from party_contract_events;
    begin select count(*) into n3 from contract_view_logs; exception when insufficient_privilege then n3 := 0; end;
    execute 'reset role';
    insert into _r values (i, case k when 'admin_nv' then 'admin이지만 viewer 아님(shiho)' when 'creator' then 'creator 계정' else 'brand 계정' end || ' → 계약·이력·로그 조회',
      '0행', n1 || ' / ' || n2 || ' / ' || n3 || '행', uid is not null and n1 = 0 and n2 = 0 and n3 = 0);
    i := i + 1;
  end loop;
end $$;

-- 5) anon(로그인 안 함) → 권한 오류 또는 0행
do $$ declare n int; res text; ok boolean; begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  execute 'set local role anon';
  begin select count(*) into n from party_contracts; res := n || '행'; ok := n = 0;
  exception when insufficient_privilege then res := '권한 오류'; ok := true; end;
  execute 'reset role';
  insert into _r values (5, 'anon select party_contracts', '권한 오류 또는 0행', res, ok);
end $$;

-- 6) shiho로 party_contracts insert / update / delete → 실패(또는 0행 변경)
do $$ declare w record; res text := ''; ok boolean := true; n int; begin
  select * into w from _who;
  perform set_config('request.jwt.claims', json_build_object('sub', w.admin_nv, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin insert into party_contracts (category, party_name) values ('staff', '__rls_test__'); res := 'insert 성공'; ok := false;
  exception when insufficient_privilege then res := 'insert 거부'; end;
  update party_contracts set fixed_amount = 1 where true; get diagnostics n = row_count; res := res || ' / update ' || n || '행'; ok := ok and n = 0;
  delete from party_contracts where true; get diagnostics n = row_count; res := res || ' / delete ' || n || '행'; ok := ok and n = 0;
  execute 'reset role';
  insert into _r values (6, 'shiho로 party_contracts insert/update/delete', '거부 · 0행', res, w.admin_nv is not null and ok);
end $$;

-- 7) shiho로 contract_viewers 에 자기 자신 insert → 실패
do $$ declare w record; res text; ok boolean; begin
  select * into w from _who;
  perform set_config('request.jwt.claims', json_build_object('sub', w.admin_nv, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin insert into contract_viewers (user_id) values (w.admin_nv); res := 'insert 성공'; ok := false;
  exception when insufficient_privilege then res := '권한 오류'; ok := true; end;
  execute 'reset role';
  insert into _r values (7, 'shiho로 contract_viewers 자기 자신 insert', '실패', res, w.admin_nv is not null and ok);
end $$;

-- 8) shiho로 RPC 직접 호출 (등록·생성·적용) → 실패
do $$ declare w record; res text := ''; ok boolean := true; cid uuid; begin
  select * into w from _who; select id into cid from party_contracts limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', w.admin_nv, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform register_party_contract_event(coalesce(cid, gen_random_uuid()), current_date, 'raise', '{"fixed_amount":{"after":999999}}'::jsonb); res := 'register 성공'; ok := false;
  exception when insufficient_privilege then res := 'register 거부'; end;
  begin perform create_party_contract('{"category":"staff","party_name":"__rls_test__"}'::jsonb); res := res || ' / create 성공'; ok := false;
  exception when insufficient_privilege then res := res || ' / create 거부'; end;
  begin perform apply_due_party_contract_events(); res := res || ' / apply 성공'; ok := false;
  exception when insufficient_privilege then res := res || ' / apply 거부'; end;
  begin perform _pc_apply_event(gen_random_uuid()); res := res || ' / 내부함수 실행됨'; ok := false;
  exception when insufficient_privilege then res := res || ' / 내부함수 거부'; end;
  execute 'reset role';
  insert into _r values (8, 'shiho로 RPC 직접 호출', '모두 거부', res, w.admin_nv is not null and ok);
end $$;

-- 9) viewer 판단이 admin 권한과 별개인지: shiho는 false, 유타는 true
do $$ declare w record; a boolean; b boolean; begin
  select * into w from _who;
  perform set_config('request.jwt.claims', json_build_object('sub', w.admin_nv, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated'; a := is_contract_viewer(); execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', w.viewer, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated'; b := is_contract_viewer(); execute 'reset role';
  insert into _r values (9, 'is_contract_viewer(): shiho / 유타', 'false / true', a || ' / ' || b, a = false and b = true);
end $$;

-- 10) creator 가 creators 자기 행에서 금액 칸을 볼 수 있는가 (drop_legacy 실행 후 PASS)
do $$ declare n int; begin
  select count(*) into n from information_schema.columns where table_schema = 'public' and table_name = 'creators'
    and column_name in ('fixed_cost','base_fee','fixed_cost_tax','pay_cycle','contract_signed_on','contract_doc_url','contract_verified_at','contract_verified_by');
  insert into _r values (10, 'creators 표의 금액·계약서 칸 (drop_legacy 실행 후)', '0칸', n || '칸' || case when n > 0 then ' (drop_legacy 실행 전이면 정상)' else '' end, n = 0);
end $$;

-- 11) 다른 표·보기에 금액 칸이 새로 생기지 않았는지 (party_contracts 외에 나오면 안 됨. creators 는 drop 전까지 예외)
do $$ declare lst text; begin
  select string_agg(table_name || '.' || column_name, ', ' order by table_name, column_name) into lst
  from information_schema.columns
  where table_schema = 'public'
    and column_name in ('fixed_cost','base_fee','fixed_cost_tax','pay_cycle','fixed_amount','tax_mode','contract_doc_url','contract_signed_on','eformsign_doc_id')
    and table_name not in ('party_contracts', 'creators');
  insert into _r values (11, 'party_contracts 외 금액 칸이 있는 표·보기', '없음', coalesce(lst, '없음'), lst is null);
end $$;

-- 12) 정책 점검: 세 표의 정책이 is_contract_viewer() 만 쓰고 is_admin() 을 안 쓰는지, contract_viewers 정책 0개
do $$ declare bad int; cv int; begin
  select count(*) into bad from pg_policies where schemaname = 'public'
    and tablename in ('party_contracts','party_contract_events','contract_view_logs')
    and (coalesce(qual, '') || coalesce(with_check, '')) not like '%is_contract_viewer()%'
     or (schemaname = 'public' and tablename in ('party_contracts','party_contract_events','contract_view_logs')
         and (coalesce(qual, '') || coalesce(with_check, '')) like '%is_admin()%');
  select count(*) into cv from pg_policies where schemaname = 'public' and tablename = 'contract_viewers';
  insert into _r values (12, '정책: viewer 전용 · contract_viewers 정책 0개', '0 / 0', bad || ' / ' || cv, bad = 0 and cv = 0);
end $$;

select no, scenario, expected, actual, pass from _r order by no;

-- ─ 서버 화면·API 확인 (SQL 밖 · 배포 후 브라우저에서) ─
-- 13) viewer가 아닌 계정(shiho)으로 로그인 → 브라우저 개발자 도구 Console 에서:
--     fetch('/api/contracts/list', { headers: { Authorization: 'Bearer ' + JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.endsWith('-auth-token')))).access_token } }).then(r => r.status)
--     → 403 이어야 함 (/api/contracts/summary · /api/contracts/event · /api/contracts/create · /api/contracts/update 도 같음)
-- 14) 같은 계정으로 https://cc-os.81degree.com/contracts 접속 → 「404 · 페이지를 찾을 수 없습니다」 화면이어야 함
--     (#a-contracts 해시로 들어와도 계약 화면이 열리지 않아야 함)
