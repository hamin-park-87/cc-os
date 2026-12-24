-- 인사이트 과거 데이터 + 아카이빙 (요청서 ⑨) — 표·칸·함수 추가만. 기존 데이터는 바꾸지 않음. DROP/DELETE 없음. 다시 실행해도 안전.
-- 전제: ig_insights_v3.sql, ig_insights_v4.sql, ig_discovery.sql 실행 완료.
--
-- ⚠ 실행 순서: 「사이트 배포가 끝난 뒤」에 실행하세요.
--   이 파일을 실행하면 과거분 수집이 시작됩니다. 평가 화면이 과거분을 빼고 계산하는 코드가 먼저 올라가 있어야
--   평가 숫자가 바뀌지 않습니다. 실행 전에 배포돼도 기존 화면과 매일 수집은 그대로 동작합니다.

-- ── 1) 과거분 채우기: CC별 진행 기록 ──
alter table public.ig_accounts add column if not exists archive_since    date;        -- 목표 시작일. 코드의 시작일이 더 빨라지면 다시 이어서 받음
alter table public.ig_accounts add column if not exists archive_until    date;        -- 계약 종료일 (계약 중이면 비어 있음)
alter table public.ig_accounts add column if not exists archive_date     date;        -- 일별 지표를 여기까지 거슬러 확인함
alter table public.ig_accounts add column if not exists archive_done     boolean not null default false;
alter table public.ig_accounts add column if not exists archive_empty    date[]  not null default '{}'; -- 물어봤지만 인스타가 값을 주지 않은 날 (0으로 채우지 않음)
alter table public.ig_accounts add column if not exists archive_posts_at timestamptz; -- 과거 게시물 지표를 끝낸 시각
alter table public.ig_accounts add column if not exists archive_last_at  timestamptz; -- 마지막으로 과거분을 받은 시각
alter table public.ig_accounts add column if not exists archive_error    text;        -- 마지막 실패 사유 (성공하면 비움). 토큰은 들어가지 않음

-- 과거분 표시: 평가(스코어카드)는 이 표시가 있는 것을 빼고 계산함 → 과거분을 채워도 평가 숫자가 바뀌지 않음
--   content_metric_snapshots.source = 'archive' 도 같은 뜻 (칸은 v3에서 이미 있음)
alter table public.contents                  add column if not exists from_archive   boolean; -- 과거분 채우기에서 새로 찾은 일반 투고
alter table public.creator_account_snapshots add column if not exists metrics_source text;    -- 'archive' = 이 행의 월간 성과는 나중에 소급해서 받은 값

