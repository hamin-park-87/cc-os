-- 인사이트 v4 데이터 정리 (요청서 ⑦ 1-2 성별 재계산, 1-3 중복 합치기). DROP/DELETE 없음. 다시 실행해도 안전.
-- 전제: ig_insights_v4.sql 실행 완료 + 새 코드 배포 완료.
--   ⚠️ 배포 전에 실행하지 마세요: 옛 화면은 숨긴 일반 투고(canceled)를 목록에서 빼지 않습니다.
-- 실행 방법: 「A. 확인」의 조회문을 하나씩 실행해 건수를 본 뒤, 「B. 실행」을 실행.

-- ═════════════ A. 확인 (데이터를 바꾸지 않음) ═════════════

-- A-1) 합칠 쌍 / 합치지 않는 쌍 건수 (2026-12-24 기준 전체 51쌍 예상)
select coalesce(blocked, '합칠 수 있음') as 구분, count(*) as 건수 from public.ccos_ig_duplicate_pairs() group by 1 order by 2 desc;

-- A-2) 쌍별 상세. 「PR 투고일」이 비었거나 상태가 uploaded가 아닌 카드는 합친 뒤 따로 확인 (합치기는 투고일·상태를 바꾸지 않음.
--      단, 투고일이 비어 있는 PR 카드는 다음 자동 수집 때 인스타 투고일로 채워짐 = 그 달 투고 건수에 들어갈 수 있음)
select cr.code as cc, cr.name, p.product as pr_카드, p.status as pr_상태, p.published_at::date as pr_투고일, o.published_at::date as 일반_투고일,
       (select count(*) from public.content_metric_snapshots s where s.content_id = o.id) as 옮길_지표행,
       (select count(*) from public.content_metric_snapshots s where s.content_id = p.id) as pr_지표행, d.blocked as 합치지_않는_이유, d.pr_id, d.own_id
  from public.ccos_ig_duplicate_pairs() d
  join public.contents p on p.id = d.pr_id join public.contents o on o.id = d.own_id join public.creators cr on cr.id = d.creator_id
 order by cr.code, o.published_at;

-- A-3) 성별을 다시 계산할 행 (전 → 후). 요청서 1-2 표와 비교
with g as (
  select a.id, a.creator_id, a.date, a.female_pct, sum((r->>'value')::numeric) as total,
         sum((r->>'value')::numeric) filter (where upper(r->'dimension_values'->>x.gi) = 'F') as f,
         sum((r->>'value')::numeric) filter (where upper(r->'dimension_values'->>x.gi) = 'M') as m
    from public.audience_snapshots a
    cross join lateral (select a.raw->0->'total_value'->'breakdowns'->0 as bd) b
    cross join lateral (select (select (k.ord - 1)::int from jsonb_array_elements_text(b.bd->'dimension_keys') with ordinality k(v, ord) where k.v = 'gender') as gi) x
    cross join lateral jsonb_array_elements(b.bd->'results') r
   where x.gi is not null group by a.id
)
select c.code, c.name, g.date, g.female_pct as 지금, round(g.f * 100 / nullif(coalesce(g.f, 0) + coalesce(g.m, 0), 0)) as 고친_값,
       round((g.total - coalesce(g.f, 0) - coalesce(g.m, 0)) * 100 / nullif(g.total, 0)) as 미확인
  from g join public.creators c on c.id = g.creator_id order by c.code, g.date desc;

-- A-4) 월별 PR 투고 건수 — B 실행 전후로 같아야 함 (결과를 복사해 두고 B 실행 후 다시 비교)
select to_char(published_at at time zone 'UTC', 'YYYY-MM') as 월, kind, count(*) from public.contents
 where status = 'uploaded' and kind <> 'own' group by 1, 2 order by 1, 2;

-- ═════════════ B. 실행 ═════════════

