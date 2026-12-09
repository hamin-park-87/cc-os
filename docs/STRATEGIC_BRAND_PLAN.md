# 전략브랜드 cc-os 개편 계획 (2026-12-09)

YUTA 확인 답변을 반영한 설계안입니다. 반영은 단계마다 YUTA 확인 후 진행합니다.

## 0. 이미 처리한 것 (보안, 이번 PR)

| 내용 | 방식 |
|---|---|
| 로그인 없이 계좌·주소·전화·인스타 토큰을 읽을 수 있던 테스트용 권한(demo_anon_*) 제거 | `supabase/security_fix_1_20261209.sql` |
| 오리엔시트를 관리자·해당 브랜드·배정 크리에이터만 보게 제한 | 같은 파일 |
| 브랜드 계정은 공개 칸만 담은 `creators_directory`로 크리에이터 목록을 읽음 | 같은 파일 + `src/lib/data/supabase.ts` |
| 브라우저로 인스타 접속 토큰을 가져오지 않음 | `src/lib/data/supabase.ts` |
| 기본 언어 일본어 | `src/components/AppShell.tsx` |
| 브랜드가 크리에이터 표 전체를 읽던 권한 제거 | `supabase/security_fix_2_after_deploy.sql` (배포 후 실행) |

## 1. 확정된 업무 규칙

### 브랜드 유형 (`brands.brand_type`)

| 유형 | 브랜드 | 청구 |
|---|---|---|
| paid (유상) | whipped, vidivici, Ameli, amuse, abib, naming, 23yearsold(11월 종료) | 브랜드에 월 정액 + 2차 이용 |
| kogs (KOGS 무상 제작) | romand, JUNGSAEMMOOL, YAO, Foodology, wholeberry, THOME | 브랜드에는 청구 없음. KOGS 월 수수료로 처리 |
| spot (이벤트 단건) | Optima(オプティマ薬局) | 회차마다 참가자별 보수 (매월 있지 않음) |

### 진행 방식 (`brands.workflow`)

- normal: 일반 전략브랜드
- strict (romand 정예부대): 소속 CC 전원(현재 11명) 참여. 구성안 → 初稿 → 피드백 → 투고 단계를 모두 거쳐야 함. 단계 하나라도 승인되지 않으면 다음 단계로 못 넘어감.

### 이월 (carryover)

- 전월에 못 올린 건을 다음 달에 올리는 경우는 **원래 계약월 건**으로 세고, 업로드 예정월만 다음 달로 둡니다.
- 12월 사례: vidivici 6건 중 1건, Ameli 11건 중 1건, 23yearsold 2건 = 모두 11월분 이월.
- 계약 대비 경고는 "이번 달 계약분"과 "이월분"을 나눠서 셉니다. (지금 경고 3건의 원인)

### KOGS 월 수수료

- 매월 청구합니다. 번호 No.YYYYMMDD-001, GMO 계좌, 지급기한 익월 10일.
- 인원별 수수료는 "KOGS 파견 인원" 표(이름, 월 수수료, 시작일, 종료일)로 관리하고, 청구 줄은 이 표에서 일할 계산해 만듭니다.
- 청구 내용 (11월분 예): 기본 업무위탁수수료 5,000,000 + 인원별 수수료(イ・サンス 700,000, イ・スンファン 500,000). 시작·종료 월은 일할 계산.
- cc-os에는 "줄(항목)" 단위로 기록합니다. 청구서 발행은 청구서 세션 담당.

### Optima (spot)

- 한국·신오쿠보 약국 소개 영상 촬영. 인당 10만엔 지원, 매달 있지 않음.
- **청구처는 팀크리투스(Team Creatus)** — 23yearsold 청구서와 함께 발행합니다(23yearsold와 엮여 있음). `brands.billing_party`에 기록.
- 12월(12/11 신오쿠보점): 청구 40만엔 = ah!channel(미디어팀) 20만엔 + MERUMI 10만엔 + MOMO 10만엔.
  CC 몫은 50% 배분 → MERUMI·MOMO 각 5만엔 지급. ah!channel 20만엔은 미디어 사업 매출.
