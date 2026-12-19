-- 계약 관리(契約管理 · 열람 제한) — 2026-12 개발 요청서 ③
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다. (drop·delete 없음, 정책은 없을 때만 만듦)
--
-- 하는 일
--   1) contract_viewers      : 계약 정보를 볼 수 있는 3명 명단 (정책 0개 → 화면·API로는 추가/수정 불가, DB에서만 변경)
--   2) is_contract_viewer()  : 「지금 로그인한 사람이 명단에 있고 계정이 active인가」 (admin 여부와 무관)
--   3) party_contracts       : 계약 1건 = 1행 (CC·미디어·업무위탁·운영)
--      party_contract_events : 조건 변경 이력 (인상·차감·재계약…) — 지울 수 없음
--      contract_view_logs    : 누가 언제 계약 화면/API를 열었는지 (추가만 가능, 조회는 DB에서만)
--   4) RLS: 세 표 모두 is_contract_viewer() 하나로만 열람. anon 권한 없음. is_admin() 안 씀.
--   5) RPC: create_party_contract / register_party_contract_event / apply_due_party_contract_events
--      (한 번에 처리 = 이력 추가 + 현재 값 갱신 + CC면 creators 운영 값 갱신)
--   6) 기존 creators 의 금액·계약서 칸 값을 party_contracts 로 복사 (이미 복사된 CC는 건너뜀)
--
-- 실행 전에도 사이트는 고장 나지 않습니다. (계약 관리 메뉴가 안 보이고, 보수 칸이 「—」로 보일 뿐)
-- creators 의 금액 칸 삭제는 이 파일에 없습니다 → 배포 확인 후 contract_registry_drop_legacy.sql

-- ───────────────────────── 1) 열람자 명단 ─────────────────────────
create table if not exists public.contract_viewers (
  user_id  uuid primary key references auth.users on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.contract_viewers enable row level security;   -- 정책은 일부러 하나도 만들지 않음
revoke all on public.contract_viewers from anon, authenticated, public;

insert into public.contract_viewers (user_id)
select id from auth.users
where lower(email) in ('hmpark@81degree.com', 'tehyoku@81degree.com', 'y-iwakami@81degree.com')
on conflict (user_id) do nothing;

-- ───────────────────────── 2) 권한 판단 함수 ─────────────────────────
create or replace function public.is_contract_viewer() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from contract_viewers v
    join profiles p on p.id = v.user_id
    where v.user_id = auth.uid() and p.status = 'active'
  )
$$;
revoke all on function public.is_contract_viewer() from public, anon;
grant execute on function public.is_contract_viewer() to authenticated, service_role;

-- ───────────────────────── 3) 표 ─────────────────────────
create table if not exists public.party_contracts (
  id                     uuid primary key default gen_random_uuid(),
  category               text not null check (category in ('creator','media','outsourcing','staff')),
  creator_id             uuid references public.creators on delete set null,   -- CC일 때만
  party_code             text,                 -- CC001, ME003, PM003 …
  party_name             text not null,
  status                 text not null default 'active' check (status in ('active','ended','pending')),
  start_date             date,
  end_date               date,
  signed_on              date,                 -- 체결일
  sign_status            text not null default 'unknown' check (sign_status in ('signed','unsigned','unknown')),
  fixed_amount           numeric,              -- 월 고정 보수
  tax_mode               text check (tax_mode is null or tax_mode in ('excl','incl')),
  pay_cycle              text,                 -- 지급 주기
  pr_cap                 int,                  -- PR 상한
  monthly_quota_contract int,                  -- 계약상 월 투고 건수
  shift_per_week         numeric,              -- 출근 일수(주)
  shift_remote           boolean,              -- 리모트 여부
  work_title             text,                 -- 업무명 (업무위탁 탭)
  billing_method         text,                 -- 청구 방식 (업무위탁 탭)
  doc_url                text,                 -- 계약서 링크 (열람 제한 Drive 폴더)
  eformsign_doc_id       text,
  verified_at            timestamptz,          -- (기존 creators.contract_verified_at 복사본)
  verified_by            text,
  note                   text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  updated_by             text
);
create index if not exists party_contracts_category on public.party_contracts(category, end_date);
create index if not exists party_contracts_creator on public.party_contracts(creator_id);

