export interface FeedbackAttachment { url: string; name: string }
/** version: 저장할 때 「내가 연 뒤에 바뀌었는지」 비교하는 값. 아직 저장된 적이 없으면 null */
export type FeedbackDoc = { body: string; attachments: FeedbackAttachment[]; version: string | null; savedAt: string | null; savedBy: string | null };
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // Vercel이 요청 1건을 4.5MB까지만 받음
