-- 인사이트 열람자 + CC 피드백 저장자 기록 + 첨부 파일 목록 잠그기 (요청서 ⑧)
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다. 기존 데이터는 바꾸지 않습니다.
--
-- ⚠ 실행 순서: 「사이트 배포가 끝난 뒤」에 실행하세요.
--   먼저 실행하면 배포될 때까지 브랜드 계정의 오리엔시트 파일 업로드가 막힐 수 있습니다. (3번 때문)
--   실행 전에 배포돼도 사이트는 멈추지 않습니다. (열람자 메뉴와 「마지막 저장」의 이름만 안 보임)
--   배포 전에 열어 둔 화면은 새로고침해야 새 업로드 방식이 적용됩니다.
--
-- 하는 일
--   1) insight_viewers : 크리에이터 인사이트·CC 피드백을 볼 수 있는 계정 명단 (역할은 그대로 둠)
--   2) creator_feedback.updated_by : 마지막으로 저장한 사람
--   3) 저장소 attachments 의 「목록 조회」를 누구나 → 관리자만. 공개 링크로 파일을 여는 것은 그대로 됩니다.

-- 1) 열람자 명단. 관리자만 읽고 쓸 수 있음 (본인이 자기를 추가할 수 없음)
create table if not exists public.insight_viewers (
  user_id  uuid primary key references public.profiles (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.insight_viewers enable row level security;
revoke all on public.insight_viewers from public, anon;
grant select, insert, update, delete on public.insight_viewers to authenticated; -- 실제 허용은 아래 규칙(관리자만)
grant all on public.insight_viewers to service_role;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'insight_viewers' and policyname = 'insight_viewers_admin') then
    create policy insight_viewers_admin on public.insight_viewers for all to authenticated using (public.is_admin()) with check (public.is_admin());
  end if;
end $$;

-- 2) 마지막으로 저장한 사람 (기존 글은 비어 있음. 계정이 삭제되면 빈 값이 됨)
alter table public.creator_feedback add column if not exists updated_by uuid references public.profiles (id) on delete set null;

-- 3) 첨부 파일 목록 조회: 관리자만
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'att_read') then
    alter policy att_read on storage.objects to authenticated using (bucket_id = 'attachments' and public.is_admin());
  else
    raise notice 'att_read 규칙이 없습니다. 아래 확인용 조회로 저장소 규칙을 확인하세요.';
  end if;
end $$;

notify pgrst, 'reload schema';

-- ─ 열람자 등록 (정산 세션에서 실행. <계정 ID>는 profiles 표의 id) ─
-- insert into public.insight_viewers (user_id) values ('<계정 ID>') on conflict (user_id) do nothing;
-- 「마지막 저장」에 나올 이름 (비어 있으면 열람자에게는 「운영진」 / 「ah!channel」로 표시):
-- update public.profiles set display_name = '<표시 이름>' where id = '<계정 ID>';

-- ─ 확인용 (데이터 변경 없음) ─
-- select policyname, cmd, roles, qual from pg_policies where schemaname = 'storage' and tablename = 'objects';
--   → att_read 가 {authenticated} 이고 조건에 is_admin() 이 있어야 함.
--   → attachments 의 SELECT 를 누구나 허용하는 다른 규칙이 남아 있으면 목록이 계속 열려 있는 것이므로 알려 주세요.
-- select count(*) from creator_feedback;   -- 실행 전과 같아야 함

-- ─ 되돌리는 방법 ─
-- 열람만 멈추기  : Table Editor → insight_viewers 에서 그 사람의 줄을 지움 (바로 막힘)
-- 3번 되돌리기   : alter policy att_read on storage.objects to public using (bucket_id = 'attachments');
-- 1·2번은 남겨 둬도 다른 화면에 영향이 없으므로 되돌릴 필요가 없습니다.