create table if not exists public.party_contract_events (
  id          uuid primary key default gen_random_uuid(),
  contract_id uuid not null references public.party_contracts on delete restrict,
  event_date  date not null,
  event_type  text not null check (event_type in ('initial','raise','cut','renewal','change','end')),
  changes     jsonb not null default '{}'::jsonb,   -- {"fixed_amount": {"before": 200000, "after": 180000}, …}
  reason_tags text[] not null default '{}',
  reason      text,
  doc_url     text,
  applied_at  timestamptz,                          -- 현재 값에 반영된 시각 (null = 「예정」)
  created_by  text,
  created_at  timestamptz not null default now()
);
create index if not exists party_contract_events_contract on public.party_contract_events(contract_id, event_date desc);
create index if not exists party_contract_events_pending on public.party_contract_events(event_date) where applied_at is null;

create table if not exists public.contract_view_logs (
  id        bigint generated always as identity primary key,
  user_id   uuid not null default auth.uid(),
  path      text not null,
  viewed_at timestamptz not null default now()
);
create index if not exists contract_view_logs_at on public.contract_view_logs(viewed_at desc);

-- 수정 시각·수정자 자동 기록
create or replace function public.party_contracts_touch() returns trigger
  language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.jwt() ->> 'email', new.updated_by);
  return new;
end $$;
create or replace trigger trg_party_contracts_touch before update on public.party_contracts
  for each row execute function public.party_contracts_touch();

-- 이력: 삭제 금지 · 반영된 이력의 내용(날짜·종류·변경값·대상) 수정 금지
create or replace function public.party_contract_events_guard() returns trigger
  language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    raise exception '계약 이력은 지울 수 없습니다' using errcode = '42501';
  end if;
  if old.applied_at is not null and (new.contract_id, new.event_date, new.event_type, new.changes)
       is distinct from (old.contract_id, old.event_date, old.event_type, old.changes) then
    raise exception '이미 반영된 계약 이력의 내용은 바꿀 수 없습니다' using errcode = '42501';
  end if;
  return new;
end $$;
create or replace trigger trg_party_contract_events_guard before update or delete on public.party_contract_events
  for each row execute function public.party_contract_events_guard();

-- ───────────────────────── 4) RLS ─────────────────────────
alter table public.party_contracts       enable row level security;
alter table public.party_contract_events enable row level security;
alter table public.contract_view_logs    enable row level security;
revoke all on public.party_contracts, public.party_contract_events, public.contract_view_logs from anon, public;
revoke all on public.contract_view_logs from authenticated;
grant select, insert, update, delete on public.party_contracts, public.party_contract_events to authenticated;
grant insert on public.contract_view_logs to authenticated;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'party_contracts' and policyname = 'party_contracts_viewer') then
    create policy party_contracts_viewer on public.party_contracts for all to authenticated
      using (public.is_contract_viewer()) with check (public.is_contract_viewer());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'party_contract_events' and policyname = 'party_contract_events_viewer') then
    create policy party_contract_events_viewer on public.party_contract_events for all to authenticated
      using (public.is_contract_viewer()) with check (public.is_contract_viewer());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'contract_view_logs' and policyname = 'contract_view_logs_insert') then
    create policy contract_view_logs_insert on public.contract_view_logs for insert to authenticated
      with check (public.is_contract_viewer() and user_id = auth.uid());
  end if;
end $$;

-- ───────────────────────── 5) RPC ─────────────────────────
-- 바꿀 수 있는 항목 (changes jsonb 의 키)
create or replace function public._pc_allowed_keys() returns text[]
  language sql immutable as $$
  select array['start_date','end_date','signed_on','sign_status','fixed_amount','tax_mode','pay_cycle','pr_cap',
               'monthly_quota_contract','shift_per_week','shift_remote','work_title','billing_method','doc_url','eformsign_doc_id','status']
$$;
create or replace function public._pc_today() returns date
  language sql stable as $$ select (now() at time zone 'Asia/Tokyo')::date $$;

