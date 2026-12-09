-- 보안 수정 1단계 (2026-12-09) — 지금 바로 실행해도 사이트가 고장 나지 않음. 다시 실행해도 안전.
-- Supabase → SQL Editor에 전체를 붙여넣고 Run.

-- 1) 테스트 때 만든 "로그인 없이 읽기" 권한 제거 (계좌·주소·전화·인스타 토큰이 공개되던 문제)
drop policy if exists demo_anon_creators    on creators;
drop policy if exists demo_anon_ig          on ig_accounts;
drop policy if exists demo_anon_profiles    on profiles;
drop policy if exists demo_anon_deals       on deals;
drop policy if exists demo_anon_contents    on contents;
drop policy if exists demo_anon_contracts   on contracts;
drop policy if exists demo_anon_assignments on assignments;
drop policy if exists demo_anon_brands      on brands;
drop policy if exists demo_anon_metrics     on content_metric_snapshots;

-- 2) 오리엔시트: 관리자 / 자기 브랜드 담당자 / 그 브랜드에 배정·콘텐츠가 있는 크리에이터만 열람
drop policy if exists orient_read on orient_sheets;
create policy orient_read on orient_sheets for select to authenticated using (
  is_admin()
  or brand_id in (select my_brand_ids())
  or brand_id in (select brand_id from assignments where creator_id = my_creator_id())
  or brand_id in (select brand_id from contents where creator_id = my_creator_id())
);

-- 3) 브랜드용 크리에이터 목록 (공개 칸만: 계좌·주소·전화·이메일 없음)
create or replace view creators_directory as
  select id, code, name, name_en, handle, photo_url, followers, status, category, tone, intro,
         about_me, my_goal, best_works, sns, dormant
  from creators
  where status = 'active' and (is_admin() or my_role() = 'brand');
revoke all on creators_directory from anon, public;
grant select on creators_directory to authenticated;

notify pgrst, 'reload schema';
