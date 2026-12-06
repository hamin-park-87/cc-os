import { NextRequest, NextResponse } from "next/server";
import { logStepEvent } from "@/lib/deals/step";
import {
  checkSyncAuth, syncDb, noDbResponse, isMissingSchema, needDbResponse, SYNC_FIELDS, SYNC_ACTOR, prNo, parseStep, logSyncEvents,
} from "@/lib/deals/sync";

export const dynamic = "force-dynamic";
const MAX_BATCH = 50;

// POST: cc-os에 없는 PR 안건 신규 등록. 슬랙 알림은 보내지 않음.
// { deals: [{ title, client, brand?, creator?, step?, gmailThreadUrl?, slackThreadUrl?, nextAction?, ... }] }
// (deals 없이 안건 1건 객체만 보내도 됨)
export async function POST(req: NextRequest) {
  const denied = checkSyncAuth(req);
  if (denied) return denied;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid json" }, { status: 400 }); }
  const items = Array.isArray(body?.deals) ? body.deals : body && typeof body === "object" ? [body] : [];
  if (!items.length) return NextResponse.json({ error: "deals 배열이 필요합니다" }, { status: 400 });
  if (items.length > MAX_BATCH) return NextResponse.json({ error: `한 번에 최대 ${MAX_BATCH}건` }, { status: 400 });

  const sb = syncDb();
  if (!sb) return noDbResponse();
  const { data: creators } = await sb.from("creators").select("id, name, handle");
  const results = [];
  for (const it of items) {
    const r = await createOne(sb, it, creators ?? []);
    if (r.needDb) return needDbResponse();
    results.push(r);
  }
  const failed = results.filter((r) => !r.ok).length;
  return NextResponse.json({ ok: failed === 0, total: results.length, failed, results });
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const norm = (s: string) => s.replace(/^@/, "").replace(/\s+/g, "").toLowerCase();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function createOne(sb: any, it: any, creators: { id: string; name: string | null; handle: string | null }[]) {
  if (!it || typeof it !== "object") return { ok: false, error: "항목 형식이 잘못됨" };
  const title = str(it.title, 190);
  if (!title) return { ok: false, error: "title(안건명)이 필요합니다" };
  const client = str(it.client, 120) || "미상";
  const brand = str(it.brand, 120) || null;
  const creatorName = str(it.creator, 120);

  const step = it.step === undefined ? 0 : parseStep(it.step);
  if (step === null) return { title, ok: false, error: "step 은 0~8 사이 정수여야 함" };

  // 추가 칸(다음 할 일·링크 등) 검사 — 허용 목록 외 항목은 무시
  const extra: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const ignored: string[] = [];
  const BASIC = new Set(["title", "client", "brand", "creator", "step"]);
  for (const [k, v] of Object.entries(it)) {
    if (BASIC.has(k)) continue;
    const def = SYNC_FIELDS[k];
    if (!def) { ignored.push(k); continue; }
    const p = def.parse(v);
    if (p.ok) extra[def.col] = p.value; else errors[k] = p.error;
  }
  if (Object.keys(errors).length) return { title, ok: false, errors, ...(ignored.length ? { ignored } : {}) };

  // 같은 메일 대화로 이미 등록돼 있으면 새로 만들지 않음
  const gmail = extra.gmail_thread_url as string | null | undefined;
  if (gmail) {
    const { data: ex, error } = await sb.from("deals").select("id, pr_seq").eq("gmail_thread_url", gmail).limit(1).maybeSingle();
    if (error && isMissingSchema(error)) return { ok: false, needDb: true };
    if (ex) return { title, ok: true, deduped: true, id: ex.id, prNo: prNo(ex.pr_seq) };
  }

  // 크리에이터: 이름 또는 핸들이 정확히 같은 경우만 연결. 못 찾으면 확인 필요로 등록.
  let creatorId: string | null = null;
  if (creatorName) {
    const n = norm(creatorName);
    creatorId = creators.find((c) => (c.name && norm(c.name) === n) || (c.handle && norm(c.handle) === n))?.id ?? null;
  }
  if (creatorName && !creatorId) {
    extra.needs_check = true;
    const why = `크리에이터 미매칭: ${creatorName}`;
    extra.needs_check_reason = extra.needs_check_reason ? `${extra.needs_check_reason} / ${why}` : why;
  }

  // PR 영구 번호 = 현재 최대 + 1 (ingest 와 동일 방식). 겹치면 한 번 더 시도.
  for (let attempt = 0; attempt < 3; attempt++) {
    let prSeq = 0;
    try {
      const { data: mx } = await sb.from("deals").select("pr_seq").not("pr_seq", "is", null).order("pr_seq", { ascending: false }).limit(1).maybeSingle();
      prSeq = ((mx?.pr_seq as number) ?? 0) + 1;
    } catch { /* noop */ }

    const { data, error } = await sb.from("deals").insert({
      title, client, brand, creator_id: creatorId, source: "company_email", type: "creator", step,
      registered_by: SYNC_ACTOR, ...(prSeq ? { pr_seq: prSeq } : {}),
      fee: 0, share_company: 0, share_creator: 0, received_date: new Date().toISOString().slice(0, 10),
      ...extra,
    }).select("id, pr_seq").single();

    if (error) {
      if (isMissingSchema(error)) return { ok: false, needDb: true };
      if (error.code === "23505" && /pr_seq/.test(error.message)) continue; // 번호 겹침 → 재시도
      return { title, ok: false, error: "등록 실패: " + error.message };
    }
    await logSyncEvents(sb, [{ deal_id: data.id, field: "created", before: null, after: `${client} / ${title}` }]);
    if (step > 0) await logStepEvent(sb, data.id, step, `sync:${SYNC_ACTOR}:create (→${step})`);
    return {
      title, ok: true, id: data.id, prNo: prNo(data.pr_seq), creatorMatched: creatorName ? !!creatorId : null,
      ...(ignored.length ? { ignored } : {}),
    };
  }
  return { title, ok: false, error: "PR 번호 생성이 겹쳐 등록 실패 — 다시 시도" };
}
