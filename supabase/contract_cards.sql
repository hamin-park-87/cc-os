-- 계약 카드 (크리에이터 = 계약 조건 확인 / 브랜드 = 계약 현황) — 2026-12 정비 2차 작업 2
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다. 기존 데이터는 바꾸지 않습니다. (drop·delete 없음)
-- 계약서 원본은 구글 드라이브에서 관리하고, cc-os에는 링크만 저장합니다.
--
-- 이미 있는 칸은 그대로 다시 씁니다 (새로 만들지 않음):
--   creators.contract_date(계약 시작) / contract_end(계약 종료) / monthly_quota(월 게시 건수) /
--   fixed_cost(고정 보수 금액 — 평가 화면 회수율과 같은 칸) / pay_cycle(지급일)
--   brands.brand_type / contract_start / contract_end / monthly_quota / monthly_amount / billing_party(청구처)
--
-- 새로 추가하는 칸
--   creators: contract_signed_on(체결일) · pr_cap(월 게시 건수 중 81degree PR 상한) ·
--             shift_per_week(출근 週n回) · shift_remote(리모트 여부) · fixed_cost_tax(고정 보수 税別 excl / 税込 incl) ·
--             contract_doc_url(계약서 드라이브 링크) · contract_verified_at / contract_verified_by(「契約書と照合済み」 날짜·확인자)
--   brands:   contract_doc_url · contract_verified_at · contract_verified_by
--   creator_contract_changes: 크리에이터 계약 조건 변경 이력 (사유 필수 · 적용 시작 월) — 운영진만 조회
--
-- 자동 규칙(트리거): 계약 칸이 바뀌면 「照合済み」 표시가 자동으로 지워져 「照合が必要」로 돌아갑니다.
-- 실행 전에도 사이트는 정상 동작합니다. (계약 카드는 「DB 작업 필요」 안내만 표시, 다른 화면은 그대로)

-- 1) 크리에이터 계약 칸
alter table public.creators add column if not exists contract_signed_on   date;
alter table public.creators add column if not exists pr_cap               int;
alter table public.creators add column if not exists shift_per_week       numeric;
alter table public.creators add column if not exists shift_remote         boolean;
alter table public.creators add column if not exists fixed_cost_tax       text;
alter table public.creators add column if not exists contract_doc_url     text;
alter table public.creators add column if not exists contract_verified_at timestamptz;
alter table public.creators add column if not exists contract_verified_by text;
do $$ begin
  alter table public.creators add constraint creators_fixed_cost_tax_chk check (fixed_cost_tax is null or fixed_cost_tax in ('excl','incl'));
exception when duplicate_object then null; end $$;

-- 2) 브랜드 계약 칸
alter table public.brands add column if not exists contract_doc_url     text;
alter table public.brands add column if not exists contract_verified_at timestamptz;
alter table public.brands add column if not exists contract_verified_by text;

-- 3) 계약 칸이 바뀌면 照合 표시 자동 해제
create or replace function reset_creator_contract_verify() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.contract_signed_on, new.contract_date, new.contract_end, new.monthly_quota, new.pr_cap,
      new.shift_per_week, new.shift_remote, new.fixed_cost, new.fixed_cost_tax, new.pay_cycle, new.contract_doc_url)
     is distinct from
     (old.contract_signed_on, old.contract_date, old.contract_end, old.monthly_quota, old.pr_cap,
      old.shift_per_week, old.shift_remote, old.fixed_cost, old.fixed_cost_tax, old.pay_cycle, old.contract_doc_url) then
    new.contract_verified_at := null;
    new.contract_verified_by := null;
  end if;
  return new;
end $$;
create or replace trigger trg_creator_contract_verify before update on public.creators
  for each row execute function reset_creator_contract_verify();

create or replace function reset_brand_contract_verify() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.brand_type, new.contract_start, new.contract_end, new.monthly_quota, new.monthly_amount, new.billing_party, new.contract_doc_url)
     is distinct from
     (old.brand_type, old.contract_start, old.contract_end, old.monthly_quota, old.monthly_amount, old.billing_party, old.contract_doc_url) then
    new.contract_verified_at := null;
    new.contract_verified_by := null;
  end if;
  return new;
end $$;
create or replace trigger trg_brand_contract_verify before update on public.brands
  for each row execute function reset_brand_contract_verify();

-- 4) 크리에이터 계약 조건 변경 이력
create table if not exists public.creator_contract_changes (
  id          uuid primary key default gen_random_uuid(),
  creator_id  uuid not null references creators on delete cascade,
  from_month  text not null check (from_month ~ '^\d{4}-\d{2}$'),   -- 적용 시작 월
  changes     jsonb not null default '{}'::jsonb,                     -- {칸: {before, after}}
  reason      text not null check (length(trim(reason)) > 0),        -- 변경 사유 (필수)
  changed_by  text,                                                   -- 변경한 운영진 이메일
  changed_at  timestamptz not null default now()
);
create index if not exists creator_contract_changes_creator on public.creator_contract_changes(creator_id, changed_at desc);
alter table public.creator_contract_changes enable row level security;
revoke all on public.creator_contract_changes from anon;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'creator_contract_changes' and policyname = 'ccc_admin') then
    create policy ccc_admin on public.creator_contract_changes for all to authenticated using (is_admin()) with check (is_admin());
  end if;
end $$;

notify pgrst, 'reload schema';

-- ─ 확인용 (결과만 보는 쿼리 · 데이터 변경 없음) ─
-- select code, name, contract_doc_url, contract_verified_at from creators order by code;
-- select name, contract_doc_url, contract_verified_at from brands order by code;
