-- 인사이트 v4 (요청서 ⑦) — 표·칸·함수 추가만. 기존 데이터는 바꾸지 않음. DROP/DELETE 없음. 다시 실행해도 안전.
-- 실행 순서: ① 이 파일(머지 직전 또는 직후) → ② 배포 확인 → ③ ig_insights_v4_data.sql
-- 전제: ig_insights_v3.sql 실행 완료.
-- 실행 전에도 사이트와 기존 수집은 동작함 (새 칸을 못 쓰면 기존 칸만으로 저장).

-- ── 1) 게시물: 실제 투고 시각 + 합친 기록 ──
alter table public.contents add column if not exists posted_at   timestamptz;  -- 인스타가 준 실제 투고 시각 (다음 수집 때 채워짐). published_at 은 그대로 둠
alter table public.contents add column if not exists merged_into uuid;         -- 이 일반 투고(own)가 합쳐진 PR 카드 id
alter table public.contents add column if not exists merged_info jsonb;        -- 되돌리기용 기록 (게시물 ID, 옮긴 지표 행)
do $$ begin
  alter table public.contents add constraint contents_merged_into_fk foreign key (merged_into) references public.contents(id) on delete set null;
exception when duplicate_object then null; end $$;

-- ── 2) 게시물 지표: 제때(D+7·D+30) 못 잰 값 표시 ──
-- milestone 칸에는 d7/d30/periodic 만 들어가는 규칙이 있어(지우지 않음), 늦게 잰 값은 milestone을 비우고 이 칸으로 표시
alter table public.content_metric_snapshots add column if not exists is_late boolean;

-- ── 3) 구성: 성별 미확인 비율 + 반응한 사람 구성 ──
alter table public.audience_snapshots add column if not exists gender_unknown_pct         int;   -- 전체 중 성별 미확인(U) %. female_pct 는 여성 ÷ (여성+남성)
alter table public.audience_snapshots add column if not exists engaged_female_pct         int;
alter table public.audience_snapshots add column if not exists engaged_gender_unknown_pct int;
alter table public.audience_snapshots add column if not exists engaged_ages               jsonb;
alter table public.audience_snapshots add column if not exists engaged_raw                jsonb;
alter table public.audience_snapshots add column if not exists engaged_timeframe          text;  -- 인스타에서 실제로 된 기간 이름

-- ── 4) 계정 일별 지표 ──
create table if not exists public.creator_daily_metrics (
  creator_id         uuid not null references public.creators on delete cascade,
  date               date not null,            -- 일본 날짜
  follows            int,
  unfollows          int,
  reach              int,                      -- 하루 도달. 더해서 기간 도달로 쓰지 않음(같은 사람이 겹침)
  views              int,
  accounts_engaged   int,
  total_interactions int,
  captured_at        timestamptz not null default now(),
  primary key (creator_id, date)
);
alter table public.creator_daily_metrics enable row level security;
-- 운영진 전체, CC는 본인만 보기. 쓰기는 서버만. 브랜드는 정책이 없으므로 볼 수 없음
do $$ begin
  create policy cdm_admin on public.creator_daily_metrics for select to authenticated using (is_admin());
exception when duplicate_object then null; end $$;
do $$ begin
  create policy cdm_self on public.creator_daily_metrics for select to authenticated using (creator_id = my_creator_id());
exception when duplicate_object then null; end $$;

-- ── 5) 수집 진행 기록 (시간이 모자라면 다음 날 이어서, 오래 밀린 CC부터) ──
alter table public.ig_accounts add column if not exists last_recent_at      timestamptz; -- 최근 14일 게시물 수집 완료
alter table public.ig_accounts add column if not exists last_daily_at       timestamptz; -- 일별 지표 수집 완료
alter table public.ig_accounts add column if not exists daily_backfill_date date;        -- 일별 지표 과거분: 여기까지 거슬러 받음
alter table public.ig_accounts add column if not exists daily_backfill_done boolean not null default false;
alter table public.ig_accounts add column if not exists last_story_at       timestamptz; -- 스토리 수집 완료
alter table public.ig_accounts add column if not exists story_error         text;        -- 스토리 수집 실패 사유 (성공하면 비움)

-- 자동 수집 실행 기록 (운영진만 보기). 오류·합친 결과·걸린 시간. 토큰은 들어가지 않음
create table if not exists public.ig_collect_runs (
  id          bigint generated always as identity primary key,
  job         text not null,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  log         jsonb
);
alter table public.ig_collect_runs enable row level security;
do $$ begin
  create policy icr_admin on public.ig_collect_runs for select to authenticated using (is_admin());
exception when duplicate_object then null; end $$;

