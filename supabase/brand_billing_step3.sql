-- 3단계: 브랜드 청구 현황 · KOGS 파견 인원 · 배분 대상 · 입금 대조 (2026-12-09)
-- 새 표·함수만 추가합니다. 기존 데이터는 바꾸지 않습니다. 다시 실행해도 안전합니다.
-- 실행 순서: ① 이 파일 → ② brand_billing_step3_data.sql (기존 台帳 이관 + KOGS 인원)
--
-- 규칙 요약
--  * 입금 처리(청구 → 입금 완료)는 ccos_sync_billing_mark_paid 함수로만 됩니다. (관리자 화면 버튼도 같은 함수 사용)
--    표를 직접 고쳐서 입금 처리하려고 하면 막힙니다. 이미 입금된 청구는 다시 처리되지 않습니다.
--  * 배분(CC 몫) 계산은 billing_sync_allocations 한 곳에서만 합니다. 청구 기록이 바뀔 때 자동으로 다시 계산됩니다.
--  * 배분 규칙은 "정산 회차" 기준입니다.
--      第1回(2026-12-10 지급, 이관 데이터): 청구액(세전)×50% + 소비세  → rule = 'claim'
--      第2回부터: 입금액(세금 포함)×50%를 세전·소비세로 분할        → rule = 'paid'
--        세전 = 반올림(입금액×50%×10/11), 소비세 = 나머지. 원천징수 없음. 해외(SBJ) 입금도 같은 방식.
--    第1回로 지급 완료된 행(settlement_round = 1)과 지급 완료(paid_out) 행은 다시 계산하지 않습니다.
--  * 입금액이 청구 합계와 다르면(해외 송금 수수료 차감 등) 자동 확정하지 않고 "확인 필요"로 남깁니다.

-- ── 1) 입금 기록 (은행 CSV 1줄 = 1건) ─────────────────────────
create table if not exists public.billing_payments (
  id              uuid primary key default gen_random_uuid(),
  paid_on         date not null,
  amount          numeric not null,            -- 은행 CSV의 실제 입금액
  bank            text,                        -- GMO / SBJ
  payer_name      text,                        -- 송금자 이름 (CSV 원문)
  status          text not null default 'needs_check',  -- confirmed 확정 / needs_check 확인 필요 / canceled 취소
  expected_amount numeric,                     -- 묶인 청구 합계
  diff            numeric,                     -- 입금액 - 청구 합계
  reason          text,                        -- 금액 차이 확정·취소 사유
  raw             jsonb,                       -- CSV 원본 줄
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  confirmed_at    timestamptz
);
do $$ begin
  alter table public.billing_payments add constraint billing_payments_status_chk check (status in ('confirmed','needs_check','canceled'));
exception when duplicate_object then null; end $$;

