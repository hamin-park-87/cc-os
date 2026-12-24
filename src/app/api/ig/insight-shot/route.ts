import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { getCaller } from "@/lib/ig/auth";
import { shotStartDate } from "@/lib/ig/collect";
import { elapsedDays, milestoneWindow, postedDay } from "@/lib/ig/rules";

// 스크린샷 예비 수단 (연결 안 된 CC의 전략 PR 게시물 D+7)
// GET  (운영진) → 요청 목록 + 업로드 이미지 임시 주소(1시간)
// POST multipart { contentId, file }            (크리에이터 본인) → 업로드, 상태 uploaded
// POST json { contentId, action: "skip" }       (크리에이터 본인) → 상태 skipped (다시 안 뜸)
// POST json { contentId, action: "enter", views, reach, saved, shares } (운영진) → 지표 저장(source='manual', 올린 날이 게시 7~10일이면 milestone='d7'), 상태 entered
export const dynamic = "force-dynamic";
const BUCKET = "insight-shots";
const MAX_BYTES = 10 * 1024 * 1024;

export async function GET(req: NextRequest) {
  const c = await getCaller(req).catch(() => null);
  if (c?.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const admin = getAdminClient();
  const { data, error } = await admin.from("content_insight_requests")
    .select("content_id, creator_id, requested_at, due_until, status, image_path, uploaded_at, entered_at")
    .neq("status", "entered").order("requested_at", { ascending: false }).limit(200);
  const startDate = shotStartDate(); // 시작 스위치(IG_SHOT_START_DATE) — 화면에 켜짐/꺼짐 표시용
  if (error) return NextResponse.json({ dbReady: false, items: [], startDate });
  const ids = (data ?? []).map((r) => r.content_id);
  const { data: cs } = ids.length
    ? await admin.from("contents").select("id, product, permalink, thumbnail_url, published_at").in("id", ids)
    : { data: [] };
  const cmap = new Map((cs ?? []).map((x) => [x.id, x]));
  const items = [];
  for (const r of data ?? []) {
    let imageUrl: string | null = null;
    if (r.image_path) imageUrl = (await admin.storage.from(BUCKET).createSignedUrl(r.image_path, 3600)).data?.signedUrl ?? null;
    items.push({ ...r, imageUrl, content: cmap.get(r.content_id) ?? null });
  }
  return NextResponse.json({ dbReady: true, items, startDate });
}

export async function POST(req: NextRequest) {
  const c = await getCaller(req).catch(() => null);
  if (!c) return NextResponse.json({ error: "login_required" }, { status: 401 });
  const admin = getAdminClient();
  const isForm = (req.headers.get("content-type") ?? "").includes("multipart/form-data");

  if (isForm) {
    const fd = await req.formData();
    const contentId = String(fd.get("contentId") ?? "");
    const file = fd.get("file");
    if (!contentId || !(file instanceof File)) return NextResponse.json({ error: "bad request" }, { status: 400 });
    if (!file.type.startsWith("image/")) return NextResponse.json({ error: "image_only" }, { status: 400 });
    if (file.size > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 400 });
    const reqRow = await loadOwn(admin, contentId, c);
    if (!reqRow) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    if (reqRow.status !== "requested" && c.role !== "admin") return NextResponse.json({ error: "closed" }, { status: 409 });
    const ext = (file.name.split(".").pop() || "jpg").replace(/[^a-z0-9]/gi, "").slice(0, 5) || "jpg";
    const path = `${reqRow.creator_id}/${contentId}-${Date.now()}.${ext}`;
    const buf = Buffer.from(await file.arrayBuffer());
    const up = await admin.storage.from(BUCKET).upload(path, buf, { upsert: true, contentType: file.type });
    if (up.error) return NextResponse.json({ error: up.error.message }, { status: 500 });
    await admin.from("content_insight_requests").update({ status: "uploaded", image_path: path, uploaded_at: new Date().toISOString() }).eq("content_id", contentId);
    return NextResponse.json({ ok: true });
  }

  let body: { contentId?: string; action?: string; views?: unknown; reach?: unknown; saved?: unknown; shares?: unknown } = {};
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const contentId = body.contentId ?? "";
  if (!contentId) return NextResponse.json({ error: "bad request" }, { status: 400 });

  if (body.action === "skip") {
    const reqRow = await loadOwn(admin, contentId, c);
    if (!reqRow) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    if (reqRow.status === "requested") await admin.from("content_insight_requests").update({ status: "skipped" }).eq("content_id", contentId);
    return NextResponse.json({ ok: true });
  }

  if (body.action === "enter") {
    if (c.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/[,\s]/g, "")); return v === "" || v == null || !Number.isFinite(n) || n < 0 ? null : Math.round(n); };
    const vals = { views: num(body.views), reach: num(body.reach), saved: num(body.saved), shares: num(body.shares) };
    if (Object.values(vals).every((v) => v == null)) return NextResponse.json({ error: "숫자를 1개 이상 입력해 주세요" }, { status: 400 });
    const metrics: Record<string, number> = {};
    for (const [k, v] of Object.entries(vals)) if (v != null) metrics[k] = v;
    // 스크린샷을 올린 날(= 실제로 잰 날)이 게시 7~10일이면 D+7, 아니면 늦게 잰 값으로 저장
    const [{ data: ct }, { data: rq }, { data: ex }] = await Promise.all([
      admin.from("contents").select("*").eq("id", contentId).maybeSingle(),
      admin.from("content_insight_requests").select("uploaded_at").eq("content_id", contentId).maybeSingle(),
      admin.from("content_metric_snapshots").select("id").eq("content_id", contentId).eq("source", "manual").limit(1).maybeSingle(),
    ]);
    const measured = new Date(rq?.uploaded_at ?? Date.now()).toISOString();
    const posted = ct ? postedDay(ct) : null;
    const onTime = !!posted && milestoneWindow(elapsedDays(posted, measured)) === "d7";
    const capturedAt = `${measured.slice(0, 10)}T12:00:00Z`;
    const put = (extra: Record<string, unknown>) => admin.from("content_metric_snapshots").upsert({ content_id: contentId, captured_at: capturedAt, source: "manual", ...extra, ...metrics }, { onConflict: "content_id,captured_at" });
    // 이미 직접 입력한 행이 있으면 그 행을 고침. 늦음 표시 칸이 없으면(SQL 실행 전) 표시 없이 저장
    let w = ex ? await admin.from("content_metric_snapshots").update(metrics).eq("id", ex.id) : await put(onTime ? { milestone: "d7" } : { is_late: true });
    if (w.error && !ex && !onTime) w = await put({});
    if (w.error) return NextResponse.json({ error: w.error.message }, { status: 500 });
    await admin.from("content_insight_requests").update({ status: "entered", entered_at: new Date().toISOString(), entered_by: c.userId }).eq("content_id", contentId);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "bad request" }, { status: 400 });
}

// 요청 행: 크리에이터는 본인 것만, 운영진은 모두
async function loadOwn(admin: ReturnType<typeof getAdminClient>, contentId: string, c: { role: string; creatorId: string | null }) {
  const { data } = await admin.from("content_insight_requests").select("content_id, creator_id, status").eq("content_id", contentId).maybeSingle();
  if (!data) return null;
  if (c.role === "admin" || (c.role === "creator" && c.creatorId === data.creator_id)) return data;
  return null;
}
