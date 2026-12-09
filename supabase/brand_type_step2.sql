-- 2단계: 브랜드 유형·진행 방식·청구처 + 월별 계약 변경 이력 (2026-12-09)
-- 추가형이라 기존 화면을 깨지 않음. 다시 실행해도 안전. 코드 반영 전/후 언제 실행해도 됨(먼저 실행 권장).

-- 1) 브랜드: 유형(paid 유상 / kogs KOGS 무상 / spot 이벤트 단건), 진행 방식(normal / strict 정예부대), 청구처
alter table brands
  add column if not exists brand_type   text not null default 'paid',
  add column if not exists workflow     text not null default 'normal',
  add column if not exists billing_party text;   -- 실제 청구처(브랜드와 다를 때). 예: 팀크리투스
do $$ begin
  alter table brands add constraint brands_type_chk check (brand_type in ('paid','kogs','spot'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table brands add constraint brands_workflow_chk check (workflow in ('normal','strict'));
exception when duplicate_object then null; end $$;

update brands set brand_type = 'kogs'
 where name in ('romand','JUNGSAEMMOOL','YAO','Foodology','wholeberry','THOME');
update brands set workflow = 'strict' where name = 'romand';                 -- 정예부대: 소속 CC 전원, 구성안→初稿→피드백→투고
update brands set billing_party = '팀크리투스 (Team Creatus)' where name = '23yearsold';

-- Optima(オプティマ薬局): 이벤트 단건. 23yearsold와 같이 팀크리투스에 청구
insert into brands (code, name, aliases, brand_type, billing_party, contract_start)
select 'BR014', 'Optima', array['オプティマ薬局','オプティマ','옵티마'], 'spot', '팀크리투스 (Team Creatus)', '2026-10'
where not exists (select 1 from brands where name = 'Optima');

-- 2) 월별 계약: 메모(변경 사유) + 변경 이력 자동 기록
alter table contracts add column if not exists note text;

create table if not exists contract_changes (
  id          uuid primary key default gen_random_uuid(),
  brand_id    uuid not null references brands on delete cascade,
  year_month  text not null,
  quota_before  integer, quota_after  integer,
  amount_before numeric, amount_after numeric,
  note        text,                                  -- 변경 사유
  changed_by  uuid default auth.uid(),
  changed_at  timestamptz not null default now()
);
alter table contract_changes enable row level security;
drop policy if exists cc_admin on contract_changes;
create policy cc_admin on contract_changes for all using (is_admin()) with check (is_admin());

create or replace function log_contract_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    insert into contract_changes (brand_id, year_month, quota_before, amount_before, note)
    values (old.brand_id, old.year_month, old.quota, old.monthly_amount, '삭제(기본값으로 복귀)');
    return old;
  end if;
  if tg_op = 'INSERT' or new.quota is distinct from old.quota or new.monthly_amount is distinct from old.monthly_amount then
    insert into contract_changes (brand_id, year_month, quota_before, quota_after, amount_before, amount_after, note)
    values (new.brand_id, new.year_month,
            case when tg_op = 'UPDATE' then old.quota end, new.quota,
            case when tg_op = 'UPDATE' then old.monthly_amount end, new.monthly_amount, new.note);
  end if;
  return new;
end $$;
drop trigger if exists trg_contract_change on contracts;
create trigger trg_contract_change after insert or update or delete on contracts
  for each row execute function log_contract_change();

-- 3) 12월 romand 정예부대 = 소속 CC 전원 11명
update contracts set quota = 11, note = '정예부대: 소속 CC 전원(11명)'
 where year_month = '2026-12' and brand_id = (select id from brands where name = 'romand');

notify pgrst, 'reload schema';