- "이벤트 회차" 단위로 참가자·청구액·배분액(50%)·청구·입금을 기록합니다.

### 입금 확인

- YUTA가 매월 급여일(10일) 3일 전쯤 은행 입금내역 CSV(GMO·SBJ)를 전달 (매월 7일 리마인드 예약됨) → Claude가 송금처 이름·입금액을 cc-os 청구 기록과 대조해 입금 처리.
- 자동화 규칙에 따라 `ccos_sync_*` 함수(예: `ccos_sync_billing_mark_paid`)로만 기록합니다. 대조가 애매한 건은 목록으로 YUTA에게 확인받습니다.
- 청구 기록마다 "입금자 이름(카나)" 칸을 두어 대조 정확도를 높입니다 (예: 송금대행, 영문 회사명).

### 2차 활용

- 브랜드가 cc-os에서 직접 신청하는 기능은 실제로 쓰인 적이 없습니다.
- 81degree 관리자가 요청을 기록하는 방식으로 바꾸고, 브랜드 화면은 "진행 상황 보기"만 남깁니다.
- 배분 규칙(정산 회차 기준): 第1回(2026-12-10 지급) = 청구액(세전)×50% + 소비세, 第2回부터 = 입금액(세금 포함)×50%를 세전·소비세로 분할. 입금 확인 전에는 배분 대상 아님(관리자 선지급 예외만 허용, 사유 필수).
- 第1回 선지급 예외: WHIPPED INV-20261130-004 6행(SEC-001·002·004·008·009·010), abib INV-20261127-001 2행(SEC-006·007). VIDIVICI(SEC-005)는 12/3 SBJ 입금 확인 후 정상 지급.

## 2. 단계별 구현 계획

| 단계 | 내용 | 구분 | 데이터 변경 |
|---|---|---|---|
| 0 | 보안 (위 0절) — **완료 (12/9)** | B | security_fix_1 → 배포 → security_fix_2 |
| 1 | 12월 월별 계약 입력 — **완료 (12/9)** | 데이터 | `supabase/data_202612_contracts.sql` |
| 2 | 브랜드 유형·진행 방식·청구처, 월별 계약 변경 이력(사유 필수), 0건 저장 버그·계약 리스크 수정 — **코드 작성 완료(12/9)** | B | `supabase/brand_type_step2.sql` (brands에 brand_type·workflow·billing_party, contracts에 note, 새 표 contract_changes, Optima 등록, romand 12월 11건) |
| 3 | 브랜드 청구 현황 탭(KOGS 파견 인원 표 포함) + 배분 대상 + 입금 CSV 대조 함수, 크리에이터 정산 화면 50% 수정 — **코드 작성 완료(12/9)** | B | `supabase/brand_billing_step3.sql` (새 표 brand_billings·billing_payments·kogs_staff·creator_allocations·billing_events, 함수 ccos_sync_billing_mark_paid·_undo_payment·_match·_open) → `supabase/brand_billing_step3_data.sql` (台帳 SEC-001~013 이관, KOGS 인원) |
| 4 | 배정 확정·이력, 배정 공지 화면 | B | 새 표 assignment_months, assignment_changes |
| 5 | 주소리스트 다운로드(서버, 기록 남김) + 발송 기록 | B | 새 표 shipments |
| 6 | 8단계 제작 일정 + 브랜드 일정 템플릿·변경 승인 + strict 진행 방식 | B | contents.sched 확장, 새 표 schedule_templates, schedule_change_requests |
| 7 | 필수 항목 체크리스트, 캡션 자동 검사, 피드백·FIX 캡션 | B | 새 표 brand_checklists, content_reviews |
| 8 | 크리에이터 직접 제출(Google Drive 연동), 미제출 목록 | B | content_submissions |
| 9 | Optima 등 spot 이벤트 회차 관리 | B | 새 표 spot_events, spot_participants |

## 3. 지금 화면에서 알게 된 버그 (2단계에서 같이 수정)