-- CC 계약이면 creators 의 운영 값(기간·월 건수·PR 상한·출근)을 계약 현재 값에 맞춤 (계약 쪽이 비어 있으면 기존 값 유지)
create or replace function public._pc_sync_creator(p_contract_id uuid, p_from date, p_quota_changed boolean) returns void
  language plpgsql security definer set search_path = public as $$
declare k record;
begin
  select * into k from party_contracts where id = p_contract_id;
  if k.id is null or k.category <> 'creator' or k.creator_id is null then return; end if;
  update creators c set
    contract_date  = coalesce(k.start_date, c.contract_date),
    contract_end   = coalesce(k.end_date, c.contract_end),
    monthly_quota  = coalesce(k.monthly_quota_contract, c.monthly_quota),
    pr_cap         = coalesce(k.pr_cap, c.pr_cap),
    shift_per_week = coalesce(k.shift_per_week, c.shift_per_week),
    shift_remote   = coalesce(k.shift_remote, c.shift_remote)
  where c.id = k.creator_id
    and (c.contract_date, c.contract_end, c.monthly_quota, c.pr_cap, c.shift_per_week, c.shift_remote)
        is distinct from (coalesce(k.start_date, c.contract_date), coalesce(k.end_date, c.contract_end),
                          coalesce(k.monthly_quota_contract, c.monthly_quota), coalesce(k.pr_cap, c.pr_cap),
                          coalesce(k.shift_per_week, c.shift_per_week), coalesce(k.shift_remote, c.shift_remote));
  -- 월 투고 건수가 바뀌었으면 평가 화면의 「월 약속 건수」 기간 표에도 (표가 있을 때만)
  if p_quota_changed and k.monthly_quota_contract is not null then
    begin
      insert into creator_quota_periods (creator_id, from_month, quota, note)
      values (k.creator_id, to_char(coalesce(p_from, _pc_today()), 'YYYY-MM'), k.monthly_quota_contract, '계약 관리에서 변경')
      on conflict (creator_id, from_month) do update set quota = excluded.quota, note = excluded.note;
    exception when undefined_table or undefined_column or invalid_column_reference then null;
    end;
  end if;
end $$;

-- 이력 1건을 현재 값에 반영
create or replace function public._pc_apply_event(p_event_id uuid) returns void
  language plpgsql security definer set search_path = public as $$
declare e record; c jsonb;
begin
  select * into e from party_contract_events where id = p_event_id for update;
  if e.id is null or e.applied_at is not null then return; end if;
  c := e.changes;
  update party_contracts set
    start_date             = case when c ? 'start_date'             then (c->'start_date'->>'after')::date             else start_date end,
    end_date               = case when c ? 'end_date'               then (c->'end_date'->>'after')::date               else end_date end,
    signed_on              = case when c ? 'signed_on'              then (c->'signed_on'->>'after')::date              else signed_on end,
    sign_status            = case when c ? 'sign_status'            then coalesce(c->'sign_status'->>'after', 'unknown') else sign_status end,
    fixed_amount           = case when c ? 'fixed_amount'           then (c->'fixed_amount'->>'after')::numeric        else fixed_amount end,
    tax_mode               = case when c ? 'tax_mode'               then c->'tax_mode'->>'after'                       else tax_mode end,
    pay_cycle              = case when c ? 'pay_cycle'              then c->'pay_cycle'->>'after'                      else pay_cycle end,
    pr_cap                 = case when c ? 'pr_cap'                 then (c->'pr_cap'->>'after')::int                  else pr_cap end,
    monthly_quota_contract = case when c ? 'monthly_quota_contract' then (c->'monthly_quota_contract'->>'after')::int  else monthly_quota_contract end,
    shift_per_week         = case when c ? 'shift_per_week'         then (c->'shift_per_week'->>'after')::numeric      else shift_per_week end,
    shift_remote           = case when c ? 'shift_remote'           then (c->'shift_remote'->>'after')::boolean        else shift_remote end,
    work_title             = case when c ? 'work_title'             then c->'work_title'->>'after'                     else work_title end,
    billing_method         = case when c ? 'billing_method'         then c->'billing_method'->>'after'                 else billing_method end,
    doc_url                = case when c ? 'doc_url'                then c->'doc_url'->>'after'                        else doc_url end,
    eformsign_doc_id       = case when c ? 'eformsign_doc_id'       then c->'eformsign_doc_id'->>'after'               else eformsign_doc_id end,
    status = case
      when c ? 'status' then coalesce(c->'status'->>'after', status)
      when e.event_type = 'end' then 'ended'
      when e.event_type = 'renewal' then 'active'
      else status end
  where id = e.contract_id;
  update party_contract_events set applied_at = now() where id = e.id;
  perform _pc_sync_creator(e.contract_id, e.event_date, c ? 'monthly_quota_contract');