-- ── 6) 스토리 성과 (이미지·영상은 저장하지 않음, 답장 수는 일본에서 항상 0이라 저장하지 않음) ──
create table if not exists public.ig_story_metrics (
  creator_id     uuid not null references public.creators on delete cascade,
  story_id       text not null,
  posted_at      timestamptz,
  views          int,
  reach          int,
  shares         int,
  profile_visits int,
  follows        int,
  tap_forward    int,               -- 다음으로 넘김
  tap_back       int,               -- 되돌려 봄
  tap_exit       int,               -- 나감
  swipe_forward  int,               -- 다음 계정으로 넘김
  insufficient   boolean not null default false, -- 시청자 5명 미만 → 「데이터 부족」
  captured_at    timestamptz not null default now(),
  primary key (creator_id, story_id)
);
create index if not exists ism_creator_posted_idx on public.ig_story_metrics (creator_id, posted_at desc);
alter table public.ig_story_metrics enable row level security;
do $$ begin
  create policy ism_admin on public.ig_story_metrics for select to authenticated using (is_admin());
exception when duplicate_object then null; end $$;
do $$ begin
  create policy ism_self on public.ig_story_metrics for select to authenticated using (creator_id = my_creator_id());
exception when duplicate_object then null; end $$;

-- ── 7) PR 카드와 같은 게시물인 일반 투고(own) 찾기 ──
-- blocked 가 비어 있으면 합칠 수 있음. 아니면 합치지 않는 이유.
create or replace function public.ccos_ig_duplicate_pairs()
returns table (pr_id uuid, own_id uuid, creator_id uuid, code text, blocked text)
language sql stable security definer set search_path = public as $$
  with c as (
    select x.id, x.creator_id, x.kind::text as kind, x.ig_media_id, x.deal_id, x.merged_info,
           (regexp_match(x.permalink, 'instagram\.com/(?:share/)?(?:reel|reels|p|tv)/([A-Za-z0-9_-]+)', 'i'))[1] as code
      from public.contents x where x.status::text <> 'canceled'
  ), pairs as (
    select p.id as pr_id, o.id as own_id, o.creator_id, o.code, p.ig_media_id as pr_media, o.deal_id as own_deal, o.merged_info,
           count(*) over (partition by p.id) as n_own, count(*) over (partition by o.id) as n_pr
      from c o join c p on p.creator_id = o.creator_id and p.code = o.code and p.kind <> 'own'
     where o.kind = 'own' and o.ig_media_id is not null and o.code is not null
  )
  select q.pr_id, q.own_id, q.creator_id, q.code, nullif(concat_ws(', ',
      case when q.n_own > 1 or q.n_pr > 1 then '같은 링크의 카드가 여러 개' end,
      case when q.pr_media is not null then 'PR 카드에 다른 게시물이 이미 연결됨' end,
      case when q.merged_info ? 'keep_apart' then '되돌린 쌍 (다시 합치지 않음)' end,
      case when q.own_deal is not null or exists (select 1 from public.deals d where d.content_id = q.own_id) then 'deals가 일반 투고를 가리킴' end,
      case when exists (select 1 from public.secondary_usage_requests s where s.content_id = q.own_id) then 'secondary_usage_requests가 일반 투고를 가리킴' end,
      case when exists (select 1 from public.content_insight_requests r where r.content_id = q.own_id) then 'content_insight_requests가 일반 투고를 가리킴' end
    ), '') from pairs q;
$$;

