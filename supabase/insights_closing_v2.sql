-- 월 마감 기록 고치기 (요청서 ⑩-A) — 칸 추가 + 함수 2개 교체 + 2026-11 행의 「받은 시각」 채우기만. DROP/DELETE 없음. 다시 실행해도 안전.
-- 전제: ig_insights_v4.sql, insights_archive.sql 실행 완료.
--
-- ⚠ 실행 순서 (정산 세션에서)
--   ① 사이트 배포가 끝난 것을 확인 → ② 이 파일 실행 → ③ 꺼 둔 마감 저장 권한 다시 켜기
--   이 파일을 실행하기 전에는 월 마감 저장만 건너뜀. 매일 수집·과거분 수집·화면은 그대로 동작함.
--   이 파일은 마감 저장 권한을 켜거나 끄지 않음 (③은 따로).

-- ── 1) 월 마감 기록: 값이 며칠치인지 + 팔로우·언팔로우 ──
alter table public.creator_month_closings add column if not exists views_days int; -- 조회수에 들어간 날 수 (일별 합계면 그 달 날 수, 월간 값이면 최대 30)
alter table public.creator_month_closings add column if not exists reach_days int; -- 도달·반응한 계정 수가 덮은 날 수 (31일인 달은 30)
alter table public.creator_month_closings add column if not exists follows    int; -- 일별 합계. 하루라도 값이 없으면 비움 (0이 아님)
alter table public.creator_month_closings add column if not exists unfollows  int;

-- ── 2) 월간 값을 받은 시각: 확정된 뒤에 받은 값인지 알아보는 데 씀 ──
alter table public.creator_account_snapshots add column if not exists metrics_captured_at timestamptz;
-- 지금 있는 2026-11 행은 모두 12/15 이후에 받은 값. 비어 있을 때만 채움
update public.creator_account_snapshots set metrics_captured_at = '2026-12-15T00:00:00+09:00' where metrics_month = '2026-11' and metrics_captured_at is null;

-- ── 3) 합치기: PR 카드가 「예정」이면 투고 완료로 바꾸고, 투고일이 비어 있으면 일반 투고의 투고일을 넣음 ──
-- (수집 코드가 PR 카드에 게시물을 연결할 때와 같은 규칙. 나머지는 ig_insights_v4.sql 과 같음)
-- PR 카드의 kind·브랜드·제목·year_month·sched, 이미 있는 투고일, 취소된 카드는 건드리지 않음.
create or replace function public.ccos_merge_ig_duplicates() returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  q record; o public.contents; p public.contents; v_moved jsonb;
  merged jsonb := '[]'; skipped jsonb := '[]'; failed jsonb := '[]';
