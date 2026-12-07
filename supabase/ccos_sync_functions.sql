-- 외부PR 정기체크(Claude 예약 작업)용 DB 함수 — /api/deals/sync 와 같은 규칙을 DB 안에서 적용
-- 목적: PC(비밀키) 없이 Supabase 커넥터만으로 안전하게 읽고·고치고·등록하기
-- 규칙(API와 동일):
--   * 바꿀 수 있는 칸: next_action, next_action_due, ball_holder, last_activity_at,
--     gmail_thread_url, slack_thread_url, needs_check, needs_check_reason  (금액·개인정보·삭제는 불가)
--   * 단계(step)는 앞으로만. 뒤로는 stepBackReason 필수. 조건부 저장(그 사이 바뀌었으면 반영 안 함)
--   * 드랍: drop=true + dropReason 필수 / drop=false 되돌리기. 단계는 그대로
--   * 모든 변경은 deal_sync_events / deal_step_events 에 actor='정기체크' 로 기록
-- 기존 데이터는 바꾸지 않음. 다시 실행해도 안전(create or replace).

-- ① 목록 (진행 중 = 단계 8 전, 드랍 제외. include_dropped=true 면 드랍 포함)
create or replace function public.ccos_sync_list(include_dropped boolean default false)
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id,
    'prNo', 'PR-' || lpad(d.pr_seq::text, 3, '0'),
    'title', d.title, 'client', d.client, 'brand', d.brand,
    'creator', c.name, 'type', d.type::text,
    'step', d.step, 'nextAction', d.next_action, 'nextActionDue', d.next_action_due,
    'ballHolder', d.ball_holder, 'lastActivityAt', d.last_activity_at,
    'gmailThreadUrl', d.gmail_thread_url, 'slackThreadUrl', d.slack_thread_url,
    'needsCheck', d.needs_check, 'needsCheckReason', d.needs_check_reason,
    'dropped', d.dropped_at is not null, 'droppedReason', d.dropped_reason
  ) order by d.pr_seq), '[]'::jsonb)
  from public.deals d
  left join public.creators c on c.id = d.creator_id
  where d.step < 8 and (include_dropped or d.dropped_at is null);
$$;

-- ② 갱신 1건: {"prNo":"PR-123", "step":5, "nextAction":"...", ...} 또는 {"prNo":..., "drop":true, "dropReason":"..."}
create or replace function public.ccos_sync_update(u jsonb)
returns jsonb language plpgsql as $$
declare
  actor constant text := '정기체크';
  seq int; cur public.deals%rowtype;
  k text; col text; v jsonb; newv text; oldv text;
  changed text[] := '{}'; errors jsonb := '{}'; ignored text[] := '{}';
  allowed constant jsonb := '{"nextAction":"next_action","nextActionDue":"next_action_due","ballHolder":"ball_holder","lastActivityAt":"last_activity_at","gmailThreadUrl":"gmail_thread_url","slackThreadUrl":"slack_thread_url","needsCheck":"needs_check","needsCheckReason":"needs_check_reason"}';
  to_step int; reason text; n int; dflag boolean; dreason text;
