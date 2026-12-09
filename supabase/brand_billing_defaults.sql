-- 브랜드별 청구 기본값 + 청구서 발행 자동화용 함수 ccos_sync_billing_create (2026-12-09)
-- brand_billing_step3.sql 실행 후에 실행하세요. 기존 청구 기록·값은 바꾸지 않습니다. 다시 실행해도 안전합니다.
--
--  1) brands 에 청구 기본값 칸 추가: 받을 계좌 / 소비세 대상 / 청구서 언어 / 입금자 이름(여러 개)
--  2) 해외 브랜드 기본값 채우기 (이미 값이 있으면 덮어쓰지 않음)
--  3) 입금자 이름 대조: 청구 기록의 이름 + 브랜드의 입금자 이름 중 하나라도 맞으면 후보
--  4) ccos_sync_billing_create: 청구서 발행 세션(자동화)이 청구 기록을 만드는 함수

-- ── 1) 브랜드 청구 기본값 ─────────────────────────────────
alter table public.brands
  add column if not exists bill_bank           text,      -- 받을 계좌 GMO / SBJ
  add column if not exists bill_tax_applicable boolean,   -- 소비세 대상 여부 (해외 = false)
  add column if not exists bill_doc_lang       text,      -- 청구서 언어 ja / en
  add column if not exists bill_payer_kana     text[] not null default '{}';  -- 은행 입금 명의 (여러 개 가능. 쉼표가 들어간 회사명이 있어 배열로 저장)
do $$ begin
  alter table public.brands add constraint brands_bill_bank_chk check (bill_bank is null or bill_bank in ('GMO','SBJ'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.brands add constraint brands_bill_lang_chk check (bill_doc_lang is null or bill_doc_lang in ('ja','en'));
exception when duplicate_object then null; end $$;

-- ── 2) 해외 브랜드 기본값 (SBJ · 소비세 없음 · 영문). 비어 있는 칸만 채움 ──
update public.brands set bill_bank = 'SBJ'
 where lower(name) in ('vidivici','whipped','ameli','amuse','abib','naming','23yearsold','optima') and bill_bank is null;
update public.brands set bill_tax_applicable = false
 where lower(name) in ('vidivici','whipped','ameli','amuse','abib','naming','23yearsold','optima') and bill_tax_applicable is null;
update public.brands set bill_doc_lang = 'en'
 where lower(name) in ('vidivici','whipped','ameli','amuse','abib','naming','23yearsold','optima') and bill_doc_lang is null;

-- 은행 입금내역에서 확인된 입금 명의 (이미 값이 있으면 덮어쓰지 않음). Optima는 입금 이력이 없어 비워 둠
update public.brands b set bill_payer_kana = v.names
  from (values
    ('vidivici',   array['SHINSEGAE INTERNATIONAL INC']),
    ('whipped',    array['SEMO COMPANY']),
    ('ameli',      array['AMELI GLOBAL INC.']),
    ('amuse',      array['AMUSE KOREA CORPORATION']),
    ('abib',       array['FOURCOMPANY CO., LTD.']),
    ('naming',     array['FOURCOMPANY CO., LTD.']),
    ('23yearsold', array['VIRAL X CO., LTD'])      -- 8·9월 입금 명의. 10월부터 청구처 Team Creatus, 다음 입금 명의 미확인
  ) as v(key, names)
 where lower(b.name) = v.key and coalesce(cardinality(b.bill_payer_kana), 0) = 0;

-- ── 3) 이름 정리 보강: 회사 형태 끝말(CO., LTD / INC / CORPORATION 등) 제거 ──
-- 예: 'FOURCOMPANY CO., LTD.' = 'FOURCOMPANY CO.,LTD' = 'ﾌｫｰｶﾝﾊﾟﾆｰ'(카나는 별도) → 'fourcompany'
create or replace function public.ccos_norm_payer(t text) returns text
language sql immutable as $$
  select regexp_replace(
           lower(regexp_replace(normalize(coalesce(t, ''), NFKC),
             'カブシキガイシャ|ユウゲンガイシャ|ゴウドウガイシャ|株式会社|有限会社|合同会社|カ\)|\(カ|ユ\)|\(ユ|ド\)|\(ド|[[:space:]()（）・.,，、。\-－ー]', '', 'g')),
           '(coltd|ltd|inc|corporation|corp|llc)$', '');
