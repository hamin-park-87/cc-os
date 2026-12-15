-- 계정 비활성화(퇴사자·계약 종료자) 대응 — 2026-12 작업 A
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다. 기존 데이터는 바꾸지 않습니다.
--
-- 하는 일: DB 권한 판단 함수 4개가 "비활성(status='disabled') 계정"을 아무 권한도 없는 것으로 보게 합니다.
--   → 이미 로그인해 있던 사람도, 비활성화되는 순간부터 데이터 조회가 막힙니다.
--   (로그인 자체는 사이트의 「비활성화」 버튼이 Supabase 로그인 차단(ban)으로 막습니다)
-- 실행 전에도 사이트는 정상 동작합니다. (실행 전에는 서버 API만 비활성 계정을 막음)
--
-- 참고: 상태 값은 기존 칸 profiles.status 의 'disabled'(비활성)를 그대로 씁니다. 새 칸·새 값 없음.

create or replace function my_role() returns app_role
  language sql stable security definer set search_path = public as $$
  select role from profiles where id = auth.uid() and status <> 'disabled'
$$;

create or replace function is_admin() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists(select 1 from profiles where id = auth.uid() and role = 'admin' and status <> 'disabled')
$$;

create or replace function my_brand_ids() returns setof uuid
  language sql stable security definer set search_path = public as $$
  select bm.brand_id from brand_members bm
  join profiles p on p.id = bm.user_id
  where bm.user_id = auth.uid() and p.status <> 'disabled'
$$;

create or replace function my_creator_id() returns uuid
  language sql stable security definer set search_path = public as $$
  select c.id from creators c
  join profiles p on p.id = c.user_id
  where c.user_id = auth.uid() and p.status <> 'disabled'
  limit 1
$$;

notify pgrst, 'reload schema';