begin
  perform set_config('ccos.via', 'sync', true);
  seq := nullif(regexp_replace(coalesce(u->>'prNo',''), '^(PR-?)?0*', '', 'i'), '')::int;
  if seq is null then return jsonb_build_object('ok', false, 'error', 'prNo 가 필요합니다'); end if;
  select * into cur from public.deals where pr_seq = seq;
  if not found then return jsonb_build_object('prNo', u->>'prNo', 'ok', false, 'error', '안건을 찾을 수 없음'); end if;

  -- 일반 칸
  for k, v in select * from jsonb_each(u) loop
    continue when k in ('prNo','step','stepBackReason','drop','dropReason');
    col := allowed->>k;
    if col is null then ignored := array_append(ignored, k); continue; end if;
    newv := case when v = 'null'::jsonb or v #>> '{}' = '' then null else trim(v #>> '{}') end;
    begin
      if col = 'ball_holder' and newv is not null and newv not in ('us','creator','client','accounting') then
        errors := errors || jsonb_build_object(k, 'us/creator/client/accounting 중 하나'); continue; end if;
      if col = 'next_action_due' and newv is not null and newv !~ '^\d{4}-\d{2}-\d{2}$' then
        errors := errors || jsonb_build_object(k, 'YYYY-MM-DD 형식'); continue; end if;
      if col in ('gmail_thread_url','slack_thread_url') and newv is not null and newv !~ '^https://\S+$' then
        errors := errors || jsonb_build_object(k, 'https:// 주소여야 함'); continue; end if;
      if col = 'needs_check' and newv not in ('true','false') then
        errors := errors || jsonb_build_object(k, 'true 또는 false'); continue; end if;
      execute format('select %I::text from public.deals where id = $1', col) into oldv using cur.id;
      if oldv is not distinct from newv then continue; end if;
      if col = 'next_action' then newv := left(newv, 500); end if;
      if col = 'needs_check_reason' then newv := left(newv, 1000); end if;
      execute format('update public.deals set %I = $1::%s where id = $2', col,
        case col when 'next_action_due' then 'date' when 'last_activity_at' then 'timestamptz' when 'needs_check' then 'boolean' else 'text' end)
        using newv, cur.id;
      insert into public.deal_sync_events (deal_id, actor, field, before, after) values (cur.id, actor, col, oldv, newv);
      changed := array_append(changed, col);
    exception when others then
      errors := errors || jsonb_build_object(k, sqlerrm);
    end;
  end loop;

  -- 단계 (앞으로만, 뒤로는 이유 필수)
  if u ? 'step' then
    to_step := (u->>'step')::int;
    reason := left(trim(coalesce(u->>'stepBackReason','')), 500);
    if to_step is null or to_step < 0 or to_step > 8 then
      errors := errors || '{"step":"0~8 정수"}';
    elsif to_step < cur.step and reason = '' then
      errors := errors || '{"step":"단계를 뒤로 돌리려면 stepBackReason 필요"}';
    elsif to_step <> cur.step then
      update public.deals set step = to_step where id = cur.id and step = cur.step;
      get diagnostics n = row_count;
      if n = 0 then errors := errors || '{"step":"그 사이 단계가 바뀌어 반영 안 함"}';
      else
        insert into public.deal_step_events (deal_id, step, source) values (cur.id, to_step,
          case when to_step > cur.step then format('sync:%s (%s→%s)', actor, cur.step, to_step)
               else format('sync:%s:back (%s→%s) 이유: %s', actor, cur.step, to_step, reason) end);
        changed := array_append(changed, 'step');
      end if;
    end if;
  end if;

  -- 드랍 / 되돌리기
  if u ? 'drop' then
    dflag := (u->>'drop')::boolean;
    dreason := left(trim(coalesce(u->>'dropReason','')), 300);
    if dflag and dreason = '' then
      errors := errors || '{"drop":"드랍하려면 dropReason 필요"}';
    elsif dflag and cur.dropped_at is null then
      update public.deals set dropped_at = now(), dropped_reason = dreason where id = cur.id and dropped_at is null;
      insert into public.deal_sync_events (deal_id, actor, field, before, after) values (cur.id, actor, 'drop', null, dreason);
      changed := array_append(changed, 'drop');
    elsif not dflag and cur.dropped_at is not null then
      update public.deals set dropped_at = null, dropped_reason = null where id = cur.id and dropped_at is not null;
      insert into public.deal_sync_events (deal_id, actor, field, before, after) values (cur.id, actor, 'undrop', cur.dropped_reason, nullif(dreason,''));
      changed := array_append(changed, 'undrop');
    end if;
  end if;

  return jsonb_build_object('prNo', 'PR-' || lpad(seq::text, 3, '0'), 'ok', errors = '{}'::jsonb,
    'changed', to_jsonb(changed), 'ignored', to_jsonb(ignored), 'errors', errors);
end $$;

-- ②' 여러 건: {"updates":[...]} (최대 100건)
create or replace function public.ccos_sync_update_batch(body jsonb)
returns jsonb language plpgsql as $$
declare r jsonb := '[]'; x jsonb;
begin
  if jsonb_array_length(coalesce(body->'updates','[]')) > 100 then
    return jsonb_build_object('ok', false, 'error', '한 번에 최대 100건'); end if;
  for x in select * from jsonb_array_elements(coalesce(body->'updates','[]')) loop
    r := r || public.ccos_sync_update(x);
  end loop;
  return jsonb_build_object('total', jsonb_array_length(r),
    'failed', (select count(*) from jsonb_array_elements(r) e where (e->>'ok')::boolean is not true),
    'results', r);