$$;

-- 청구 1건의 입금자 이름 후보 = 청구 기록의 이름(; 또는 줄바꿈으로 여러 개) + 브랜드 입금 명의
create or replace function public.ccos_billing_payer_names(b_payer text, b_brand uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct n) filter (where length(n) >= 4), '{}')
  from (
    select public.ccos_norm_payer(x) n from regexp_split_to_table(coalesce(b_payer, ''), '[;\n／]') x
    union all
    select public.ccos_norm_payer(x) from public.brands br, unnest(br.bill_payer_kana) x where br.id = b_brand
  ) s;
$$;

-- ── 3') 입금 CSV 대조 (읽기만) — 입금자 이름 여러 개 중 하나라도 맞으면 후보 ──
create or replace function public.ccos_sync_billing_match(rows jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r jsonb; out jsonb := '[]'; nm text; amt numeric; cands jsonb; by_name jsonb; by_amt jsonb; sum_name numeric; n_name int;
  verdict text; sugg jsonb;
begin
  if auth.uid() is not null and not public.is_admin() then
    return jsonb_build_object('ok', false, 'error', '관리자만 사용할 수 있습니다');
  end if;
  for r in select * from jsonb_array_elements(coalesce(rows, '[]')) loop
    nm := public.ccos_norm_payer(r->>'name');
    amt := nullif(regexp_replace(coalesce(r->>'amount', ''), '[^0-9.\-]', '', 'g'), '')::numeric;

    if exists (select 1 from public.billing_payments bp
                where bp.paid_on = nullif(r->>'date', '')::date and bp.amount = amt
                  and public.ccos_norm_payer(bp.payer_name) = nm and bp.status in ('confirmed','needs_check')) then
      out := out || jsonb_build_array(jsonb_build_object('row', r, 'verdict', 'already', 'autoOk', false));
      continue;
    end if;

    with openb as (
      select bb.*, public.ccos_billing_payer_names(bb.payer_kana, bb.brand_id) as names
        from public.brand_billings bb
       where bb.status = 'issued' and bb.payment_id is null
         and not exists (select 1 from public.brand_billings o
                          where o.status <> 'void' and o.id <> bb.id
                            and (bb.billing_no = any(o.merged_from_nos) or bb.billing_no = o.replaces_no))
    ), named as (
      select * from openb
       where length(nm) >= 4
         and exists (select 1 from unnest(names) n where position(n in nm) > 0 or position(nm in n) > 0)
    )
    select
      (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'billingNo', billing_no, 'party', party, 'yearMonth', year_month,
                 'amountTotal', amount_total, 'payerKana', payer_kana, 'bank', bank) order by issued_on nulls last), '[]') from named),
      (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'billingNo', billing_no, 'party', party, 'yearMonth', year_month,
                 'amountTotal', amount_total, 'payerKana', payer_kana, 'bank', bank)), '[]') from openb where amount_total = amt),
      (select sum(amount_total) from named), (select count(*) from named)
    into by_name, by_amt, sum_name, n_name;

    select coalesce(jsonb_agg(x), '[]') into cands from jsonb_array_elements(by_name) x where (x->>'amountTotal')::numeric = amt;
    if jsonb_array_length(cands) = 1 then
      verdict := 'exact'; sugg := jsonb_build_object('billingNos', jsonb_build_array(cands->0->'billingNo'), 'expected', amt, 'diff', 0);
    elsif n_name > 1 and sum_name = amt then
      verdict := 'combined';
      sugg := jsonb_build_object('billingNos', (select jsonb_agg(x->'billingNo') from jsonb_array_elements(by_name) x), 'expected', sum_name, 'diff', 0);
    elsif n_name = 1 then
      verdict := 'amount_diff';
      sugg := jsonb_build_object('billingNos', jsonb_build_array(by_name->0->'billingNo'), 'expected', sum_name, 'diff', amt - sum_name);
    elsif n_name > 1 then
      verdict := 'amount_diff'; sugg := null;   -- 여러 건 중 일부만 냈을 수 있음 → 후보 보고 확인
    elsif jsonb_array_length(by_amt) > 0 then
      verdict := 'amount_only'; sugg := null;
    else
      verdict := 'none'; sugg := null;
    end if;

    out := out || jsonb_build_array(jsonb_build_object('row', r, 'verdict', verdict,
      'autoOk', verdict in ('exact','combined'), 'suggestion', sugg,
      'nameCandidates', by_name, 'amountCandidates', by_amt));
  end loop;
  return jsonb_build_object('ok', true, 'results', out,
    'summary', (select jsonb_object_agg(v, c) from (select x->>'verdict' v, count(*) c from jsonb_array_elements(out) x group by 1) s));
