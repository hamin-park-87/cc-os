-- 3단계 데이터: 二次利用料_配分台帳 이관 + KOGS 파견 인원 기준값 (2026-12-09)
-- 먼저 brand_billing_step3.sql 을 실행한 뒤 실행하세요. 다시 실행해도 안전합니다(이미 있는 행은 건너뜀).
-- 원본: 드라이브 _精算台帳/二次利用料_配分台帳.xlsx (台帳은 경리 이이지마님 관할 — 여기서는 읽어서 옮기기만 함)
--
--  * SEC-001~010 (第1回, 2026-12-10 지급 완료, 配分額(税込) 합계 332,028)
--      규칙: 청구액(세전)×50% + 소비세 (rule='claim'). SEC-003 콜라보 판매 수익만 입금액(세금 포함)×50% (台帳 그대로)
--      선지급 예외 = WHIPPED INV-20261130-004 6행(SEC-001·002·004·008·009·010) + abib INV-20261127-001(합산분) 2행(SEC-006·007)
--      VIDIVICI(SEC-005)는 2026-12-03 SBJ 입금 확인(SHINSEGAE INTERNATIONAL 560,000) → 정상 지급
--  * SEC-011~013 (23yearsold 11월분, 미청구, 청구액 합계 70,000) = 청구 전
--    → 나중에 23yearsold 청구 기록을 만들 때 줄마다 「台帳 연결」로 SEC-011~013을 고르면 같은 행에 이어집니다.

insert into public.creator_allocations
  (ledger_no, billing_no, brand_id, brand_label, kind, target, creator_id, year_month, ratio, rule,
   claim_ex_tax, base_paid, alloc_ex_tax, tax, alloc_total, status, settlement_round, payout_invoice_no,
   paid_out_on, brand_paid_on, advance, advance_reason, note)
select v.ledger_no, v.billing_no, br.id, v.brand_label, v.kind, v.target, c.id, v.year_month, 50, v.rule,
       v.claim, v.base_paid, v.ex, v.tax, v.total, v.status, v.round, v.payout_no,
       v.paid_out_on::date, v.brand_paid_on::date, v.advance, v.advance_reason, v.note