-- B-1) 여성 비율 다시 계산: 여성 ÷ (여성+남성), 미확인 비율은 따로 (원본 raw 가 있는 행만)
with g as (
  select a.id, sum((r->>'value')::numeric) as total,
         coalesce(sum((r->>'value')::numeric) filter (where upper(r->'dimension_values'->>x.gi) = 'F'), 0) as f,
         coalesce(sum((r->>'value')::numeric) filter (where upper(r->'dimension_values'->>x.gi) = 'M'), 0) as m
    from public.audience_snapshots a
    cross join lateral (select a.raw->0->'total_value'->'breakdowns'->0 as bd) b
    cross join lateral (select (select (k.ord - 1)::int from jsonb_array_elements_text(b.bd->'dimension_keys') with ordinality k(v, ord) where k.v = 'gender') as gi) x
    cross join lateral jsonb_array_elements(b.bd->'results') r
   where x.gi is not null group by a.id
)
update public.audience_snapshots a
   set female_pct = round(g.f * 100 / nullif(g.f + g.m, 0)), gender_unknown_pct = round((g.total - g.f - g.m) * 100 / g.total)
  from g where g.id = a.id and g.total > 0;

-- B-2) PR 카드와 일반 투고 합치기 (매일 04시 자동 수집도 같은 함수를 먼저 실행함). failed 가 비어 있어야 정상
select jsonb_pretty(public.ccos_merge_ig_duplicates());

-- ═════════════ C. 실행 후 확인 ═════════════
-- C-1) A-1 을 다시 실행 → 「합칠 수 있음」이 0건 / A-4 를 다시 실행 → 전과 같음

-- C-2) 투고일의 「월」이 실제와 다른 게시물 목록 (자동으로 고치지 않음. 실제 시각은 수집이 1번 이상 돈 뒤 채워짐)
select c.code, c.name, x.kind, x.product, x.published_at::date as 저장된_투고일, (x.posted_at at time zone 'Asia/Tokyo')::date as 실제_투고일, x.id
  from public.contents x join public.creators c on c.id = x.creator_id
 where x.posted_at is not null and x.published_at is not null and x.status = 'uploaded'
   and to_char(x.posted_at at time zone 'Asia/Tokyo', 'YYYY-MM') <> to_char(x.published_at at time zone 'UTC', 'YYYY-MM')
 order by x.published_at;

-- C-3) 평가 화면에서 조회수 기준이 바뀌는 게시물: D+7 이름으로 저장됐지만 7~10일에 잰 것이 아님 → 최신값을 씀
with d7 as (
  select s.content_id, s.views, s.captured_at,
         (s.captured_at at time zone 'UTC')::date - coalesce((c.posted_at at time zone 'Asia/Tokyo')::date, (c.published_at at time zone 'UTC')::date) as 경과일
    from public.content_metric_snapshots s join public.contents c on c.id = s.content_id where s.milestone = 'd7'
)
select cr.code, cr.name, c.product, d7.경과일, d7.views as 전_조회수,
       (select l.views from public.content_metric_snapshots l where l.content_id = c.id and l.views is not null order by l.captured_at desc limit 1) as 후_조회수
  from d7 join public.contents c on c.id = d7.content_id join public.creators cr on cr.id = c.creator_id
 where d7.경과일 not between 7 and 10 or d7.경과일 is null order by cr.code, d7.경과일;

-- ═════════════ D. 되돌리는 방법 ═════════════
-- 한 쌍만:   select public.ccos_unmerge_ig_duplicate('일반 투고(own) id');
-- 전부:      select id, public.ccos_unmerge_ig_duplicate(id) from public.contents where merged_into is not null;
--            (되돌린 쌍은 매일 수집이 다시 합치지 않음. 다시 합치려면 merged_info 를 null 로 바꾸면 됨)
-- 성별:      옛 계산(여성 ÷ 전체)으로 되돌리기 (반올림 때문에 1% 차이가 날 수 있음. 원본 raw 는 그대로 있음)
--            update public.audience_snapshots set female_pct = round(female_pct * (100 - gender_unknown_pct) / 100.0), gender_unknown_pct = null where gender_unknown_pct is not null;
--            단, 새 코드는 raw 로 직접 계산하므로 화면 값은 되돌아가지 않음. 옛 코드로 롤백할 때만 필요
