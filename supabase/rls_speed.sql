-- cc-os 화면 조회 속도: 권한 확인을 「한 줄마다」가 아니라 「조회 한 번에 한 번만」 하게 함 (2026-12-25 18:21 운영 DB에 실행함)
-- · 누가 무엇을 볼 수 있는지는 바뀌지 않음 (확인하는 함수도 그대로, 부르는 횟수만 줄어듦)
-- · 데이터는 바꾸지 않음. 여러 번 실행해도 결과가 같음
alter policy contents_admin   on public.contents using ((select public.is_admin())) with check ((select public.is_admin()));
alter policy contents_creator on public.contents using (creator_id = (select public.my_creator_id()));
alter policy metrics_admin    on public.content_metric_snapshots using ((select public.is_admin())) with check ((select public.is_admin()));
alter policy metrics_creator  on public.content_metric_snapshots using (content_id in (select c.id from public.contents c where c.creator_id = (select public.my_creator_id())));