from (values
  ('SEC-001','INV-20261130-004','whipped','WHIPPED（Semo Company）','secondary','【二次利用】9月リール（PA広告1ヶ月）','CC001','2026-11','claim',17500,null::numeric,8750,875,9625,'paid_out',1,'INV-2026-11-CC001','2026-12-10',null,true,'12/10 미입금 상태로 선지급','ブランド回答「記載の方は全員2週間PA広告を実施」（カカオ）'),
  ('SEC-002','INV-20261130-004','whipped','WHIPPED（Semo Company）','secondary','【二次利用】9月リール（PA広告1ヶ月）','CC002','2026-11','claim',30000,null,15000,1500,16500,'paid_out',1,'INV-2026-11-CC002','2026-12-10',null,true,'12/10 미입금 상태로 선지급','ブランド回答「記載の方は全員2週間PA広告を実施」（カカオ）'),
  ('SEC-003','INV-20261009-001','whipped','WHIPPED（Semo Company）','collab','【コラボ販売収益】HINA コラボセット Qoo10メガ割第1弾 販売収益（2026/8/28〜9/1）','CC002','2026-10','paid',336806,336806,153094,15309,168403,'paid_out',1,'INV-2026-11-CC002','2026-12-10','2026-10-14',false,null,'入金額（税込）×50%を税抜＋消費税に分けて計上（国内販売のため課税：12/8 飯島様確認）。外部PRではなく戦略ブランド扱い'),
  ('SEC-004','INV-20261130-004','whipped','WHIPPED（Semo Company）','secondary','【二次利用】8月・9月リール（PA広告1ヶ月×2）','CC006','2026-11','claim',60000,null,30000,3000,33000,'paid_out',1,'INV-2026-11-CC006','2026-12-10',null,true,'12/10 미입금 상태로 선지급','ブランド回答「記載の方は全員2週間PA広告を実施」（カカオ）'),
  ('SEC-005','INV-20261126-002','vidivici','VIDIVICI（Shinsegae International）','secondary','【二次利用】クリーン版・6ヶ月（2026年11月キャンペーン）','CC006','2026-11','claim',60000,null,30000,3000,33000,'paid_out',1,'INV-2026-11-CC006','2026-12-10','2026-12-03',false,null,'ブランド依頼「クリーン版込みで進行希望」・11/11 対象者確定（カカオ）'),
  ('SEC-006','INV-20261127-001','abib','abib（FOURCOMPANY）','secondary','【二次利用】8月オーガニックリール 二次利用（META広告・6ヶ月 2026/8/28〜2027/2/28）','CC006','2026-11','claim',60000,null,30000,3000,33000,'paid_out',1,'INV-2026-11-CC006','2026-12-10',null,true,'12/10 미입금 상태로 선지급','映像＋広告コード送付・使用期間 2027/2/28 まで確認（カカオ）。ブランド請求は ¥2,000,000 一括精算（INV-20261127-001）に含む'),
  ('SEC-007','INV-20261127-001','abib','abib（FOURCOMPANY）','secondary','【二次利用】8月リール 二次利用（META広告・6ヶ月 2026/8/28〜2027/2/28）','CC007','2026-11','claim',35000,null,17500,1750,19250,'paid_out',1,'INV-2026-11-CC007','2026-12-10',null,true,'12/10 미입금 상태로 선지급','映像＋広告コード送付・使用期間 2027/2/28 まで確認（カカオ）。ブランド請求は ¥2,000,000 一括精算（INV-20261127-001）に含む'),
  ('SEC-008','INV-20261130-004','whipped','WHIPPED（Semo Company）','secondary','【二次利用】8月リール（PA広告1ヶ月）','CC010','2026-11','claim',5000,null,2500,250,2750,'paid_out',1,'INV-2026-11-CC010','2026-12-10',null,true,'12/10 미입금 상태로 선지급','ブランド回答「記載の方は全員2週間PA広告を実施」（カカオ）'),
  ('SEC-009','INV-20261130-004','whipped','WHIPPED（Semo Company）','secondary','【二次利用】10月リール×2（PA広告1ヶ月）','CC011','2026-11','claim',20000,null,10000,1000,11000,'paid_out',1,'INV-2026-11-CC011','2026-12-10',null,true,'12/10 미입금 상태로 선지급','ブランド回答「記載の方は全員2週間PA広告を実施」（カカオ）'),
  ('SEC-010','INV-20261130-004','whipped','WHIPPED（Semo Company）','secondary','【二次利用】10月リール（PA広告1ヶ月）','CC013','2026-11','claim',10000,null,5000,500,5500,'paid_out',1,'INV-2026-11-CC013','2026-12-10',null,true,'12/10 미입금 상태로 선지급','ブランド回答「記載の方は全員2週間PA広告を実施」（カカオ）'),
  ('SEC-011',null,'23yearsold','23yearsold','secondary','11月リール 広告利用（Instagram）','CC012','2026-11','paid',25000,null,12500,1250,13750,'not_billed',null,null,null,null,false,null,'cc-os 二次利用申請（requested/reviewing）。ブランド請求・入金後に精算。配分額は50%の見込み'),
  ('SEC-012',null,'23yearsold','23yearsold','secondary','11月リール 広告利用（Instagram）','CC013','2026-11','paid',20000,null,10000,1000,11000,'not_billed',null,null,null,null,false,null,'cc-os 二次利用申請（requested/reviewing）。ブランド請求・入金後に精算。配分額は50%の見込み'),
  ('SEC-013',null,'23yearsold','23yearsold','secondary','11月リール 広告利用（Instagram）','CC007','2026-11','paid',25000,null,12500,1250,13750,'not_billed',null,null,null,null,false,null,'cc-os 二次利用申請（requested/reviewing）。ブランド請求・入金後に精算。配分額は50%の見込み')
) as v(ledger_no, billing_no, brand_key, brand_label, kind, target, creator_code, year_month, rule,
       claim, base_paid, ex, tax, total, status, round, payout_no, paid_out_on, brand_paid_on, advance, advance_reason, note)
join public.creators c on upper(c.code) = v.creator_code
left join public.brands br on lower(br.name) = v.brand_key
on conflict (ledger_no) do nothing;

-- KOGS 파견 인원 기준값 (11월분 기준)
insert into public.kogs_staff (kind, name, monthly_fee, start_date, sort, note)
select v.kind, v.name, v.fee, v.start_date::date, v.sort, v.note
from (values
  ('base',  '基本業務委託手数料', 5000000, null,         0, null),
  ('staff', 'イ・サンス',         700000,  null,         1, null),
  ('staff', 'イ・スンファン',     500000,  '2026-10-26', 2, '2026-10-26 開始（10月分は日割）')
) as v(kind, name, fee, start_date, sort, note)
where not exists (select 1 from public.kogs_staff k where k.name = v.name);

-- 확인: 아래 결과가 「第1回 10건 / 332,028」「청구 전 3건 / 청구액 70,000」이면 정상입니다.
-- 건수가 모자라면 크리에이터 번호(CC001 등)가 cc-os에 없는 것입니다.
select case when settlement_round = 1 then '第1回 지급 완료' else '청구 전' end as 구분,
       count(*) as 건수, sum(claim_ex_tax) as 청구액_세전, sum(alloc_total) as 배분액_세금포함,
       count(*) filter (where advance) as 선지급_예외
from public.creator_allocations
where ledger_no between 'SEC-001' and 'SEC-013'
group by 1 order by 1;
