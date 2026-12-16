// 81'DEGREE creator-os · 도메인 타입 (DB 스키마와 1:1)

export type Role = "admin" | "brand" | "creator" | "ahchannel";
export type AccountStatus = "pending" | "active" | "disabled";
export type CreatorStatus = "active" | "preparing" | "on_hold"; // 활동중/계약준비/보류
export type ContentStatus = "planned" | "uploaded" | "canceled";
export type ContentKind = "pr" | "own" | "deal";
export type VideoStatus = "none" | "pending" | "downloading" | "ready" | "failed";
export type IgStatus = "active" | "expiring" | "error" | "disconnected" | "expired" | "revoked";
export type SecondaryScope = "ad_creative" | "sns_regram" | "offline" | "web" | "other";
export type SecondaryStatus =
  | "requested" | "reviewing" | "creator_confirming" | "approved" | "rejected" | "expired";
export type DealType = "ahchannel" | "creator";
export type DealSource = "creator_email" | "creator_dm" | "company_email";

// deal.step 0~5: intake, review, negotiating, client, contracted, producing
export const DEAL_STEP_KEYS = [
  "intake", "review", "negotiating", "client", "contracted", "producing",
] as const;

export interface Brand {
  id: string;
  code?: string | null;            // 고유번호 (BR001…)
  name: string;
  aliases: string[];
  color?: string;
  logoUrl?: string | null;         // 브랜드 로고 이미지 URL
  domainAllowlist: string[];
  // 계약
  contractStart?: string | null;   // 계약 시작월 (YYYY-MM)
  contractEnd?: string | null;     // 계약 종료월 (YYYY-MM)
  monthlyQuota?: number | null;    // 월 콘텐츠 계약 수량
  monthlyAmount?: number | null;   // 월간 계약 금액 (¥)
  // 인보이스 BILL TO 정보
  billCompany?: string | null;     // 청구 회사명 (예: Four Company Inc.)
  billAddress?: string | null;     // 주소
  billTel?: string | null;         // 전화
  billRep?: string | null;         // 대표자/담당자
  billRegNo?: string | null;       // 사업자 등록번호
  // 유형·진행 방식 (2단계)
  brandType?: BrandType;           // paid 유상 / kogs KOGS 무상 / spot 이벤트 단건
  workflow?: BrandWorkflow;        // normal / strict(정예부대: 전원·단계 필수)
  billingParty?: string | null;    // 실제 청구처 (브랜드와 다를 때, 예: 팀크리투스)
  // 청구 기본값 (「+ 청구」 폼·청구서 발행 자동화가 이 값으로 시작). undefined = DB 칸 없음(SQL 실행 전)
  billBank?: "GMO" | "SBJ" | null;      // 받을 계좌
  billTaxApplicable?: boolean | null;  // 소비세 대상 (해외 = false)
  billDocLang?: "ja" | "en" | null;    // 청구서 언어
  billPayerKana?: string[];            // 은행 입금 명의 (여러 개)
  // 계약 카드 (contract_cards.sql). undefined = DB 칸 없음(SQL 실행 전)
  contractDocUrl?: string | null;      // 계약서 드라이브 링크
  contractVerifiedAt?: string | null;  // 「契約書と照合済み」 시각
  contractVerifiedBy?: string | null;  // 확인자(운영진 이메일)
}
export type BrandType = "paid" | "kogs" | "spot";
export type BrandWorkflow = "normal" | "strict";

// 월별 브랜드 PR 상품
export interface BrandProduct {
  id: string;
  brandId: string;                 // 표시용 브랜드명
  yearMonth: string;               // YYYY-MM
  name: string;
  url?: string | null;
}

export interface CreatorSns { youtube?: string; tiktok?: string; x?: string; line?: string }
export interface BestWork { url?: string; views?: string; likes?: string; memo?: string } // 대표 콘텐츠(릴스 URL·재생수·좋아요·메모, 표기는 텍스트 원문)
export interface CreatorRates { reels: number; secondary: number; offline: number; etc: number }
export type EntityType = "individual" | "corporation"; // 개인/법인

