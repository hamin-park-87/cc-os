-- 계약 상태 3단계(계약중 · 휴면 · 계약종료) · 크리에이터 연동 — 2026-12 개발 요청서 ④
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다.
-- 전제: supabase/contract_registry.sql 실행 완료 (PR #37).  ※ creators 의 옛 금액 칸은 다시 만들지도 참조하지도 않습니다.
--
-- 하는 일
--   1) creators.contract_state('active'/'ended') · contract_ended_on 추가 (금액 없음 → admin·본인 조회 가능)
--      이 두 칸은 계약 열람자 또는 계약 관리 함수(ccos.contract_sync='on')만 바꿀 수 있음 (트리거)
--   2) 계약 관리 → creators 한 방향 연동: 「종료」 반영 → ended / 「재계약」 반영 → active
--      (같은 CC에 유효한 계약이 하나라도 남아 있으면 active)
--   3) 「종료」 등록 때 선택: 로그인 계정도 비활성화 (p_disable_login, 기본 false · 체크했을 때만)
--      미래 날짜 종료면 그 날짜에 반영될 때 비활성화
--   4) 기존 데이터 맞추기: party_contracts.status='ended' 인 CC → creators.contract_state='ended'
--      (휴면 dormant 값은 건드리지 않음)
--
-- ⚠️ 함수 1개 교체: register_party_contract_event 에 인자를 끝에 추가하면 Postgres에 옛 함수(인자 7개)와 새 함수(8개)가
--    둘 다 남고, 새 인자를 빼고 부르는 호출(지금 배포된 화면 포함)이 「function is not unique」 오류가 됩니다.
--    그래서 옛 7개 인자 버전만 drop function if exists 로 지우고 새 버전을 만듭니다. (표·데이터 삭제 없음)
--    지운 뒤에는 옛 화면의 호출도 새 함수로 그대로 연결됩니다 (새 인자는 기본값 false).

-- ───────────────────────── 1) creators 칸 ─────────────────────────
alter table public.creators add column if not exists contract_state    text not null default 'active';
alter table public.creators add column if not exists contract_ended_on date;
do $$ begin
  alter table public.creators add constraint creators_contract_state_chk check (contract_state in ('active','ended'));
exception when duplicate_object then null; end $$;

-- 이 두 칸은 계약 관리 쪽만 바꿀 수 있게
create or replace function public.creators_contract_state_guard() returns trigger
  language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.contract_state = 'active' and new.contract_ended_on is null then return new; end if;
  elsif (new.contract_state, new.contract_ended_on) is not distinct from (old.contract_state, old.contract_ended_on) then
    return new;
  end if;
  if public.is_contract_viewer() or coalesce(current_setting('ccos.contract_sync', true), '') = 'on' then return new; end if;
  raise exception '계약 상태(계약중/계약종료)는 계약 관리에서만 바꿀 수 있습니다' using errcode = '42501';
end $$;
create or replace trigger trg_creators_contract_state_guard before insert or update on public.creators
  for each row execute function public.creators_contract_state_guard();

-- ───────────────────────── 2) 이력에 「비활성화 예약」 칸 ─────────────────────────
alter table public.party_contract_events add column if not exists disable_login boolean not null default false;

-- CC 1명의 계약 상태를 계약 관리 기준으로 맞춤: 유효한 계약(종료 아님)이 하나라도 있으면 active
create or replace function public._pc_sync_creator_state(p_creator_id uuid, p_ended_on date) returns void
  language plpgsql security definer set search_path = public as $$
declare live boolean; last_end date;
begin
  if p_creator_id is null then return; end if;
  select exists(select 1 from party_contracts where creator_id = p_creator_id and status <> 'ended'),
         max(end_date)
    into live, last_end
    from party_contracts where creator_id = p_creator_id;
  perform set_config('ccos.contract_sync', 'on', true);
  if live then
    update creators set contract_state = 'active', contract_ended_on = null
     where id = p_creator_id and (contract_state, contract_ended_on) is distinct from ('active', null::date);
  else
    update creators set contract_state = 'ended', contract_ended_on = coalesce(p_ended_on, last_end, contract_ended_on)
     where id = p_creator_id;
  end if;
  perform set_config('ccos.contract_sync', 'off', true);
end $$;

-- CC 계약에 연결된 로그인 계정 비활성화 (profiles.status='disabled')
create or replace function public._pc_disable_login(p_contract_id uuid) returns uuid
  language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  select c.user_id into uid from party_contracts pc join creators c on c.id = pc.creator_id
   where pc.id = p_contract_id and pc.category = 'creator';
  if uid is null then return null; end if;
  update profiles set status = 'disabled' where id = uid and status <> 'disabled';
  return uid;
end $$;

-- ───────────────────────── 3) 이력 반영 (기존 + 상태 연동) ─────────────────────────
create or replace function public._pc_apply_event(p_event_id uuid) returns void
  language plpgsql security definer set search_path = public as $$