begin
  for q in select * from public.ccos_ig_duplicate_pairs() order by own_id, pr_id loop
    if q.blocked is not null then
      skipped := skipped || jsonb_build_object('pr', q.pr_id, 'own', q.own_id, 'reason', q.blocked);
      continue;
    end if;
    begin
      perform 1 from public.contents where id in (q.pr_id, q.own_id) order by id for update;
      select * into o from public.contents where id = q.own_id;
      select * into p from public.contents where id = q.pr_id;
      if p.status::text = 'canceled' or p.ig_media_id is not null or o.ig_media_id is null then -- 쌍을 찾은 뒤에 취소되거나 이미 연결된 경우
        skipped := skipped || jsonb_build_object('pr', q.pr_id, 'own', q.own_id, 'reason', '그 사이에 바뀜');
        continue;
      end if;
      -- 같은 시각의 행이 PR 카드에도 있으면: PR 쪽 빈 칸만 채움 (일반 투고 쪽 행은 그대로 남김)
      update public.content_metric_snapshots p2 set
          views = coalesce(p2.views, s.views), reach = coalesce(p2.reach, s.reach), likes = coalesce(p2.likes, s.likes), comments = coalesce(p2.comments, s.comments),
          saved = coalesce(p2.saved, s.saved), shares = coalesce(p2.shares, s.shares), follows = coalesce(p2.follows, s.follows), avg_watch_time = coalesce(p2.avg_watch_time, s.avg_watch_time),
          reposts = coalesce(p2.reposts, s.reposts), skip_rate = coalesce(p2.skip_rate, s.skip_rate), profile_visits = coalesce(p2.profile_visits, s.profile_visits)
        from public.content_metric_snapshots s
       where p2.content_id = q.pr_id and s.content_id = q.own_id and s.captured_at = p2.captured_at;
      with mv as (
        update public.content_metric_snapshots s set content_id = q.pr_id
         where s.content_id = q.own_id
           and not exists (select 1 from public.content_metric_snapshots p2 where p2.content_id = q.pr_id
                            and (p2.captured_at = s.captured_at or (s.milestone in ('d7','d30') and p2.milestone = s.milestone)))
        returning s.id
      ) select coalesce(jsonb_agg(id), '[]') into v_moved from mv;
      update public.contents set ig_media_id = null, status = 'canceled', merged_into = q.pr_id,
             merged_info = jsonb_build_object('media_id', o.ig_media_id, 'at', now(), 'moved', v_moved,
                             'before', jsonb_build_object('status', p.status, 'published_at', p.published_at, 'posted_at', p.posted_at)) -- PR 카드의 합치기 전 값 (되돌리기용)
       where id = q.own_id;
      update public.contents set ig_media_id = o.ig_media_id, posted_at = coalesce(posted_at, o.posted_at),
             status = 'uploaded', published_at = coalesce(published_at, o.published_at),
             thumbnail_url = coalesce(nullif(thumbnail_url, ''), o.thumbnail_url)
       where id = q.pr_id;
      merged := merged || jsonb_build_object('pr', q.pr_id, 'own', q.own_id, 'moved', jsonb_array_length(v_moved));
    exception when others then
      failed := failed || jsonb_build_object('pr', q.pr_id, 'own', q.own_id, 'error', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('merged', merged, 'skipped', skipped, 'failed', failed);
end $$;

-- ── 4) 되돌리기 (한 쌍): 옮긴 지표·게시물 연결과 함께 PR 카드의 상태·투고일도 합치기 전으로. 다음 날 다시 합쳐지지 않게 표시함 ──
--   select public.ccos_unmerge_ig_duplicate('일반 투고 id');
-- 합친 뒤에 사람이 투고일을 고쳤거나 카드를 취소했으면 그 값은 그대로 둠. 이 파일 실행 전에 합친 쌍은 합치기 전 기록이 없어 예전처럼 연결만 풂.
create or replace function public.ccos_unmerge_ig_duplicate(p_own uuid) returns text
language plpgsql volatile security definer set search_path = public as $$
declare o public.contents; b jsonb;
begin
  select * into o from public.contents where id = p_own for update;
  if o.merged_info is null or o.merged_info ? 'keep_apart' or o.merged_into is null then return '합친 기록이 없습니다'; end if;
  b := o.merged_info->'before';
  update public.content_metric_snapshots set content_id = p_own
   where content_id = o.merged_into and id in (select x::uuid from jsonb_array_elements_text(o.merged_info->'moved') x);
  update public.contents c set ig_media_id = null,
         status       = case when b->>'status' = 'planned' and c.status = 'uploaded' then 'planned' else c.status end,
         published_at = case when b ? 'published_at' and b->>'published_at' is null and (o.published_at is null or c.published_at = o.published_at) then null else c.published_at end,
         posted_at    = case when b ? 'posted_at' then (b->>'posted_at')::timestamptz else c.posted_at end
   where c.id = o.merged_into and c.ig_media_id = o.merged_info->>'media_id';
  update public.contents set ig_media_id = o.merged_info->>'media_id', status = 'uploaded', merged_into = null,
         merged_info = o.merged_info || jsonb_build_object('keep_apart', true, 'pr', o.merged_into) where id = p_own;
  return '되돌림';
end $$;

-- 위 함수들은 서버(service_role)와 SQL Editor에서만 실행 가능 (ig_insights_v4.sql 과 같음)
revoke all on function public.ccos_merge_ig_duplicates()      from public, anon, authenticated;
revoke all on function public.ccos_unmerge_ig_duplicate(uuid) from public, anon, authenticated;
grant execute on function public.ccos_merge_ig_duplicates()   to service_role;

notify pgrst, 'reload schema'; -- 새 칸을 사이트가 바로 알아보게 함

-- ── 실행 뒤 확인 (읽기만 함. 한 줄씩 따로 실행) ──
-- ① 11월 행의 받은 시각: total 과 filled 가 같으면 정상
--   select count(*) as total, count(metrics_captured_at) as filled from public.creator_account_snapshots where metrics_month = '2026-11';
-- ② 월 마감 실행 결과 (권한을 켠 다음 날 05:20 이후): ready 가 true 이고 error 가 없으면 정상. saved 는 그날 저장한 줄 수, waiting 은 아직 기다리는 줄 수
--   select started_at, log->'closings' as closings from public.ig_collect_runs where job = 'archive' order by started_at desc limit 3;
-- ③ 12월 월간 값을 다시 받은 시각: 2027-01-03 04:00 수집 뒤에 그날로 바뀌면 정상
--   select creator_id, metrics_captured_at from public.creator_account_snapshots where metrics_month = '2026-12' order by metrics_captured_at;
-- ④ 저장된 마감: 화면의 「계정 성과 (월간)」 카드, 데이터 받기의 「월별」 시트와 비교
--   select c.name, m.month, m.views, m.views_days, m.reach, m.reach_days, m.follows, m.unfollows, m.retro from public.creator_month_closings m join public.creators c on c.id = m.creator_id order by m.month, c.name;
-- ⑤ 이 파일을 실행하기 전에 합쳐져 「예정」으로 남은 카드가 있는지 (이 파일은 그 카드를 고치지 않음)
--   select id, creator_id, product, year_month, published_at from public.contents where kind <> 'own' and status = 'planned' and ig_media_id is not null;