end $$;

-- 미입금 목록에 브랜드 입금 명의도 함께 표시
create or replace function public.ccos_sync_billing_open() returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', bb.id, 'billingNo', bb.billing_no, 'party', coalesce(br.name, bb.party), 'yearMonth', bb.year_month, 'kind', bb.kind,
    'amountTotal', bb.amount_total, 'currency', bb.currency, 'bank', bb.bank, 'payerKana', bb.payer_kana,
    'brandPayerNames', coalesce(to_jsonb(br.bill_payer_kana), '[]'::jsonb),
    'dueOn', bb.due_on, 'status', bb.status, 'paymentId', bb.payment_id) order by bb.due_on nulls last), '[]'::jsonb)
  from public.brand_billings bb left join public.brands br on br.id = bb.brand_id
  where bb.status in ('issued','needs_check');
$$;

-- ── 4) 청구 기록 만들기 (청구서 발행 세션용) ────────────────────
-- 입력 예:
-- {"billingNo":"INV-20261211-001", "brand":"Ameli", "yearMonth":"2026-12", "kind":"monthly",
--  "issuedOn":"2026-12-11", "dueOn":"2027-01-31", "sendVia":"mail",
--  "lines":[{"label":"2026年12月 コンテンツ制作", "qty":1, "unit":550000},
--           {"label":"二次利用 9月リール", "qty":1, "unit":20000, "allocate":true, "creatorCode":"CC001", "ratio":50, "ledgerNo":"SEC-011"}]}
--  * brand: 브랜드 이름·별칭(대소문자 무시) 또는 brandId. 브랜드가 아니면 party(청구처)만
--  * bank / taxApplicable / docLang / payerKana 를 비우면 브랜드 기본값 사용
--  * 같은 청구번호가 이미 있으면 새로 만들지 않고 기존 기록을 돌려줌 (deduped=true, 내용이 다르면 differs=true)
--  * 입금 관련 칸(paidOn·paidAmount·paymentId, status paid/needs_check/void)은 받지 않음 → 입금은 ccos_sync_billing_mark_paid
create or replace function public.ccos_sync_billing_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_no text := nullif(trim(coalesce(p->>'billingNo', '')), '');
  v_ym text := nullif(trim(coalesce(p->>'yearMonth', '')), '');
  v_kind text := coalesce(nullif(p->>'kind', ''), 'monthly');
  v_status text := coalesce(nullif(p->>'status', ''), 'issued');
  br public.brands%rowtype; ex public.brand_billings%rowtype; nb public.brand_billings%rowtype;
  li jsonb; lines jsonb := '[]'; cid uuid; bad text[] := '{}'; k text; in_total numeric;
  v_tax boolean; v_rate numeric := 0.10;