- 브랜드 관리 "월별" 화면에서 0건·0엔을 넣으면 기록이 지워지고 기본값(예: amuse 5건)으로 되돌아감 → 0건을 저장할 수 없음.
- 계약 리스크의 "배정 미달" 경고가 월별 계약이 아니라 브랜드 기본값만 봄.
- 크리에이터 정산 화면이 2차 활용비를 100% 본인 몫으로 표시하고 입금 여부를 보지 않음.
- "인보이스" 버튼은 실제 운영(번호 체계·은행)과 맞지 않음 → 3단계에서 숨김.

### 3단계 운영 메모

- 입금 처리는 `ccos_sync_billing_mark_paid` 한 곳에서만 합니다(관리자 화면 버튼도 같은 함수). 표를 직접 고쳐 입금 처리하면 DB가 막습니다.
- 은행 CSV 대조 순서(Claude): `ccos_sync_billing_match([{date,name,amount,bank}, …])`로 후보 확인(읽기만) → `autoOk=true`(exact/combined)만 `ccos_sync_billing_mark_paid`로 기록 → 나머지(amount_diff·amount_only·none)는 목록으로 YUTA 확인.
- 입금액이 청구 합계와 다르면 「확인 필요」로 남고, 화면의 「차이 확정」(사유 필수) 또는 「대조 취소」로 마무리합니다.
- 배분 규칙은 정산 회차 기준: 第1回 = 청구액(세전)×50%+소비세(rule=claim, 이관 데이터), 第2回~ = 입금액(세금 포함)×50%를 세전(반올림 ×10/11)·소비세로 분할(rule=paid). 해외(SBJ) 입금도 같은 방식, 브랜드 청구서는 해외면 소비세 없음(`tax_applicable=false`).
- 청구 줄마다 「배분 대상」 여부. 예: Optima ah!channel 줄은 배분 아님(미디어 매출).
- 23yearsold 11월분(SEC-011~013)을 청구할 때는 줄마다 「台帳 연결」로 같은 SEC 번호를 골라야 중복 행이 생기지 않습니다.
- 台帳(경리 관할)은 cc-os에서 고치지 않고, 「台帳 형식 CSV」로 내보내 전달합니다.
- 청구서 발행 세션(자동화)은 `ccos_sync_billing_create(p jsonb)`로 청구 기록을 만듭니다. 같은 청구번호면 기존 기록을 돌려주고(`deduped`, 내용이 다르면 `differs`), 입금 관련 칸은 받지 않습니다. (`supabase/brand_billing_defaults.sql`)
- 브랜드별 청구 기본값(`brands.bill_bank`·`bill_tax_applicable`·`bill_doc_lang`·`bill_payer_kana`)으로 「+ 청구」와 자동화가 시작합니다. 해외(SBJ·소비세 없음·영문): vidivici, whipped, Ameli, amuse, abib, naming, 23yearsold, Optima / KOGS는 국내(GMO·소비세 10%·일문).
- 입금 명의는 여러 개 가능(배열). 23yearsold는 VIRAL X CO., LTD(8·9월)만 확인, Team Creatus 경유 입금 명의는 확인되면 브랜드 관리에서 한 줄 추가합니다. CSV 대조는 청구 기록의 이름(; 구분)과 브랜드 명의 중 하나라도 맞으면 후보로 잡습니다.

## 4. 확인 완료 (12/9)

- Optima: 팀크리투스에 23yearsold와 함께 청구. 12월 청구 40만엔(ah!channel 20만엔, MERUMI·MOMO 각 10만엔 → CC 지급 각 5만엔).
- romand 정예부대: 소속 CC 전원 11명.
- KOGS 인원별 수수료: "파견 인원"으로 관리.
- 은행 CSV: 매월 급여일 3일 전쯤 전달.

## 5. 이월 처리 메모

- 이월분은 원래 계약월로 기록합니다(콘텐츠의 귀속 월 = 11월, 업로드 예정일만 12월). 별도 칸 없이 기존 `contents.year_month`로 표현되며, 제작 일정 화면에서 "이월" 표시는 6단계에서 추가합니다.
