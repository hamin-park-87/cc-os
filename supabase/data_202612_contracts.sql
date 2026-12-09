-- 12월 월별 계약 입력 (2026-12-09 YUTA 확인 내용 반영). 다시 실행해도 안전(같은 브랜드·월은 덮어씀).
-- Supabase → SQL Editor에 붙여넣고 Run. 화면의 "브랜드 관리 → 월별"에 들어가는 값과 같습니다.
-- ※ 이월분(11월에 못 올린 건을 12월에 올리는 것)은 계약 수량에 넣지 않습니다.
--    vidivici 6건 중 1건, Ameli 11건 중 1건, 23yearsold 2건 = 11월 계약분 이월.

insert into contracts (brand_id, year_month, quota, monthly_amount, unit_price, status)
select b.id, '2026-12', v.quota, v.amount, case when v.quota > 0 then round(v.amount / v.quota) else 0 end, 'active'
from (values
  ('amuse',         0,       0),   -- 12월 없음
  ('whipped',      10,  500000),   -- 20 → 10건 (12/7 변경)
  ('vidivici',      5,  250000),   -- 청구는 5건분. 6건째는 11월 이월
  ('Ameli',        10,  550000),   -- 11건째는 11월 부족분 이월
  ('romand',       10,       0),   -- KOGS 정예부대 (무상)
  ('JUNGSAEMMOOL', 10,       0),   -- KOGS
  ('YAO',          10,       0)    -- KOGS
) as v(name, quota, amount)
join brands b on b.name = v.name
on conflict (brand_id, year_month) do update
  set quota = excluded.quota, monthly_amount = excluded.monthly_amount, unit_price = excluded.unit_price;

-- 23yearsold: 11월 말 계약 종료 (12월 2건은 11월분 이월이라 12월 계약 없음)
update brands set contract_end = '2026-11' where name = '23yearsold';

notify pgrst, 'reload schema';