end $$;

-- 조건 변경 등록 (이력 추가 → 오늘 이전 날짜면 바로 반영, 미래 날짜면 「예정」으로 두고 그날 자동 반영)
create or replace function public.register_party_contract_event(
  p_contract_id uuid, p_event_date date, p_event_type text, p_changes jsonb,
  p_reason_tags text[] default '{}', p_reason text default null, p_doc_url text default null
) returns uuid
  language plpgsql security definer set search_path = public as $$
declare cur jsonb; ch jsonb := '{}'::jsonb; k text; v jsonb; new_id uuid;
begin
  if not is_contract_viewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_event_type not in ('initial','raise','cut','renewal','change','end') then raise exception '알 수 없는 종류: %', p_event_type; end if;
  if p_event_date is null then raise exception '날짜가 필요합니다'; end if;
  select to_jsonb(pc) into cur from party_contracts pc where id = p_contract_id;
  if cur is null then raise exception '계약을 찾을 수 없습니다'; end if;
  -- 허용된 항목만, 「전」 값은 서버에서 현재 값으로 채움
  for k, v in select key, value from jsonb_each(coalesce(p_changes, '{}'::jsonb)) loop
    if not (k = any(_pc_allowed_keys())) then raise exception '바꿀 수 없는 항목: %', k; end if;
    ch := ch || jsonb_build_object(k, jsonb_build_object('before', cur -> k, 'after', case when jsonb_typeof(v) = 'object' and v ? 'after' then v -> 'after' else v end));
  end loop;
  if ch = '{}'::jsonb and p_event_type not in ('end','renewal') then raise exception '바뀌는 항목이 없습니다'; end if;
  insert into party_contract_events (contract_id, event_date, event_type, changes, reason_tags, reason, doc_url, created_by)
  values (p_contract_id, p_event_date, p_event_type, ch, coalesce(p_reason_tags, '{}'), nullif(trim(p_reason), ''), nullif(trim(p_doc_url), ''), auth.jwt() ->> 'email')
  returning id into new_id;
  if p_event_date <= _pc_today() then perform _pc_apply_event(new_id); end if;
  return new_id;
end $$;

-- 새 계약 등록 (계약 행 + 「최초 계약」 이력을 한 번에)
create or replace function public.create_party_contract(p jsonb) returns uuid
  language plpgsql security definer set search_path = public as $$
declare new_id uuid; ch jsonb := '{}'::jsonb; k text;
begin
  if not is_contract_viewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(trim(p->>'party_name'), '') = '' then raise exception '이름이 필요합니다'; end if;
  insert into party_contracts (category, creator_id, party_code, party_name, status, start_date, end_date, signed_on, sign_status,
    fixed_amount, tax_mode, pay_cycle, pr_cap, monthly_quota_contract, shift_per_week, shift_remote, work_title, billing_method,
    doc_url, eformsign_doc_id, note, updated_by)
  values (p->>'category', nullif(p->>'creator_id','')::uuid, nullif(trim(p->>'party_code'),''), trim(p->>'party_name'),
    coalesce(nullif(p->>'status',''), 'active'), nullif(p->>'start_date','')::date, nullif(p->>'end_date','')::date,
    nullif(p->>'signed_on','')::date, coalesce(nullif(p->>'sign_status',''), 'unknown'),
    nullif(p->>'fixed_amount','')::numeric, nullif(p->>'tax_mode',''), nullif(p->>'pay_cycle',''),
    nullif(p->>'pr_cap','')::int, nullif(p->>'monthly_quota_contract','')::int, nullif(p->>'shift_per_week','')::numeric,
    nullif(p->>'shift_remote','')::boolean, nullif(p->>'work_title',''), nullif(p->>'billing_method',''),
    nullif(p->>'doc_url',''), nullif(p->>'eformsign_doc_id',''), nullif(p->>'note',''), auth.jwt() ->> 'email')
  returning id into new_id;
  foreach k in array _pc_allowed_keys() loop
    if k <> 'status' and p ? k and nullif(p->>k, '') is not null then
      ch := ch || jsonb_build_object(k, jsonb_build_object('before', null, 'after', p->k));
    end if;
  end loop;
  insert into party_contract_events (contract_id, event_date, event_type, changes, reason, doc_url, applied_at, created_by)
  values (new_id, coalesce(nullif(p->>'start_date','')::date, _pc_today()), 'initial', ch, '최초 계약 등록', nullif(p->>'doc_url',''), now(), auth.jwt() ->> 'email');
  perform _pc_sync_creator(new_id, nullif(p->>'start_date','')::date, false);
  return new_id;
