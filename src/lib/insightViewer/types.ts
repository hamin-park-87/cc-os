// 인사이트 열람자(운영진이 아닌 계정)에게 보내는 칸 목록 (요청서 ⑧-3).
// 여기에 금액·계약 금액·계좌·인보이스·연락처·본명·생년월일을 추가하지 말 것 (scripts/insight-viewer.test.mjs 가 검사)
import type { ContentKind, ContentStatus, CreatorStatus, VideoStatus } from "@/lib/types";

export type ViewerCreator = {
  id: string; code: string | null; name: string; handle: string | null; followers: number;
  status: CreatorStatus; dormant: boolean; contractState: "active" | "ended"; contractEndedOn: string | null; // 종료·휴면 숨김 판단용
};
export type ViewerContent = {
  id: string; product: string; brandName: string; kind: ContentKind; status: ContentStatus; videoStatus: VideoStatus;
  plannedDate: string | null; publishedAt: string | null; permalink: string | null; thumbnailUrl: string | null; caption: string;
  views: number; reach: number; likes: number; comments: number; saves: number; shares: number; watch: number | null;
};
export type ViewerOrient = { brandName: string; title: string; description: string | null; fileUrl: string | null };
