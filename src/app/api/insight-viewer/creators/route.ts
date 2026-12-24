import type { NextRequest } from "next/server";
import { guarded, reply } from "@/lib/insightViewer/route";
import { viewerCreators } from "@/lib/insightViewer/server";

// 인사이트 열람자용 CC 목록. 403이면 화면은 메뉴를 만들지 않음 (= 권한 확인 겸용)
export const dynamic = "force-dynamic";
export const GET = (req: NextRequest) => guarded(req, async ({ admin }) => reply({ creators: await viewerCreators(admin) }));