end $$;

-- 적용일이 된 「예정」 이력 반영 (매일 03:10 JST cron + 계약 화면을 열 때)
create or replace function public.apply_due_party_contract_events() returns int
  language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  if not (is_contract_viewer() or coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_setting('role', true) = 'service_role') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  for r in select id from party_contract_events where applied_at is null and event_date <= _pc_today() order by event_date, created_at loop
    perform _pc_apply_event(r.id); n := n + 1;
  end loop;
  return n;
end $$;

-- 내부 함수는 아무도 직접 못 부르게, 공개 RPC는 로그인 사용자만 (함수 안에서 다시 viewer 확인)
revoke all on function public._pc_allowed_keys() from public, anon;
revoke all on function public._pc_today() from public, anon;
revoke all on function public._pc_sync_creator(uuid, date, boolean) from public, anon, authenticated;
revoke all on function public._pc_apply_event(uuid) from public, anon, authenticated;
revoke all on function public.register_party_contract_event(uuid, date, text, jsonb, text[], text, text) from public, anon;
revoke all on function public.create_party_contract(jsonb) from public, anon;
revoke all on function public.apply_due_party_contract_events() from public, anon;
grant execute on function public.register_party_contract_event(uuid, date, text, jsonb, text[], text, text) to authenticated;
grant execute on function public.create_party_contract(jsonb) to authenticated;
grant execute on function public.apply_due_party_contract_events() to authenticated, service_role;

-- ───────────────────────── 6) 기존 creators 값 복사 (CC) ─────────────────────────
-- 금액: base_fee(기본보수) 우선, 없으면 fixed_cost(0이면 비움). 이미 이 CC의 계약 행이 있으면 건너뜀(다시 실행해도 중복 없음).
-- 과거 변경 이력은 넣지 않습니다 (정산 세션이 근거 문서를 확인해 따로 입력).
insert into public.party_contracts (category, creator_id, party_code, party_name, status, start_date, end_date, signed_on, sign_status,
  fixed_amount, tax_mode, pay_cycle, pr_cap, monthly_quota_contract, shift_per_week, shift_remote, doc_url, verified_at, verified_by, note, updated_by)
select 'creator', c.id, c.code, c.name,
  case when coalesce(c.dormant, false) then 'ended' when c.status = 'active' then 'active' else 'pending' end,
  c.contract_date, c.contract_end, c.contract_signed_on,
  case when c.contract_signed_on is not null then 'signed' else 'unknown' end,
  coalesce(c.base_fee, nullif(c.fixed_cost, 0)), c.fixed_cost_tax, c.pay_cycle,
  c.pr_cap, c.monthly_quota, c.shift_per_week, c.shift_remote, c.contract_doc_url,
  c.contract_verified_at, c.contract_verified_by,
  '기존 creators 값에서 복사 (2026-12)', 'migration'
from public.creators c
where coalesce(c.category, '') <> 'media'
  and not exists (select 1 from public.party_contracts pc where pc.creator_id = c.id);

notify pgrst, 'reload schema';

-- ─ 확인용 (결과만 보는 쿼리 · 데이터 변경 없음) ─
-- select u.email, v.added_at from contract_viewers v join auth.users u on u.id = v.user_id;   -- 3줄이어야 함
-- select party_code, party_name, status, start_date, end_date, fixed_amount from party_contracts order by party_code;