end $$;

-- ③ 신규 등록: {"title":"...","client":"...","brand":"...","creator":"koharu","step":0~3,"gmailThreadUrl":"...","nextAction":"...","ballHolder":"..."}
create or replace function public.ccos_sync_create(it jsonb)
returns jsonb language plpgsql as $$
declare
  actor constant text := '정기체크';
  t text := left(trim(coalesce(it->>'title','')), 190);
  cl text := coalesce(nullif(left(trim(coalesce(it->>'client','')), 120), ''), '미상');
  gm text := nullif(trim(coalesce(it->>'gmailThreadUrl','')), '');
  cname text := nullif(trim(coalesce(it->>'creator','')), '');
  st int := coalesce((it->>'step')::int, 0);
  cid uuid; ex record; newid uuid; newseq int; nc boolean := false; ncr text;
begin
  perform set_config('ccos.via', 'sync', true);
  if t = '' then return jsonb_build_object('ok', false, 'error', 'title 필요'); end if;
  if st < 0 or st > 8 then return jsonb_build_object('ok', false, 'error', 'step 0~8'); end if;
  if gm is not null then
    select id, pr_seq into ex from public.deals where gmail_thread_url = gm limit 1;
    if found then return jsonb_build_object('ok', true, 'deduped', true, 'prNo', 'PR-' || lpad(ex.pr_seq::text, 3, '0')); end if;
  end if;
  if cname is not null then
    select id into cid from public.creators
     where lower(regexp_replace(coalesce(name,''), '[\s@]', '', 'g')) = lower(regexp_replace(cname, '[\s@]', '', 'g'))
        or lower(regexp_replace(coalesce(handle,''), '[\s@]', '', 'g')) = lower(regexp_replace(cname, '[\s@]', '', 'g'))
     limit 1;
    if cid is null then nc := true; ncr := '크리에이터 미매칭: ' || cname; end if;
  end if;
  select coalesce(max(pr_seq), 0) + 1 into newseq from public.deals;
  insert into public.deals (title, client, brand, creator_id, source, type, step, registered_by, pr_seq,
                            fee, share_company, share_creator, received_date,
                            next_action, next_action_due, ball_holder, gmail_thread_url, slack_thread_url, needs_check, needs_check_reason)
  values (t, cl, nullif(trim(coalesce(it->>'brand','')), ''), cid, 'company_email', 'creator', st, actor, newseq,
          0, 0, 0, current_date,
          nullif(left(trim(coalesce(it->>'nextAction','')), 500), ''),
          nullif(it->>'nextActionDue','')::date,
          nullif(it->>'ballHolder',''),
          gm, nullif(it->>'slackThreadUrl',''),
          nc or coalesce((it->>'needsCheck')::boolean, false),
          coalesce(ncr, nullif(it->>'needsCheckReason','')))
  returning id into newid;
  insert into public.deal_sync_events (deal_id, actor, field, before, after) values (newid, actor, 'created', null, cl || ' / ' || t);
  if st > 0 then insert into public.deal_step_events (deal_id, step, source) values (newid, st, format('sync:%s:create (→%s)', actor, st)); end if;
  return jsonb_build_object('ok', true, 'prNo', 'PR-' || lpad(newseq::text, 3, '0'), 'creatorMatched', case when cname is null then null else cid is not null end);
end $$;

-- 사이트 방문자(anon)·일반 로그인 사용자가 이 함수를 부르지 못하게 막음 (관리자 커넥터·서버만 사용)
revoke all on function public.ccos_sync_list(boolean) from public, anon, authenticated;
revoke all on function public.ccos_sync_update(jsonb) from public, anon, authenticated;
revoke all on function public.ccos_sync_update_batch(jsonb) from public, anon, authenticated;
revoke all on function public.ccos_sync_create(jsonb) from public, anon, authenticated;
