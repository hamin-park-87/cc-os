import { NextRequest, NextResponse } from "next/server";
import { checkSyncAuth, syncDb, noDbResponse, isMissingSchema, needDbResponse, SYNC_COLS, STEP_NAMES, BALL_LABEL, prNo } from "@/lib/deals/sync";
import { applyOne } from "@/lib/deals/sync-update";

export const dynamic = "force-dynamic";

// 내려주는 칸: 금액(fee·tax 등)·브리프·개인정보(주소·전화·계좌)는 넣지 않음
const LIST_COLS = ["id", "pr_seq", "title", "client", "brand", "creator_id", "manager", "step", "due_date", "upload_date", "received_date", "created_at", ...SYNC_COLS].join(", ");
const MAX_BATCH = 100;

// GET: 진행 중(단계 8 "CC 입금 완료" 전, 드랍 제외) PR 안건 목록
// ?includeDropped=1 이면 드랍된 안건도 함께 (되돌리기 대상 찾기용, dropped=true 로 표시)
export async function GET(req: NextRequest) {
  const denied = checkSyncAuth(req);
  if (denied) return denied;
  const sb = syncDb();
  if (!sb) return noDbResponse();
  const includeDropped = req.nextUrl.searchParams.get("includeDropped") === "1";

  const query = (cols: string, onlyActive: boolean) => {
    let q = sb.from("deals").select(cols).lt("step", STEP_NAMES.length - 1);
    if (onlyActive) q = q.is("dropped_at", null);
    return q.order("pr_seq", { ascending: true, nullsFirst: false });
  };
  let { data, error } = await query(LIST_COLS + ", dropped_at, dropped_reason", !includeDropped);
  // 드랍 칸이 아직 없으면(deal_drop.sql 실행 전) 기존대로 조회
  if (error && isMissingSchema(error) && /dropped_/.test(error.message || "")) {
    ({ data, error } = await query(LIST_COLS, false));
  }
  if (error) return isMissingSchema(error) ? needDbResponse() : NextResponse.json({ error: error.message }, { status: 500 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (data ?? []) as any[];

  const creatorIds = [...new Set(rows.map((d) => d.creator_id).filter(Boolean))];
  const names: Record<string, string> = {};
  if (creatorIds.length) {
    const { data: cs } = await sb.from("creators").select("id, name").in("id", creatorIds);
    for (const c of cs ?? []) names[c.id] = c.name;
  }

  const deals = rows.map((d) => ({
    id: d.id, prNo: prNo(d.pr_seq), title: d.title, client: d.client, brand: d.brand ?? null,
    creator: d.creator_id ? names[d.creator_id] ?? null : null, creatorId: d.creator_id ?? null, manager: d.manager ?? null,
    step: d.step, stepName: STEP_NAMES[d.step] ?? null,
    nextAction: d.next_action, nextActionDue: d.next_action_due,
    ballHolder: d.ball_holder, ballHolderLabel: d.ball_holder ? BALL_LABEL[d.ball_holder] ?? d.ball_holder : null,
    lastActivityAt: d.last_activity_at, gmailThreadUrl: d.gmail_thread_url, slackThreadUrl: d.slack_thread_url,
    needsCheck: d.needs_check, needsCheckReason: d.needs_check_reason,
    dueDate: d.due_date, uploadDate: d.upload_date, receivedDate: d.received_date, createdAt: d.created_at,
    ...(includeDropped ? { dropped: !!d.dropped_at, droppedAt: d.dropped_at ?? null, droppedReason: d.dropped_reason ?? null } : {}),
  }));
  return NextResponse.json({ ok: true, count: deals.length, deals });
}

// POST: 여러 안건 한 번에 갱신 { updates: [{ id 또는 prNo, step?, stepBackReason?, nextAction?, ..., drop?, dropReason? }] }
//   드랍: { prNo: "PR-012", drop: true, dropReason: "의뢰사 취소" }  (이유 없으면 거절)
//   되돌리기: { prNo: "PR-012", drop: false, dropReason: "재개 연락 옴" }  (이유는 선택)
export async function POST(req: NextRequest) {
  const denied = checkSyncAuth(req);
  if (denied) return denied;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid json" }, { status: 400 }); }
  const updates = Array.isArray(body?.updates) ? body.updates : null;
  if (!updates) return NextResponse.json({ error: "updates 배열이 필요합니다" }, { status: 400 });
  if (updates.length > MAX_BATCH) return NextResponse.json({ error: `한 번에 최대 ${MAX_BATCH}건` }, { status: 400 });

  const sb = syncDb();
  if (!sb) return noDbResponse();
  const results = [];
  for (const u of updates) {
    const r = await applyOne(sb, u);
    if ("needDb" in r && r.needDb) return needDbResponse(); // SQL 실행 전이면 바로 중단
    results.push(r);
  }
  const failed = results.filter((r) => !r.ok).length;
  return NextResponse.json({ ok: failed === 0, total: results.length, failed, results });
}