begin
  if auth.uid() is not null and not public.is_admin() then
    return jsonb_build_object('ok', false, 'error', '관리자만 사용할 수 있습니다');
  end if;
  perform set_config('ccos.via', 'sync', true);

  -- 입금 관련 칸은 받지 않음
  foreach k in array array['paidOn','paid_on','paidAmount','paid_amount','paymentId','payment_id'] loop
    if p ? k then bad := bad || k; end if;
  end loop;
  if cardinality(bad) > 0 then
    return jsonb_build_object('ok', false, 'error', '입금 관련 칸은 넣을 수 없습니다. 입금은 ccos_sync_billing_mark_paid 로 처리하세요', 'fields', to_jsonb(bad));
  end if;
  if v_status not in ('draft','issued') then
    return jsonb_build_object('ok', false, 'error', 'status 는 draft(발행 전) 또는 issued(청구)만 가능합니다');
  end if;
  if v_no is null then return jsonb_build_object('ok', false, 'error', 'billingNo(청구번호) 필요'); end if;
  if v_ym is null or v_ym !~ '^\d{4}-\d{2}$' then return jsonb_build_object('ok', false, 'error', 'yearMonth(귀속 월) YYYY-MM 필요'); end if;
  if v_kind not in ('monthly','secondary','kogs_fee','spot','collab','other') then
    return jsonb_build_object('ok', false, 'error', 'kind 는 monthly/secondary/kogs_fee/spot/collab/other 중 하나');
  end if;

  -- 브랜드 찾기 (이름·별칭, 대소문자 무시)
  if nullif(p->>'brandId', '') is not null then
    select * into br from public.brands where id = (p->>'brandId')::uuid;
    if not found then return jsonb_build_object('ok', false, 'error', 'brandId 를 찾을 수 없음'); end if;
  elsif nullif(trim(coalesce(p->>'brand', '')), '') is not null then
    select * into br from public.brands
     where lower(name) = lower(trim(p->>'brand'))
        or exists (select 1 from unnest(aliases) a where lower(a) = lower(trim(p->>'brand')))
     limit 1;
    if not found then return jsonb_build_object('ok', false, 'error', '브랜드를 찾을 수 없음: ' || (p->>'brand')); end if;
  elsif nullif(trim(coalesce(p->>'party', '')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'brand(브랜드) 또는 party(청구처) 필요');
  end if;

  -- 줄 항목 확인 (creatorCode → creatorId)
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') = 0 then
    return jsonb_build_object('ok', false, 'error', 'lines(줄 항목) 1개 이상 필요');
  end if;
  for li in select * from jsonb_array_elements(p->'lines') loop
    if nullif(trim(coalesce(li->>'label', '')), '') is null then return jsonb_build_object('ok', false, 'error', '줄 항목에 label 필요'); end if;
    if (li->>'unit') is null or (li->>'unit') !~ '^-?\d+(\.\d+)?$' then return jsonb_build_object('ok', false, 'error', '줄 항목 unit(단가, 세전 숫자) 필요: ' || (li->>'label')); end if;
    cid := nullif(li->>'creatorId', '')::uuid;
    if cid is null and nullif(li->>'creatorCode', '') is not null then
      select id into cid from public.creators where upper(code) = upper(li->>'creatorCode');
      if cid is null then return jsonb_build_object('ok', false, 'error', '크리에이터 번호를 찾을 수 없음: ' || (li->>'creatorCode')); end if;
    end if;
    if coalesce((li->>'allocate')::boolean, false) and cid is null then
      return jsonb_build_object('ok', false, 'error', '배분 대상 줄에는 creatorCode 또는 creatorId 필요: ' || (li->>'label'));
    end if;
    lines := lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'label', trim(li->>'label'), 'qty', coalesce(nullif(li->>'qty', '')::numeric, 1), 'unit', (li->>'unit')::numeric,
      'allocate', coalesce((li->>'allocate')::boolean, false), 'creatorId', cid,
      'ratio', coalesce(nullif(li->>'ratio', '')::numeric, 50), 'ledgerNo', nullif(li->>'ledgerNo', ''), 'secondaryId', nullif(li->>'secondaryId', ''))));
  end loop;

  v_tax := coalesce((p->>'taxApplicable')::boolean, br.bill_tax_applicable, true);
  select round(coalesce(sum((x->>'qty')::numeric * (x->>'unit')::numeric), 0)) into in_total from jsonb_array_elements(lines) x;
  in_total := in_total + case when v_tax then round(in_total * v_rate) else 0 end;

  -- 같은 청구번호 → 기존 기록 반환
  select * into ex from public.brand_billings where billing_no = v_no;
  if found then
    return jsonb_build_object('ok', true, 'deduped', true, 'id', ex.id, 'billingNo', ex.billing_no, 'status', ex.status,
      'amountTotal', ex.amount_total, 'yearMonth', ex.year_month,
      'differs', (ex.amount_total <> in_total or ex.year_month <> v_ym or ex.brand_id is distinct from br.id));
  end if;

  begin
    insert into public.brand_billings
      (billing_no, brand_id, party, year_month, kind, issued_on, due_on, currency, doc_lang, send_via, bank,
       tax_applicable, tax_rate, lines, payer_kana, status, replaces_no, merged_from_nos, note)
    values
      (v_no, br.id, coalesce(nullif(trim(coalesce(p->>'party', '')), ''), br.billing_party), v_ym, v_kind,
       nullif(p->>'issuedOn', '')::date, nullif(p->>'dueOn', '')::date,
       coalesce(nullif(p->>'currency', ''), 'JPY'),
       coalesce(nullif(p->>'docLang', ''), br.bill_doc_lang, 'ja'),
       nullif(p->>'sendVia', ''),
       coalesce(nullif(p->>'bank', ''), br.bill_bank, 'GMO'),
       v_tax, v_rate, lines,
       coalesce(nullif(trim(coalesce(p->>'payerKana', '')), ''), nullif(array_to_string(br.bill_payer_kana, '; '), '')),
       v_status, nullif(p->>'replacesNo', ''),
       coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p->'mergedFromNos', '[]')) x), '{}'),
       nullif(p->>'note', ''))
    returning * into nb;
  exception when unique_violation then
    -- 동시에 같은 번호가 만들어진 경우
    select * into ex from public.brand_billings where billing_no = v_no;
    return jsonb_build_object('ok', true, 'deduped', true, 'id', ex.id, 'billingNo', ex.billing_no, 'status', ex.status, 'amountTotal', ex.amount_total);
  end;

  return jsonb_build_object('ok', true, 'deduped', false, 'id', nb.id, 'billingNo', nb.billing_no, 'status', nb.status,
    'bank', nb.bank, 'taxApplicable', nb.tax_applicable, 'docLang', nb.doc_lang, 'payerKana', nb.payer_kana,
    'amountExTax', nb.amount_ex_tax, 'tax', nb.tax, 'amountTotal', nb.amount_total,
    'allocations', (select count(*) from public.creator_allocations where billing_id = nb.id));
end $$;

revoke all on function public.ccos_sync_billing_create(jsonb) from public, anon;
grant execute on function public.ccos_sync_billing_create(jsonb) to authenticated;   -- 함수 안에서 관리자 확인
revoke all on function public.ccos_sync_billing_match(jsonb) from public, anon;
grant execute on function public.ccos_sync_billing_match(jsonb) to authenticated;
revoke all on function public.ccos_sync_billing_open() from public, anon, authenticated;
revoke all on function public.ccos_billing_payer_names(text, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