declare e record; c jsonb; k record;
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
  -- CC 계약의 종료·재계약(또는 상태 변경)이면 creators 의 계약 상태도 맞춤
  if e.event_type in ('end','renewal') or c ? 'status' then
    select category, creator_id into k from party_contracts where id = e.contract_id;
    if k.category = 'creator' and k.creator_id is not null then
      perform _pc_sync_creator_state(k.creator_id, case when e.event_type = 'end' then e.event_date end);
    end if;
  end if;
  -- 「로그인 계정도 비활성화」를 체크한 종료면 반영 시점에 비활성화
  if e.event_type = 'end' and e.disable_login then perform _pc_disable_login(e.contract_id); end if;
end $$;

-- ───────────────────────── 4) 조건 변경 등록 (+ p_disable_login) ─────────────────────────
drop function if exists public.register_party_contract_event(uuid, date, text, jsonb, text[], text, text);
create or replace function public.register_party_contract_event(
  p_contract_id uuid, p_event_date date, p_event_type text, p_changes jsonb,
  p_reason_tags text[] default '{}', p_reason text default null, p_doc_url text default null,
  p_disable_login boolean default false
) returns uuid
  language plpgsql security definer set search_path = public as $$
declare cur jsonb; ch jsonb := '{}'::jsonb; k text; v jsonb; new_id uuid;
begin
  if not is_contract_viewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_event_type not in ('initial','raise','cut','renewal','change','end') then raise exception '알 수 없는 종류: %', p_event_type; end if;
  if p_event_date is null then raise exception '날짜가 필요합니다'; end if;
  select to_jsonb(pc) into cur from party_contracts pc where id = p_contract_id;
  if cur is null then raise exception '계약을 찾을 수 없습니다'; end if;
  for k, v in select key, value from jsonb_each(coalesce(p_changes, '{}'::jsonb)) loop
    if not (k = any(_pc_allowed_keys())) then raise exception '바꿀 수 없는 항목: %', k; end if;
    ch := ch || jsonb_build_object(k, jsonb_build_object('before', cur -> k, 'after', case when jsonb_typeof(v) = 'object' and v ? 'after' then v -> 'after' else v end));
  end loop;
  if ch = '{}'::jsonb and p_event_type not in ('end','renewal') then raise exception '바뀌는 항목이 없습니다'; end if;
  insert into party_contract_events (contract_id, event_date, event_type, changes, reason_tags, reason, doc_url, created_by, disable_login)
  values (p_contract_id, p_event_date, p_event_type, ch, coalesce(p_reason_tags, '{}'), nullif(trim(p_reason), ''), nullif(trim(p_doc_url), ''),
          auth.jwt() ->> 'email', p_event_type = 'end' and coalesce(p_disable_login, false) and cur ->> 'category' = 'creator')
  returning id into new_id;
  if p_event_date <= _pc_today() then perform _pc_apply_event(new_id); end if;
  return new_id;
end $$;

revoke all on function public._pc_sync_creator_state(uuid, date) from public, anon, authenticated;
revoke all on function public._pc_disable_login(uuid) from public, anon, authenticated;
revoke all on function public._pc_apply_event(uuid) from public, anon, authenticated;
revoke all on function public.register_party_contract_event(uuid, date, text, jsonb, text[], text, text, boolean) from public, anon;
grant execute on function public.register_party_contract_event(uuid, date, text, jsonb, text[], text, text, boolean) to authenticated;

-- ───────────────────────── 5) 기존 데이터 맞추기 ─────────────────────────
-- 계약이 모두 종료된 CC → ended (종료일 = 그 CC 계약들의 마지막 종료일). 유효한 계약이 남아 있으면 건드리지 않음.
-- 휴면(dormant)은 바꾸지 않습니다.
do $$
declare r record;
begin
  perform set_config('ccos.contract_sync', 'on', true);
  for r in
    select pc.creator_id, max(pc.end_date) as ended_on
      from party_contracts pc
     where pc.creator_id is not null and pc.category = 'creator'
     group by pc.creator_id
    having bool_and(pc.status = 'ended')
  loop
    update creators set contract_state = 'ended', contract_ended_on = coalesce(r.ended_on, contract_ended_on)
     where id = r.creator_id and (contract_state, contract_ended_on) is distinct from ('ended', coalesce(r.ended_on, contract_ended_on));
  end loop;
  perform set_config('ccos.contract_sync', 'off', true);
end $$;

notify pgrst, 'reload schema';

-- ─ 확인용 (결과만 보는 쿼리 · 데이터 변경 없음) ─
-- select code, name, contract_state, contract_ended_on, dormant from creators where coalesce(category,'') <> 'media' order by code;
--   → seina · nanako · rua 만 ended 여야 함
