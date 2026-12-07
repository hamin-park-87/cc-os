-- cc-os 안전장치 (정기체크가 Supabase SQL을 「항상 허용」으로 쓰는 것에 대비)
-- ① 변경 기록기: deals 표의 모든 수정·추가·삭제를 누가/언제/전후 값까지 deal_audit 에 자동 기록
-- ② 매일 자동 백업: 매일 03:10 JST 에 deals·creators 표를 backup 스키마로 복사, 7일치 보관
-- ③ 이상 감지: ccos_audit_alerts() — 함수를 거치지 않은 직접 변경·대량 변경을 찾아 줌
-- 기존 데이터는 바꾸지 않음. 다시 실행해도 안전.

-- ── ① 변경 기록기 ─────────────────────────────
create table if not exists public.deal_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  db_user text not null default current_user,      -- postgres=커넥터 직접 / service_role=사이트 서버 / authenticated=관리자 화면
  via text,                                         -- 'sync' = 정기체크 함수 경유
  op text not null,                                 -- INSERT / UPDATE / DELETE
  deal_id uuid,
  pr_seq int,
  changed jsonb,                                    -- 바뀐 칸만 {칸: [이전, 이후]}
  old_row jsonb                                     -- 삭제·수정 전 전체 행(되돌리기용)
);
create index if not exists deal_audit_at_idx on public.deal_audit (at desc);
alter table public.deal_audit enable row level security;
drop policy if exists deal_audit_admin_read on public.deal_audit;
create policy deal_audit_admin_read on public.deal_audit for select using (public.is_admin());

create or replace function public.deal_audit_trg() returns trigger language plpgsql security definer set search_path = public as $$
declare diff jsonb := '{}'; k text; o jsonb; n jsonb;
begin
  if tg_op = 'UPDATE' then
    o := to_jsonb(old); n := to_jsonb(new);
    for k in select jsonb_object_keys(n) loop
      if (o->k) is distinct from (n->k) then diff := diff || jsonb_build_object(k, jsonb_build_array(o->k, n->k)); end if;
    end loop;
    if diff = '{}'::jsonb then return new; end if;
  end if;
  insert into public.deal_audit (db_user, via, op, deal_id, pr_seq, changed, old_row)
  values (current_user, nullif(current_setting('ccos.via', true), ''), tg_op,
          coalesce(new.id, old.id), coalesce(new.pr_seq, old.pr_seq),
          case when tg_op = 'UPDATE' then diff else null end,
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) else null end);
  return coalesce(new, old);
end $$;

drop trigger if exists deal_audit_trg on public.deals;
create trigger deal_audit_trg after insert or update or delete on public.deals
  for each row execute function public.deal_audit_trg();

-- 정기체크 함수가 "함수 경유" 표시를 남기도록 (트랜잭션 동안만 유효)
create or replace function public.ccos_mark_via() returns void language sql as $$
  select set_config('ccos.via', 'sync', true); $$;

-- ── ② 매일 자동 백업 (7일치) ───────────────────
create schema if not exists backup;
revoke all on schema backup from public, anon, authenticated;

create or replace function public.ccos_daily_backup() returns text language plpgsql security definer set search_path = public as $$
declare tag text := to_char(now() at time zone 'Asia/Tokyo', 'YYYYMMDD'); r record;
begin
  execute format('drop table if exists backup.%I', 'deals_' || tag);
  execute format('create table backup.%I as select * from public.deals', 'deals_' || tag);
  execute format('drop table if exists backup.%I', 'creators_' || tag);
  execute format('create table backup.%I as select * from public.creators', 'creators_' || tag);
  for r in select tablename from pg_tables where schemaname = 'backup'
           and right(tablename, 8) ~ '^\d{8}$'
           and to_date(right(tablename, 8), 'YYYYMMDD') < (now() at time zone 'Asia/Tokyo')::date - 7 loop
    execute format('drop table backup.%I', r.tablename);
  end loop;
  return 'backup ' || tag;
end $$;

create extension if not exists pg_cron;
select cron.unschedule('ccos_daily_backup') where exists (select 1 from cron.job where jobname = 'ccos_daily_backup');
select cron.schedule('ccos_daily_backup', '10 18 * * *', 'select public.ccos_daily_backup()');  -- 18:10 UTC = 03:10 JST

-- ── ③ 이상 감지 ────────────────────────────────
-- 기본: 최근 1일. 결과가 빈 배열이면 이상 없음.
create or replace function public.ccos_audit_alerts(since interval default interval '1 day') returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    -- 커넥터(postgres)로 함수를 거치지 않고 직접 바꾼 것
    select jsonb_build_object('kind', '직접 변경(함수 미경유)', 'at', at, 'op', op,
             'prNo', 'PR-' || lpad(pr_seq::text, 3, '0'), 'changed', changed) as x
      from public.deal_audit
     where at > now() - since and db_user = 'postgres' and via is distinct from 'sync'
    union all
    -- 삭제
    select jsonb_build_object('kind', '삭제', 'at', at, 'db_user', db_user, 'prNo', 'PR-' || lpad(pr_seq::text, 3, '0'))
      from public.deal_audit where at > now() - since and op = 'DELETE'
    union all
    -- 금액·정산 칸 변경 (정기체크가 바꾸면 안 되는 칸)
    select jsonb_build_object('kind', '금액 칸 변경', 'at', at, 'db_user', db_user, 'prNo', 'PR-' || lpad(pr_seq::text, 3, '0'),
             'fields', (select jsonb_agg(k) from jsonb_object_keys(changed) k where k ~ '^(fee|tax|share_|amount|paid|invoice)'))
      from public.deal_audit
     where at > now() - since and op = 'UPDATE' and via = 'sync'
       and exists (select 1 from jsonb_object_keys(changed) k where k ~ '^(fee|tax|share_|amount|paid|invoice)')
    union all
    -- 대량 변경 (하루 30건 이상)
    select jsonb_build_object('kind', '대량 변경', 'day', d, 'count', c)
      from (select date_trunc('day', at at time zone 'Asia/Tokyo') d, count(*) c
              from public.deal_audit where at > now() - since group by 1 having count(*) >= 30) t
  ) s;
$$;

revoke all on function public.deal_audit_trg() from public, anon, authenticated;
revoke all on function public.ccos_mark_via() from public, anon, authenticated;
revoke all on function public.ccos_daily_backup() from public, anon, authenticated;
revoke all on function public.ccos_audit_alerts(interval) from public, anon, authenticated;