-- ── 2) 브랜드 청구 기록 (줄 항목 lines 포함) ─────────────────
create table if not exists public.brand_billings (
  id              uuid primary key default gen_random_uuid(),
  billing_no      text,                        -- 청구번호 (INV-YYYYMMDD-NNN / No.YYYYMMDD-001 …)
  brand_id        uuid references public.brands on delete set null,
  party           text,                        -- 청구처 표시명 (예: KOGS, 팀크리투스)
  year_month      text not null,               -- 귀속 월 YYYY-MM
  kind            text not null default 'monthly',  -- monthly 월 정액 / secondary 2차 이용 / kogs_fee KOGS 수수료 / spot 이벤트 / collab 콜라보 판매 수익 / other
  issued_on       date,                        -- 발행일
  due_on          date,                        -- 지급기한
  currency        text not null default 'JPY',
  doc_lang        text not null default 'ja',  -- 청구서 언어 ja 일문 / en 영문
  send_via        text,                        -- 발송 수단 mail / slack / line
  bank            text,                        -- 받을 계좌 GMO / SBJ
  tax_applicable  boolean not null default true,   -- 소비세 대상 여부 (해외 청구 = false)
  tax_rate        numeric not null default 0.10,
  lines           jsonb not null default '[]', -- [{key,label,qty,unit,amount,allocate,creatorId,ratio,ledgerNo,secondaryId}]
  amount_ex_tax   numeric not null default 0,  -- 자동 계산
  tax             numeric not null default 0,  -- 자동 계산
  amount_total    numeric not null default 0,  -- 자동 계산
  payer_kana      text,                        -- 입금자 이름(카나) — 은행 CSV 대조용
  status          text not null default 'issued',  -- draft 발행 전 / issued 청구 / needs_check 확인 필요 / paid 입금 완료 / void 무효
  replaces_no     text,                        -- 이 청구가 대체한(재발행 전) 청구번호
  merged_from_nos text[] not null default '{}',-- 이 청구에 합산된 원본 청구번호들
  void_reason     text,
  paid_on         date,                        -- 함수만 기록
  paid_amount     numeric,                     -- 함수만 기록 (이 청구에 해당하는 실제 입금액)
  payment_id      uuid references public.billing_payments on delete set null,
  note            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists brand_billings_no_uq on public.brand_billings (billing_no) where billing_no is not null;
create index if not exists brand_billings_month_idx on public.brand_billings (year_month);
do $$ begin
  alter table public.brand_billings add constraint brand_billings_kind_chk check (kind in ('monthly','secondary','kogs_fee','spot','collab','other'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.brand_billings add constraint brand_billings_status_chk check (status in ('draft','issued','needs_check','paid','void'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.brand_billings add constraint brand_billings_lang_chk check (doc_lang in ('ja','en'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.brand_billings add constraint brand_billings_send_chk check (send_via is null or send_via in ('mail','slack','line'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.brand_billings add constraint brand_billings_void_chk check (status <> 'void' or coalesce(trim(void_reason), '') <> '');
exception when duplicate_object then null; end $$;

-- ── 3) KOGS 파견 인원 (기본 수수료 1줄 + 인원별) ─────────────
create table if not exists public.kogs_staff (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null default 'staff',   -- base 기본 업무위탁수수료 / staff 파견 인원
  name        text not null,
  monthly_fee numeric not null default 0,
  start_date  date,                            -- 비어 있으면 처음부터
  end_date    date,                            -- 비어 있으면 계속
  note        text,
  sort        int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
do $$ begin
  alter table public.kogs_staff add constraint kogs_staff_kind_chk check (kind in ('base','staff'));
exception when duplicate_object then null; end $$;

-- ── 4) 배분 대상 (1행 = 크리에이터 × 콘텐츠 × 브랜드 청구, 二次利用料_配分台帳와 같은 단위) ──
create table if not exists public.creator_allocations (
  id                   uuid primary key default gen_random_uuid(),
  ledger_no            text unique,            -- 管理No (SEC-001 …) 비우면 자동 번호
  billing_id           uuid references public.brand_billings on delete set null,
  line_key             text,                   -- 청구 줄 key
  billing_no           text,                   -- ブランド請求書No.
  brand_id             uuid references public.brands on delete set null,
  brand_label          text,                   -- 台帳 표기 (예: WHIPPED（Semo Company）)
  kind                 text not null default 'secondary', -- secondary 2차 이용 / collab 콜라보 판매 수익 / spot 이벤트 / other
  target               text,                   -- 対象コンテンツ・条件
  creator_id           uuid not null references public.creators on delete restrict,
  year_month           text,                   -- 귀속 월
  ratio                numeric not null default 50,  -- CC 몫 %
  rule                 text not null default 'paid', -- claim 청구액 기준(第1回) / paid 입금액 기준(第2回~)
  claim_ex_tax         numeric,                -- 請求額(税抜)
  base_paid            numeric,                -- 배분 기준 입금액(세금 포함, 이 줄 몫)
  alloc_ex_tax         numeric,                -- 配分額(税抜)
  tax                  numeric,                -- 消費税
  alloc_total          numeric,                -- 配分額(税込)
  status               text not null default 'awaiting_payment', -- not_billed 청구 전 / awaiting_payment 입금 대기 / eligible 배분 대상 / paid_out 지급 완료 / excluded 대상 외
  settlement_round     int,                    -- 精算回 (第N回)
  payout_invoice_no    text,                   -- 合算先請求書 (예: INV-2026-11-CC001)
  paid_out_on          date,                   -- 振込日
  brand_paid_on        date,                   -- 브랜드 입금일
  advance              boolean not null default false, -- 선지급 예외
  advance_reason       text,
  secondary_request_id uuid references public.secondary_usage_requests on delete set null,
  note                 text,                   -- 根拠・備考
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (billing_id, line_key)
);
create index if not exists creator_allocations_creator_idx on public.creator_allocations (creator_id);
do $$ begin
  alter table public.creator_allocations add constraint ca_status_chk check (status in ('not_billed','awaiting_payment','eligible','paid_out','excluded'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.creator_allocations add constraint ca_rule_chk check (rule in ('claim','paid'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.creator_allocations add constraint ca_advance_chk check (not advance or coalesce(trim(advance_reason), '') <> '');
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.creator_allocations add constraint ca_paidout_chk check (status <> 'paid_out' or (settlement_round is not null and paid_out_on is not null));
exception when duplicate_object then null; end $$;

-- ── 5) 변경 기록 ─────────────────────────────────────────
create table if not exists public.billing_events (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  db_user    text not null default current_user,
  actor      uuid default auth.uid(),
  via        text,                             -- 'sync' = ccos_sync_* 함수 경유
  billing_id uuid,
  billing_no text,
  op         text not null,                    -- INSERT / UPDATE / DELETE / payment / payment_needs_check / payment_undo
  changed    jsonb,
  old_row    jsonb
);
create index if not exists billing_events_at_idx on public.billing_events (at desc);

-- ── 6) 권한 (RLS) ────────────────────────────────────────
alter table public.billing_payments    enable row level security;
alter table public.brand_billings      enable row level security;
alter table public.kogs_staff          enable row level security;
alter table public.creator_allocations enable row level security;
alter table public.billing_events      enable row level security;

drop policy if exists bp_admin on public.billing_payments;
create policy bp_admin on public.billing_payments for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists bb_admin on public.brand_billings;
create policy bb_admin on public.brand_billings for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists ks_admin on public.kogs_staff;
create policy ks_admin on public.kogs_staff for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists be_admin_read on public.billing_events;
create policy be_admin_read on public.billing_events for select using (public.is_admin());
drop policy if exists ca_admin on public.creator_allocations;
create policy ca_admin on public.creator_allocations for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists ca_creator_read on public.creator_allocations;
create policy ca_creator_read on public.creator_allocations for select using (creator_id = public.my_creator_id());

-- ── 7) 이름 정리 (은행 CSV 송금자 ↔ 입금자 이름(카나) 대조용) ──
-- 반각 카나 → 전각(NFKC), 공백·괄호·법인 표기 제거, 소문자
create or replace function public.ccos_norm_payer(t text) returns text
language sql immutable as $$
  select lower(regexp_replace(normalize(coalesce(t, ''), NFKC),
    'カブシキガイシャ|ユウゲンガイシャ|ゴウドウガイシャ|株式会社|有限会社|合同会社|カ\)|\(カ|ユ\)|\(ユ|ド\)|\(ド|[[:space:]()（）・.,，、。\-－ー]', '', 'g'));
$$;

-- ── 8) 배분 계산 (유일한 계산 장소) ───────────────────────────
create or replace function public.billing_sync_allocations(bid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  b public.brand_billings%rowtype;
  li jsonb; k text; keys text[] := '{}';
  r numeric; incl numeric; base numeric; ex numeric; tot numeric; st text; akind text; lbl text;
begin
  select * into b from public.brand_billings where id = bid;
  if not found then return; end if;
  akind := case b.kind when 'secondary' then 'secondary' when 'collab' then 'collab' when 'spot' then 'spot' else 'other' end;
  select bb.name || coalesce('（' || nullif(bb.bill_company, '') || '）', '') into lbl from public.brands bb where bb.id = b.brand_id;
  lbl := coalesce(lbl, b.party);

  for li in select * from jsonb_array_elements(b.lines) loop
    continue when not coalesce((li->>'allocate')::boolean, false) or nullif(li->>'creatorId', '') is null;
    k := li->>'key';
    keys := keys || k;
    r := coalesce(nullif(li->>'ratio', '')::numeric, 50);

    -- 台帳에 먼저 등록된 행(예: SEC-011 「청구 전」)과 연결
    if nullif(li->>'ledgerNo', '') is not null then
      update public.creator_allocations set billing_id = b.id, line_key = k
       where ledger_no = li->>'ledgerNo' and billing_id is null;
    end if;

    -- 이 줄의 세금 포함 금액
    incl := coalesce((li->>'amount')::numeric, 0) * case when b.tax_applicable then 1 + b.tax_rate else 1 end;
    if b.status = 'paid' then
      -- 실제 입금액을 줄 금액 비율로 나눔 (청구 합계와 같으면 = 줄 금액)
      base := case when b.amount_total > 0 then round(coalesce(b.paid_amount, 0) * incl / b.amount_total) else 0 end;
      st := 'eligible';
    else
      base := round(incl);   -- 입금 전: 예상액
      st := case b.status when 'draft' then 'not_billed' when 'void' then 'excluded' else 'awaiting_payment' end;
    end if;
    tot := round(base * r / 100);
    ex  := round(base * r / 100 * 10 / 11);

    insert into public.creator_allocations as a
      (billing_id, line_key, billing_no, brand_id, brand_label, kind, target, creator_id, year_month, ratio, rule,
       claim_ex_tax, base_paid, alloc_ex_tax, tax, alloc_total, status, brand_paid_on, secondary_request_id)
    values
      (b.id, k, b.billing_no, b.brand_id, lbl, akind, li->>'label', (li->>'creatorId')::uuid, b.year_month, r, 'paid',
       (li->>'amount')::numeric, base, ex, tot - ex, tot, st, b.paid_on, nullif(li->>'secondaryId', '')::uuid)
    on conflict (billing_id, line_key) do update set
       billing_no = excluded.billing_no, brand_id = excluded.brand_id,
       brand_label = coalesce(a.brand_label, excluded.brand_label), kind = excluded.kind,
       target = excluded.target, creator_id = excluded.creator_id, year_month = coalesce(a.year_month, excluded.year_month),
       ratio = excluded.ratio, claim_ex_tax = excluded.claim_ex_tax, brand_paid_on = excluded.brand_paid_on,
       secondary_request_id = coalesce(excluded.secondary_request_id, a.secondary_request_id),
       -- 第2回 규칙: 입금액 기준. 第1回(claim) 행은 청구액 기준 그대로
       base_paid    = case when a.rule = 'claim' then a.base_paid else excluded.base_paid end,
       alloc_ex_tax = case when a.rule = 'claim' then round(excluded.claim_ex_tax * excluded.ratio / 100) else excluded.alloc_ex_tax end,
       tax          = case when a.rule = 'claim' then round(round(excluded.claim_ex_tax * excluded.ratio / 100) * 0.10) else excluded.tax end,
       alloc_total  = case when a.rule = 'claim' then round(excluded.claim_ex_tax * excluded.ratio / 100) + round(round(excluded.claim_ex_tax * excluded.ratio / 100) * 0.10) else excluded.alloc_total end,
       status       = case when a.status = 'excluded' and excluded.status <> 'excluded' and b.status <> 'void' then a.status else excluded.status end,
       updated_at   = now()
     where a.status <> 'paid_out' and coalesce(a.settlement_round, 0) <> 1;
  end loop;

  -- 줄이 빠졌거나 배분 대상에서 뺀 행 정리 (지급 완료·第1回 행은 남김)
  delete from public.creator_allocations
   where billing_id = bid and not (line_key = any(keys))
     and status <> 'paid_out' and coalesce(settlement_round, 0) <> 1;
end $$;

-- ── 9) 청구 기록 트리거: 합계 자동 계산 + 입금 칸 보호 + 기록 + 배분 재계산 ──
create or replace function public.brand_billings_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  via_fn boolean := coalesce(current_setting('ccos.billing_pay', true), '') = '1';
  arr jsonb := '[]'; li jsonb; amt numeric; ex numeric := 0;
begin
  if tg_op = 'DELETE' then
    if old.status in ('paid','needs_check') then
      raise exception '입금 처리된(또는 확인 필요) 청구는 삭제할 수 없습니다. 무효(void)로 바꾸세요.';
    end if;
    delete from public.creator_allocations
     where billing_id = old.id and status <> 'paid_out' and coalesce(settlement_round, 0) <> 1;
    return old;
  end if;

  -- 입금 관련 칸은 ccos_sync_billing_mark_paid / ccos_sync_billing_undo_payment 만 바꿀 수 있음
  if not via_fn then
    if tg_op = 'INSERT' and (new.status in ('paid','needs_check') or new.paid_on is not null or new.paid_amount is not null or new.payment_id is not null) then
      raise exception '입금 처리는 ccos_sync_billing_mark_paid 로만 할 수 있습니다.';
    end if;
    if tg_op = 'UPDATE' and (
         (new.status is distinct from old.status and (new.status in ('paid','needs_check') or old.status in ('paid','needs_check')))
         or new.paid_on is distinct from old.paid_on or new.paid_amount is distinct from old.paid_amount
         or new.payment_id is distinct from old.payment_id) then
      raise exception '입금 처리·취소는 ccos_sync_billing_mark_paid / ccos_sync_billing_undo_payment 로만 할 수 있습니다.';
    end if;
    if tg_op = 'UPDATE' and old.status = 'paid' and (
         new.lines is distinct from old.lines or new.tax_applicable is distinct from old.tax_applicable or new.tax_rate is distinct from old.tax_rate) then
      raise exception '입금 완료된 청구의 줄·금액은 바꿀 수 없습니다. 먼저 입금 처리를 취소하세요.';
    end if;
  end if;

  -- 줄 정리: key 부여, 금액 = 수량 × 단가 (amount가 있으면 그 값)
  for li in select * from jsonb_array_elements(coalesce(new.lines, '[]')) loop
    amt := coalesce(nullif(li->>'amount', '')::numeric,
                    coalesce(nullif(li->>'qty', '')::numeric, 1) * coalesce(nullif(li->>'unit', '')::numeric, 0));
    li := li || jsonb_build_object('key', coalesce(nullif(li->>'key', ''), gen_random_uuid()::text), 'amount', amt,
                                   'allocate', coalesce((li->>'allocate')::boolean, false));
    arr := arr || jsonb_build_array(li);
    ex := ex + amt;
  end loop;
  new.lines := arr;
  new.amount_ex_tax := ex;
  new.tax := case when new.tax_applicable then round(ex * new.tax_rate) else 0 end;
  new.amount_total := new.amount_ex_tax + new.tax;
  new.updated_at := now();
  return new;
end $$;

create or replace function public.brand_billings_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare diff jsonb := '{}'; k text; o jsonb; n jsonb;
begin
  if tg_op = 'UPDATE' then
    o := to_jsonb(old); n := to_jsonb(new);
    for k in select jsonb_object_keys(n) loop
      continue when k = 'updated_at';
      if (o->k) is distinct from (n->k) then diff := diff || jsonb_build_object(k, jsonb_build_array(o->k, n->k)); end if;
    end loop;
    if diff = '{}'::jsonb then return new; end if;
  end if;
  insert into public.billing_events (via, billing_id, billing_no, op, changed, old_row)
  values (nullif(current_setting('ccos.via', true), ''), coalesce(new.id, old.id), coalesce(new.billing_no, old.billing_no), tg_op,
          case when tg_op = 'UPDATE' then diff when tg_op = 'INSERT' then to_jsonb(new) end,
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end);
  if tg_op <> 'DELETE' then perform public.billing_sync_allocations(new.id); end if;
  return coalesce(new, old);
end $$;

drop trigger if exists trg_brand_billings_before on public.brand_billings;
create trigger trg_brand_billings_before before insert or update or delete on public.brand_billings
  for each row execute function public.brand_billings_before();
drop trigger if exists trg_brand_billings_after on public.brand_billings;
create trigger trg_brand_billings_after after insert or update or delete on public.brand_billings
  for each row execute function public.brand_billings_after();

-- ── 10) 배분 행 트리거: 자동 번호 + 지급 완료 조건 ───────────────
create or replace function public.creator_allocations_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare nextno int;
begin
  if tg_op = 'INSERT' and coalesce(new.ledger_no, '') = '' then
    perform pg_advisory_xact_lock(hashtext('creator_allocations_ledger_no'));
    select coalesce(max((regexp_match(ledger_no, '^SEC-(\d+)$'))[1]::int), 0) + 1 into nextno
      from public.creator_allocations;
    new.ledger_no := 'SEC-' || lpad(nextno::text, 3, '0');
  end if;
  -- 지급 완료는 입금 확인(eligible) 후에만. 선지급 예외(사유 필수)는 허용
  -- (이관 데이터처럼 처음부터 지급 완료로 넣는 INSERT는 허용)
  if tg_op = 'UPDATE' and new.status = 'paid_out' and old.status not in ('paid_out','eligible') and not new.advance then
    raise exception '입금 확인 전에는 지급 완료로 바꿀 수 없습니다. 선지급이면 사유와 함께 선지급 표시를 먼저 하세요. (%)', new.ledger_no;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_creator_allocations_before on public.creator_allocations;
create trigger trg_creator_allocations_before before insert or update on public.creator_allocations
  for each row execute function public.creator_allocations_before();

-- ── 11) 입금 처리 (CSV 대조 결과 · 관리자 화면 버튼 공통, 유일한 입금 처리 경로) ──
-- 새 입금: {"billingNos":["INV-..."] 또는 "billingIds":[uuid], "paidOn":"2026-12-03", "amount":66000,
--           "bank":"GMO", "payerName":"ｶ)ｾﾓｶﾝﾊﾟﾆｰ", "raw":{...}, "confirmMismatch":false, "reason":""}
--   → 입금액 = 청구 합계면 입금 완료. 다르면 "확인 필요"로 남김(confirmMismatch=true + reason 이면 바로 확정).
-- 확인 필요 건 확정: {"paymentId":uuid, "confirmMismatch":true, "reason":"해외 송금 수수료 ¥1,500 차감"}
create or replace function public.ccos_sync_billing_mark_paid(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pay public.billing_payments%rowtype;
  ids uuid[]; nos text[]; missing text[];
  amt numeric; expected numeric; share numeric; remaining numeric; i int := 0; cnt int;
  confirm boolean := coalesce((p->>'confirmMismatch')::boolean, false);
  v_reason text := nullif(trim(coalesce(p->>'reason', '')), '');
  b record; bad text;
begin
  if auth.uid() is not null and not public.is_admin() then
    return jsonb_build_object('ok', false, 'error', '관리자만 입금 처리할 수 있습니다');
  end if;
  perform set_config('ccos.via', 'sync', true);
  perform set_config('ccos.billing_pay', '1', true);

  if p ? 'paymentId' then
    -- A) 「확인 필요」로 남긴 입금을 확정
    select * into pay from public.billing_payments where id = (p->>'paymentId')::uuid for update;
    if not found then return jsonb_build_object('ok', false, 'error', '입금 기록을 찾을 수 없음'); end if;
    if pay.status <> 'needs_check' then return jsonb_build_object('ok', false, 'error', '이미 처리된 입금입니다 (' || pay.status || ')'); end if;
    if not confirm or v_reason is null then
      return jsonb_build_object('ok', false, 'error', '금액 차이를 확정하려면 confirmMismatch=true 와 reason(사유)이 필요합니다');
    end if;
    select array_agg(id order by id) into ids from public.brand_billings where payment_id = pay.id;
    if ids is null then return jsonb_build_object('ok', false, 'error', '이 입금에 묶인 청구가 없습니다'); end if;
    amt := pay.amount;
  else
    -- B) 새 입금
    amt := nullif(p->>'amount', '')::numeric;
    if amt is null or amt <= 0 then return jsonb_build_object('ok', false, 'error', 'amount(실제 입금액) 필요'); end if;
    if nullif(p->>'paidOn', '') is null then return jsonb_build_object('ok', false, 'error', 'paidOn(입금일) 필요'); end if;
    if p ? 'billingIds' then
      select array_agg(x::uuid) into ids from jsonb_array_elements_text(p->'billingIds') x;
      if ids is not null and (select count(*) from public.brand_billings where id = any(ids)) <> array_length(ids, 1) then
        return jsonb_build_object('ok', false, 'error', '찾을 수 없는 청구 id가 있습니다');
      end if;
    else
      select array_agg(x) into nos from jsonb_array_elements_text(coalesce(p->'billingNos', '[]')) x;
      select array_agg(id order by id) into ids from public.brand_billings where billing_no = any(nos);
      select array_agg(n) into missing from unnest(nos) n where not exists (select 1 from public.brand_billings where billing_no = n);
      if missing is not null then return jsonb_build_object('ok', false, 'error', '청구번호를 찾을 수 없음', 'missing', to_jsonb(missing)); end if;
    end if;
    if ids is null or array_length(ids, 1) is null then return jsonb_build_object('ok', false, 'error', '청구(billingNos 또는 billingIds) 필요'); end if;

    perform 1 from public.brand_billings where id = any(ids) for update;
    -- 중복 방지: 이미 입금 완료 / 확인 대기 / 무효
    select string_agg(coalesce(billing_no, id::text) || '(' || status || ')', ', ') into bad
      from public.brand_billings where id = any(ids) and (status in ('paid','needs_check','void') or payment_id is not null);
    if bad is not null then return jsonb_build_object('ok', false, 'error', '이미 입금 처리됐거나 확인 대기·무효인 청구가 있습니다: ' || bad); end if;
    -- 같은 입금(날짜·금액·송금자)이 이미 기록됐는지
    if exists (select 1 from public.billing_payments
                where paid_on = (p->>'paidOn')::date and amount = amt
                  and public.ccos_norm_payer(payer_name) = public.ccos_norm_payer(p->>'payerName')
                  and status in ('confirmed','needs_check')) then
      return jsonb_build_object('ok', false, 'error', '같은 입금(날짜·금액·송금자)이 이미 기록되어 있습니다');
    end if;

    insert into public.billing_payments (paid_on, amount, bank, payer_name, raw, reason)
    values ((p->>'paidOn')::date, amt, nullif(p->>'bank', ''), nullif(p->>'payerName', ''), p->'raw', v_reason)
    returning * into pay;
    update public.brand_billings set payment_id = pay.id where id = any(ids);
  end if;

  select sum(amount_total), count(*) into expected, cnt from public.brand_billings where id = any(ids);

  if amt <> expected and not (confirm and v_reason is not null) then
    update public.brand_billings set status = 'needs_check' where id = any(ids);
    update public.billing_payments set status = 'needs_check', expected_amount = expected, diff = amt - expected where id = pay.id;
    insert into public.billing_events (via, billing_id, op, changed)
    values ('sync', null, 'payment_needs_check', jsonb_build_object('paymentId', pay.id, 'amount', amt, 'expected', expected, 'billings', to_jsonb(ids)));
    return jsonb_build_object('ok', true, 'status', 'needs_check', 'paymentId', pay.id,
      'amount', amt, 'expected', expected, 'diff', amt - expected,
      'message', '입금액이 청구 합계와 달라 「확인 필요」로 남겼습니다');
  end if;

  -- 확정: 청구별 입금액 = 실제 입금액을 청구 합계 비율로 나눔 (끝수는 마지막 건)
  remaining := amt;
  for b in select id, amount_total from public.brand_billings where id = any(ids) order by amount_total, id loop
    i := i + 1;
    share := case when i = cnt then remaining when expected > 0 then round(amt * b.amount_total / expected) else 0 end;
    remaining := remaining - share;
    update public.brand_billings set status = 'paid', paid_on = pay.paid_on, paid_amount = share where id = b.id;
  end loop;
  update public.billing_payments
     set status = 'confirmed', confirmed_at = now(), expected_amount = expected, diff = amt - expected, reason = coalesce(v_reason, billing_payments.reason)
   where id = pay.id;
  -- 台帳에서 이관된 행(청구 기록과 아직 연결 안 된 행)에도 브랜드 입금일 표시
  update public.creator_allocations a set brand_paid_on = pay.paid_on
    from public.brand_billings bb
   where bb.id = any(ids) and a.billing_id is null and a.billing_no = bb.billing_no and a.brand_paid_on is null;
  insert into public.billing_events (via, op, changed)
  values ('sync', 'payment', jsonb_build_object('paymentId', pay.id, 'amount', amt, 'expected', expected, 'reason', v_reason, 'billings', to_jsonb(ids)));

  return jsonb_build_object('ok', true, 'status', 'paid', 'paymentId', pay.id, 'amount', amt, 'expected', expected, 'diff', amt - expected,
    'billings', (select jsonb_agg(coalesce(billing_no, id::text)) from public.brand_billings where id = any(ids)),
    'eligibleAllocations', (select count(*) from public.creator_allocations where billing_id = any(ids) and status = 'eligible'));
end $$;

-- ── 12) 입금 처리 취소 (잘못 대조한 경우) ─────────────────────
-- {"paymentId": uuid, "reason": "다른 청구 입금이었음"}  — 지급 완료된 배분 행은 그대로 둡니다.
create or replace function public.ccos_sync_billing_undo_payment(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pay public.billing_payments%rowtype; v_reason text := nullif(trim(coalesce(p->>'reason', '')), ''); paidout int;
begin
  if auth.uid() is not null and not public.is_admin() then
    return jsonb_build_object('ok', false, 'error', '관리자만 할 수 있습니다');
  end if;
  if v_reason is null then return jsonb_build_object('ok', false, 'error', 'reason(사유) 필요'); end if;
  perform set_config('ccos.via', 'sync', true);
  perform set_config('ccos.billing_pay', '1', true);
  select * into pay from public.billing_payments where id = (p->>'paymentId')::uuid for update;
  if not found then return jsonb_build_object('ok', false, 'error', '입금 기록을 찾을 수 없음'); end if;
  if pay.status = 'canceled' then return jsonb_build_object('ok', false, 'error', '이미 취소된 입금입니다'); end if;
  select count(*) into paidout from public.creator_allocations a join public.brand_billings bb on bb.id = a.billing_id
   where bb.payment_id = pay.id and a.status = 'paid_out' and not a.advance;
  update public.brand_billings set status = 'issued', paid_on = null, paid_amount = null, payment_id = null where payment_id = pay.id;
  update public.billing_payments set status = 'canceled', reason = v_reason where id = pay.id;
  insert into public.billing_events (via, op, changed)
  values ('sync', 'payment_undo', jsonb_build_object('paymentId', pay.id, 'reason', v_reason));
  return jsonb_build_object('ok', true, 'paymentId', pay.id,
    'warning', case when paidout > 0 then '이미 지급 완료된 배분 ' || paidout || '건은 그대로입니다. 확인하세요.' end);
end $$;

-- ── 13) 입금 CSV 대조 (읽기만, 아무것도 바꾸지 않음) ─────────────
-- 입력: [{"date":"2026-12-03","name":"ｼﾝｾｶﾞｲｲﾝﾀ-ﾅｼｮﾅﾙ","amount":66000,"bank":"SBJ"}, …]
-- 결과(줄마다): verdict
--   exact        이름·금액 일치 1건          → mark_paid 로 바로 처리 가능 (autoOk=true)
--   combined     같은 입금자의 미입금 청구 여러 건 합계와 일치 (autoOk=true)
--   amount_diff  이름은 맞는데 금액이 다름 (해외 송금 수수료 등) → mark_paid 하면 「확인 필요」로 남음
--   amount_only  금액만 일치, 이름 불일치  → YUTA 확인
--   none         후보 없음
--   already      같은 입금이 이미 기록됨   → 건너뜀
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

    -- 아직 입금 안 된 청구 (무효·합산/재발행으로 대체된 원본 제외)
    with openb as (
      select bb.* from public.brand_billings bb
       where bb.status = 'issued' and bb.payment_id is null
         and not exists (select 1 from public.brand_billings o
                          where o.status <> 'void' and o.id <> bb.id
                            and (bb.billing_no = any(o.merged_from_nos) or bb.billing_no = o.replaces_no))
    ), named as (
      select * from openb
       where public.ccos_norm_payer(payer_kana) <> '' and nm <> ''
         and (position(public.ccos_norm_payer(payer_kana) in nm) > 0 or position(nm in public.ccos_norm_payer(payer_kana)) > 0)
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
      verdict := 'amount_diff';   -- 여러 건 중 일부만 냈을 수 있음 → 후보 목록 보고 확인
      sugg := null;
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

-- ── 14) 미입금 청구 목록 (정기체크용) ─────────────────────────
create or replace function public.ccos_sync_billing_open() returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', bb.id, 'billingNo', bb.billing_no, 'party', coalesce(br.name, bb.party), 'yearMonth', bb.year_month, 'kind', bb.kind,
    'amountTotal', bb.amount_total, 'currency', bb.currency, 'bank', bb.bank, 'payerKana', bb.payer_kana,
    'dueOn', bb.due_on, 'status', bb.status, 'paymentId', bb.payment_id) order by bb.due_on nulls last), '[]'::jsonb)
  from public.brand_billings bb left join public.brands br on br.id = bb.brand_id
  where bb.status in ('issued','needs_check');
$$;

-- 함수 권한: 방문자(anon)는 사용 불가. 로그인 사용자는 함수 안에서 관리자인지 확인함.
revoke all on function public.ccos_sync_billing_mark_paid(jsonb)    from public, anon;
revoke all on function public.ccos_sync_billing_undo_payment(jsonb) from public, anon;
revoke all on function public.ccos_sync_billing_match(jsonb)        from public, anon;
revoke all on function public.ccos_sync_billing_open()              from public, anon, authenticated;
grant execute on function public.ccos_sync_billing_mark_paid(jsonb)    to authenticated;
grant execute on function public.ccos_sync_billing_undo_payment(jsonb) to authenticated;
grant execute on function public.ccos_sync_billing_match(jsonb)        to authenticated;
revoke all on function public.billing_sync_allocations(uuid)  from public, anon, authenticated;
revoke all on function public.brand_billings_before()         from public, anon, authenticated;
revoke all on function public.brand_billings_after()          from public, anon, authenticated;
revoke all on function public.creator_allocations_before()    from public, anon, authenticated;

notify pgrst, 'reload schema';