export interface Creator {
  id: string;
  code?: string | null;           // 고유번호 (CC001…)
  pic?: number;
  name: string;
  nameKanji?: string | null;      // 한자(일본어) 이름
  nameEn?: string | null;         // 영문 이름
  addressEn?: string | null;      // 영문 주소
  aliases: string[];
  handle?: string;
  photoUrl?: string | null;
  followers: number;
  status: CreatorStatus;
  dormant?: boolean;              // 휴면(계약 종료 보관) — 활성 목록/신규선택에서 제외, 이력은 보존
  dormantAt?: string | null;     // 휴면 처리일
  category?: string;
  tone?: string;
  intro?: string;
  aboutMe?: string | null;        // About Me(나의 소개/세계관) — 마크다운 원문 그대로
  myGoal?: string | null;         // My Goal(나의 목표) — 마크다운 원문 그대로
  bestWorks?: BestWork[];         // My Best Works(대표 콘텐츠, 여러 건)
  monthlyQuota?: number | null;
  fixedCost: number;
  contractDate?: string | null;   // 계약시작일
  startDate?: string | null;      // 활동시작일
  sns: CreatorSns;
  rates: CreatorRates;
  // 계약·정산 상세 (프리랜서 마스터, 민감정보 PII)
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  bankAccount?: string | null;    // 은행계좌
  invoiceRegNo?: string | null;   // 인보이스 등록번호 (T번호)
  entityType?: EntityType | null; // 개인/법인
  withholding?: boolean | null;   // 원천징수 대상
  contractEnd?: string | null;    // 계약종료일
  baseFee?: number | null;        // 기본보수 (세전/월)
  payCycle?: string | null;       // 지급사이클
  slackChannel?: string | null;   // CC 소통 슬랙 채널 ID(대시보드 알림 라우팅)
  // 계약 카드 (contract_cards.sql). undefined = DB 칸 없음(SQL 실행 전).
  // 계약 기간 = contractDate~contractEnd, 월 게시 건수 = monthlyQuota, 고정 보수 = fixedCost, 지급일 = payCycle (기존 칸 재사용)
  contractSignedOn?: string | null;   // 체결일
  prCap?: number | null;              // 월 게시 건수 중 81degree PR 상한
  shiftPerWeek?: number | null;       // 출근 週n回 (평가 C축 シフト履行率 기준값)
  shiftRemote?: boolean | null;       // 리모트 여부
  fixedCostTax?: "excl" | "incl" | null; // 고정 보수 税別/税込
  contractDocUrl?: string | null;     // 계약서 드라이브 링크
  contractVerifiedAt?: string | null; // 「契約書と照合済み」 시각
  contractVerifiedBy?: string | null; // 확인자(운영진 이메일)
  // 연동
  ig?: { status: IgStatus; linkedAt?: string | null; expiresAt?: string | null; lastSyncedAt?: string | null };
}

export interface Contract { id: string; brandId: string; yearMonth: string; quota: number; unitPrice: number; monthlyAmount?: number | null; note?: string | null }
export interface Assignment { id: string; brandId: string; creatorId: string; yearMonth: string; quota: number }

export interface ContentSched { plan?: string; shoot?: string; edit?: string; upload?: string }

export interface Content {
  id: string;
  brandId?: string | null;      // 브랜드 콘텐츠
  brandName?: string;           // 표시용 (브랜드명 또는 외부 client)
  creatorId: string;
  creatorName: string;          // 표시용
  dealId?: string | null;
  client?: string;              // 외부 PR 의뢰사
  igMediaId?: string;
  permalink?: string;
  thumbnailUrl?: string;
  caption?: string;
  product: string;
  kind: ContentKind;
  yearMonth?: string | null;    // 귀속 월 (YYYY-MM) — 계획 콘텐츠가 어느 달 물량인지
  sampleReceived?: boolean;     // 샘플(제품) 수령 여부(호환용)
  sampleStatus?: "received" | "waiting" | null; // 관리자 지정: 수령 완료 / 미수령(대기)
  sampleCourier?: string | null;   // 택배사
  sampleTracking?: string | null;  // 송장번호
  plannedDate?: string;         // M/D 또는 date
  publishedAt?: string | null;  // ISO date
  status: ContentStatus;
  matchSource?: "auto" | "manual";
  sched: ContentSched;
  videoStatus: VideoStatus;
  archivedVideoUrl?: string | null;
  // 최신 스냅샷 (편의)
  views: number; reach: number; likes: number; comments: number; saves: number; shares: number; watch?: number;
  manualMetrics?: boolean;        // 최신 지표가 스크린샷 보고 운영진이 직접 입력한 값
}

