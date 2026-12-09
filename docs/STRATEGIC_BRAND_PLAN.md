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
- strict (romand 정예부대): 81 크리에이터 전원 참여. 구성안 → 初稿 → 피드백 → 투고 단계를 모두 거쳐야 함. 단계 하나라도 승인되지 않으면 다음 단계로 못 넘어감.

### 이월 (carryover)

- 전월에 못 올린 건을 다음 달에 올리는 경우는 **원래 계약월 건**으로 세고, 업로드 예정월만 다음 달로 둡니다.
- 12월 사례: vidivici 6건 중 1건, Ameli 11건 중 1건, 23yearsold 2건 = 모두 11월분 이월.
- 계약 대비 경고는 "이번 달 계약분"과 "이월분"을 나눠서 셉니다. (지금 경고 3건의 원인)

### KOGS 월 수수료

- 매월 청구합니다. 번호 No.YYYYMMDD-001, GMO 계좌, 지급기한 익월 10일.
- 청구 내용 (11월분 예): 기본 업무위탁수수료 5,000,000 + 인원별 수수료(イ・サンス 700,000, イ・スンファン 500,000). 시작·종료 월은 일할 계산.
- cc-os에는 "줄(항목)" 단위로 기록합니다. 청구서 발행은 청구서 세션 담당.

### Optima (spot)

- 한국·신오쿠보 약국 소개 영상 촬영. 인당 보수 지원(기본 10만엔/인), 매달 있지 않음.
- 12월: 12/11(금) 신오쿠보점, 미디어팀 + momo + merumi, 합계 40만엔.
- "이벤트 회차" 단위로 참가자·보수·청구·입금을 기록합니다.

### 입금 확인

- YUTA가 은행 입금내역 CSV(GMO·SBJ)를 정기적으로 전달 → Claude가 송금처 이름·입금액을 cc-os 청구 기록과 대조해 입금 처리.
- 자동화 규칙에 따라 `ccos_sync_*` 함수(예: `ccos_sync_billing_mark_paid`)로만 기록합니다. 대조가 애매한 건은 목록으로 YUTA에게 확인받습니다.
- 청구 기록마다 "입금자 이름(카나)" 칸을 두어 대조 정확도를 높입니다 (예: 송금대행, 영문 회사명).

### 2차 활용

- 브랜드가 cc-os에서 직접 신청하는 기능은 실제로 쓰인 적이 없습니다.
- 81degree 관리자가 요청을 기록하는 방식으로 바꾸고, 브랜드 화면은 "진행 상황 보기"만 남깁니다.
- 배분 규칙: 11월분 = 청구액(세전)×50% + 소비세, 12월분부터 = 입금액(세금 포함)×50%를 세전·소비세로 분할. 입금 확인 전에는 배분 대상 아님(관리자 선지급 예외만 허용, 사유 필수).

## 2. 단계별 구현 계획

| 단계 | 내용 | 구분 | 데이터 변경 |
|---|---|---|---|
| 0 | 보안 (위 0절) | B | security_fix_1 → 배포 → security_fix_2 |
| 1 | 12월 월별 계약 입력 | 데이터 | `supabase/data_202612_contracts.sql` |
| 2 | 브랜드 유형·진행 방식, 월별 계약 변경 이력, 이월 표시, 계약 리스크가 월별 계약을 보도록 수정 | B | brands에 brand_type·workflow, contracts에 status·note, contents에 carryover_from, 새 표 contract_changes |
| 3 | 브랜드 청구 현황 탭 + 배분 대상 + 입금 CSV 대조 함수, 크리에이터 정산 화면 50% 수정 | B | 새 표 brand_billings(줄 항목 lines 포함), creator_allocations, 함수 ccos_sync_billing_mark_paid |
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

## 4. 남은 확인 질문

1. Optima 보수는 누가 지급하나요? (Optima 직접 / KOGS 경유) 청구서는 어디로 보내나요?
2. Optima 12월 40만엔의 인원별 내역(미디어팀 2명 각 10만엔 + momo·merumi 각 10만엔인지). Slack 기록상 RURU 20만엔(税込)·merumi 5만엔·momo 5만엔으로 안내돼 있어 크리에이터 지급액과 지원액이 다름 → 둘 다 기록할까요?
3. romand 정예부대 12월은 몇 명·몇 건 기준인가요? (배정 11건)
4. KOGS 수수료의 인원별 항목(イ・サンス, イ・スンファン)은 cc-os에 "KOGS 파견 인원"으로 따로 관리할까요, 청구 줄 항목으로만 둘까요?
5. 입금 CSV는 GMO·SBJ 각각 어떤 주기로 주실 예정인가요? (예: 매주 / 정산 전)
