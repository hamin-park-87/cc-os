-- 인스타 접속 토큰 보호 (요청서 ⑩-B-4)
-- 지금은 로그인한 브라우저에서 ig_accounts 의 접속 토큰 칸까지 읽을 수 있음 (운영진은 전체, CC는 본인 것).
-- 화면이 쓰는 칸만 읽을 수 있게 좁힘. 볼 수 있는 줄(운영진 전체 · CC 본인)과 서버의 자동 수집은 그대로.
--
-- 실행: Supabase → SQL Editor 에 이 파일 전체를 붙여 넣고 Run. 마지막 표가 token = false, screen = true 이면 끝.
--   · 데이터는 바꾸지 않음. 여러 번 실행해도 안전함.
--   · 배포 전·후 언제 실행해도 됨. 실행한 뒤 이전 배포로 되돌려도 화면은 그대로 보임.
--   · 앞으로 화면에서 새 칸을 읽으려면 아래 목록에 넣고 이 파일을 다시 실행한 다음 배포해야 함.
-- 되돌리기(문제가 생겼을 때만): grant select on public.ig_accounts to authenticated;

revoke select on public.ig_accounts from public, anon, authenticated;
-- id: 화면이 목록을 순서대로 읽을 때 쓰는 줄 번호(토큰과 무관). 빼면 연동 상태가 모두 「미연결」로 보임. 나머지는 src/lib/data/supabase.ts 의 IG_COLS 와 같음
grant select (id, creator_id, status, linked_at, expires_at, last_synced_at, fail_count) on public.ig_accounts to authenticated;

-- 확인용 표
select has_column_privilege('authenticated', 'public.ig_accounts', 'token', 'select') as token,
       has_column_privilege('authenticated', 'public.ig_accounts', 'status', 'select')
   and has_column_privilege('authenticated', 'public.ig_accounts', 'fail_count', 'select') as screen;
