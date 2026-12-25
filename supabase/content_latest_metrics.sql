-- 게시물마다 최신 지표 한 줄. 항목마다 값이 있는 가장 최근 값을 씀 (화면의 latestByContent와 같은 규칙)
-- security_invoker = true: 보는 사람의 조회 권한을 그대로 따름. 빠지면 CC가 다른 CC의 값을 볼 수 있으므로 지우지 말 것
create or replace view public.content_latest_metrics with (security_invoker = true) as
select s.content_id as id, s.content_id, max(s.captured_at) as captured_at,
  (array_agg(s.views          order by s.captured_at desc) filter (where s.views          is not null))[1] as views,
  (array_agg(s.reach          order by s.captured_at desc) filter (where s.reach          is not null))[1] as reach,
  (array_agg(s.likes          order by s.captured_at desc) filter (where s.likes          is not null))[1] as likes,
  (array_agg(s.comments       order by s.captured_at desc) filter (where s.comments       is not null))[1] as comments,
  (array_agg(s.saved          order by s.captured_at desc) filter (where s.saved          is not null))[1] as saved,
  (array_agg(s.shares         order by s.captured_at desc) filter (where s.shares         is not null))[1] as shares,
  (array_agg(s.avg_watch_time order by s.captured_at desc) filter (where s.avg_watch_time is not null))[1] as avg_watch_time,
  (array_agg(s.source         order by s.captured_at desc) filter (where s.reach          is not null))[1] as source
from public.content_metric_snapshots s group by s.content_id;
revoke all on public.content_latest_metrics from anon, authenticated;
grant select on public.content_latest_metrics to authenticated, service_role;
