-- 계약 관리 마무리: creators 에 남아 있는 금액·계약서 칸 삭제 — ⚠️ 이번 PR에서는 실행하지 않습니다
-- 실행 시점: contract_registry.sql 실행 + 배포 후, 계약 관리 화면에서 금액이 정상으로 보이는 것을 확인한 다음.
-- 순서: ① 백업 (이 파일 1번) → ② 백업 행 수 확인 → ③ 나머지 실행.  ※ 이 파일은 데이터를 지웁니다.
--
-- 하는 일
--   1) 백업: private 스키마(화면·API로 접근 불가)에 creators 금액 칸과 기존 변경 이력(creator_contract_changes)을 복사
--   2) creator_contract_changes 의 이력에서 금액·계약서 항목 지우기 (admin 전원이 읽을 수 있는 표라서)
--   3) 照合 자동 해제 트리거 정리 (삭제할 칸을 쓰고 있으므로 먼저 정리해야 creators 저장이 고장 나지 않음)
--   4) creators 에서 칸 삭제: fixed_cost, base_fee, fixed_cost_tax, pay_cycle, contract_signed_on,
--                             contract_doc_url, contract_verified_at, contract_verified_by

-- 1) 백업
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.creators_money_backup_20261220 as
  select id, code, name, fixed_cost, base_fee, fixed_cost_tax, pay_cycle, contract_signed_on,
         contract_doc_url, contract_verified_at, contract_verified_by, now() as backed_up_at
  from public.creators;
create table if not exists private.creator_contract_changes_backup_20261220 as
  select *, now() as backed_up_at from public.creator_contract_changes;
-- 확인: 두 표의 행 수가 원본과 같아야 함
-- select (select count(*) from public.creators) src, (select count(*) from private.creators_money_backup_20261220) bak;
-- select (select count(*) from public.creator_contract_changes) src, (select count(*) from private.creator_contract_changes_backup_20261220) bak;

-- 2) 기존 변경 이력에서 금액·계약서 항목 제거 (항목이 하나도 안 남는 이력은 내용만 비고 줄은 남음)
update public.creator_contract_changes
   set changes = changes - array['fixed_cost','base_fee','fixed_cost_tax','pay_cycle','contract_doc_url','contract_signed_on']
 where changes ?| array['fixed_cost','base_fee','fixed_cost_tax','pay_cycle','contract_doc_url','contract_signed_on'];

-- 3) 照合 자동 해제 트리거 (照合 표시는 계약 관리로 옮겨 감)
drop trigger if exists trg_creator_contract_verify on public.creators;
drop function if exists public.reset_creator_contract_verify();

-- 4) 칸 삭제
alter table public.creators drop column if exists fixed_cost;
alter table public.creators drop column if exists base_fee;
alter table public.creators drop column if exists fixed_cost_tax;
alter table public.creators drop column if exists pay_cycle;
alter table public.creators drop column if exists contract_signed_on;
alter table public.creators drop column if exists contract_doc_url;
alter table public.creators drop column if exists contract_verified_at;
alter table public.creators drop column if exists contract_verified_by;

notify pgrst, 'reload schema';

-- 확인: 0줄이어야 함
-- select column_name from information_schema.columns where table_schema = 'public' and table_name = 'creators'
--   and column_name in ('fixed_cost','base_fee','fixed_cost_tax','pay_cycle','contract_signed_on','contract_doc_url','contract_verified_at','contract_verified_by');