-- ── 8) 합치기: 지표를 PR 카드로 옮기고, 일반 투고는 삭제하지 않고 canceled 로 숨김 ──
-- PR 카드의 kind·브랜드·제목·year_month·sched·published_at·status 는 건드리지 않음.
-- 한 쌍씩 따로 처리(한 쌍이 실패하면 그 쌍만 원래대로). 다시 실행해도 이미 합친 쌍은 바뀌지 않음.
create or replace function public.ccos_merge_ig_duplicates() returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  q record; o public.contents; v_moved jsonb;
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
      -- 같은 시각의 행이 PR 카드에도 있으면: PR 쪽 빈 칸만 채움 (일반 투고 쪽 행은 그대로 남김)
      update public.content_metric_snapshots p set
          views = coalesce(p.views, s.views), reach = coalesce(p.reach, s.reach), likes = coalesce(p.likes, s.likes), comments = coalesce(p.comments, s.comments),
          saved = coalesce(p.saved, s.saved), shares = coalesce(p.shares, s.shares), follows = coalesce(p.follows, s.follows), avg_watch_time = coalesce(p.avg_watch_time, s.avg_watch_time),
          reposts = coalesce(p.reposts, s.reposts), skip_rate = coalesce(p.skip_rate, s.skip_rate), profile_visits = coalesce(p.profile_visits, s.profile_visits)
        from public.content_metric_snapshots s
       where p.content_id = q.pr_id and s.content_id = q.own_id and s.captured_at = p.captured_at;
      with mv as (
        update public.content_metric_snapshots s set content_id = q.pr_id
         where s.content_id = q.own_id
           and not exists (select 1 from public.content_metric_snapshots p where p.content_id = q.pr_id
                            and (p.captured_at = s.captured_at or (s.milestone in ('d7','d30') and p.milestone = s.milestone)))
        returning s.id
      ) select coalesce(jsonb_agg(id), '[]') into v_moved from mv;
      update public.contents set ig_media_id = null, status = 'canceled', merged_into = q.pr_id,
             merged_info = jsonb_build_object('media_id', o.ig_media_id, 'at', now(), 'moved', v_moved)
       where id = q.own_id;
      update public.contents set ig_media_id = o.ig_media_id, posted_at = coalesce(posted_at, o.posted_at),
             thumbnail_url = coalesce(nullif(thumbnail_url, ''), o.thumbnail_url)
       where id = q.pr_id;
      merged := merged || jsonb_build_object('pr', q.pr_id, 'own', q.own_id, 'moved', jsonb_array_length(v_moved));
    exception when others then
      failed := failed || jsonb_build_object('pr', q.pr_id, 'own', q.own_id, 'error', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('merged', merged, 'skipped', skipped, 'failed', failed);
end $$;

-- 되돌리기 (한 쌍): 옮긴 지표·게시물 연결을 일반 투고로 되돌림. 다음 날 다시 합쳐지지 않게 표시함.
--   select public.ccos_unmerge_ig_duplicate('일반 투고 id');
create or replace function public.ccos_unmerge_ig_duplicate(p_own uuid) returns text
language plpgsql volatile security definer set search_path = public as $$
declare o public.contents;
begin
  select * into o from public.contents where id = p_own for update;
  if o.merged_info is null or o.merged_info ? 'keep_apart' or o.merged_into is null then return '합친 기록이 없습니다'; end if;
  update public.content_metric_snapshots set content_id = p_own
   where content_id = o.merged_into and id in (select x::uuid from jsonb_array_elements_text(o.merged_info->'moved') x);
  update public.contents set ig_media_id = null where id = o.merged_into and ig_media_id = o.merged_info->>'media_id';
  update public.contents set ig_media_id = o.merged_info->>'media_id', status = 'uploaded', merged_into = null,
         merged_info = o.merged_info || jsonb_build_object('keep_apart', true, 'pr', o.merged_into) where id = p_own;
  return '되돌림';
end $$;

-- ── 9) 게시물별 최신 지표 (항목마다 값이 있는 가장 최근 값) — 운영진 화면 서버 계산용 ──
create or replace function public.ccos_latest_metrics(p_ids uuid[])
returns table (content_id uuid, captured_at timestamptz, views int, reach int, likes int, comments int, saved int, shares int, avg_watch_time numeric, skip_rate numeric)
language sql stable security definer set search_path = public as $$
  select s.content_id, max(s.captured_at),
    (array_agg(s.views          order by s.captured_at desc) filter (where s.views          is not null))[1],
    (array_agg(s.reach          order by s.captured_at desc) filter (where s.reach          is not null))[1],
    (array_agg(s.likes          order by s.captured_at desc) filter (where s.likes          is not null))[1],
    (array_agg(s.comments       order by s.captured_at desc) filter (where s.comments       is not null))[1],
    (array_agg(s.saved          order by s.captured_at desc) filter (where s.saved          is not null))[1],
    (array_agg(s.shares         order by s.captured_at desc) filter (where s.shares         is not null))[1],
    (array_agg(s.avg_watch_time order by s.captured_at desc) filter (where s.avg_watch_time is not null))[1],
    (array_agg(s.skip_rate      order by s.captured_at desc) filter (where s.skip_rate      is not null))[1]
  from public.content_metric_snapshots s where s.content_id = any(p_ids) group by s.content_id;
$$;

-- 위 함수들은 서버(service_role)와 SQL Editor에서만 실행 가능
revoke all on function public.ccos_ig_duplicate_pairs()          from public, anon, authenticated;
revoke all on function public.ccos_merge_ig_duplicates()         from public, anon, authenticated;
revoke all on function public.ccos_unmerge_ig_duplicate(uuid)    from public, anon, authenticated;
revoke all on function public.ccos_latest_metrics(uuid[])        from public, anon, authenticated;
grant execute on function public.ccos_merge_ig_duplicates()      to service_role;
grant execute on function public.ccos_latest_metrics(uuid[])     to service_role;

notify pgrst, 'reload schema';