export interface Deal {
  id: string;
  code?: string;
  title: string;
  client: string;
  creatorName: string;
  manager?: string;
  source: DealSource;
  type: DealType;
  brief?: string;
  fee: number;
  tax?: number | null;          // 소비세(외부 PR 정산용)
  secondaryFee?: number | null; // 2차 활용 비용
  shareCompany: number;
  shareCreator: number;
  dueDate?: string | null;
  uploadDate?: string | null;
  step: number;                 // 0~7
  contentId?: string | null;
  // 외부 PR 정산
  prSeq?: number | null;        // 외부 PR 영구 구분번호(삭제해도 결번 유지, 재사용 없음)
  shareToken?: string | null;   // 의뢰사 공개 대시보드 토큰(/pr/<token>)
  registeredBy?: string | null; // 안건을 등록한 사람(관리자 이메일) 또는 "메일 자동등록"
  createdAt?: string | null;    // 레코드 생성 시각(등록 시각) — 인입일 없을 때 정렬 보조
  receivedDate?: string | null; // 수주(최초 메일 수신)일
  paymentDue?: string | null;   // 입금 예정일
  paidDate?: string | null;     // 입금일
  invoiceFile?: string | null;  // 청구서 첨부 URL
  sched?: ContentSched;         // 제작 일정 (기획/촬영/편집/업로드)
  droppedAt?: string | null;    // 見送り/드랍 시각 (비어 있으면 진행 중)
  droppedReason?: string | null; // 드랍 이유
  // 진행 관리 (외부PR 정기체크가 채움 · 관리자 화면 전용 — 크리에이터·브랜드 화면에는 표시하지 않음)
  nextAction?: string | null;       // 다음 할 일
  nextActionDue?: string | null;    // 다음 할 일 기한 (YYYY-MM-DD)
  ballHolder?: BallHolder | null;   // 누구 차례
  lastActivityAt?: string | null;   // 마지막 활동 시각 (안건이 바뀌면 DB가 자동 기록)
  gmailThreadUrl?: string | null;
  slackThreadUrl?: string | null;
  needsCheck?: boolean;             // 확인 필요
  needsCheckReason?: string | null;
}
export type BallHolder = "us" | "creator" | "client" | "accounting";

// 의뢰사(클라이언트) 마스터 — clients 테이블
export interface Client {
  id: string;
  name: string;                 // 의뢰사명
  contactPerson?: string | null;
  email?: string | null;
  phone?: string | null;
  domain?: string | null;       // 이메일 도메인
  address?: string | null;
  memo?: string | null;
  createdAt?: string;
}

export interface SecondaryRequest {
  id: string;
  product: string;
  creatorName: string;
  brandName: string;
  scope: string;
  channels: string[];
  start?: string;
  end?: string;
  fee: number;
  step: number;                 // 0~3 (요청/검토/동의/승인)
}

// 2차 활용 신청 (DB secondary_usage_requests 기반)
export interface SecondaryReq {
  id: string;
  contentId: string;
  product: string;              // 콘텐츠 상품/제목 (표시용)
  creatorName: string;          // 표시용
  brandName: string;            // 표시용
  scope: SecondaryScope;
  channels: string[];
  periodStart?: string | null;
  periodEnd?: string | null;
  fee: number;
  status: SecondaryStatus;
  creatorConsentedAt?: string | null;
  permalink?: string | null;
  thumbnailUrl?: string | null;
  adCode?: string | null;       // 협력광고 코드 (전략 브랜드 영상 광고 운영 시)
}
export const SECONDARY_SCOPE_LABEL: Record<SecondaryScope, string> = {
  ad_creative: "광고 소재", sns_regram: "자사 SNS 리그램", offline: "오프라인 매장", web: "웹사이트", other: "기타",
};

// 오리엔시트(브리프)
export interface OrientSheet {
  id: string;
  brandName: string;            // 표시용
  yearMonth: string;            // YYYY-MM
  title: string;
  description?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
  createdAt?: string | null;
  // 자동 번역 (orient_translate.sql 실행 전이면 비어 있음 → 원문만 표시)
  srcLang?: "ko" | "ja" | "other" | null;
  titleKo?: string | null;
  titleJa?: string | null;
  descriptionKo?: string | null;
  descriptionJa?: string | null;
  trStatus?: "done" | "failed" | null;
}

export interface Account {
  email: string;
  role: Role;
  scope: string;                // 브랜드명 / 크리에이터명 / '81degree'
  status: AccountStatus;
  lastLogin?: string | null;
}

export interface Audience {
  female: number;
  ages: [string, number][];
  regions: [string, number][];
}
