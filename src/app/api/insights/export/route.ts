import ExcelJS from "exceljs";
import { NextResponse, type NextRequest } from "next/server";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";
import { jstToday } from "@/lib/ig/collect";
import { addDays, ARCHIVE_SINCE } from "@/lib/ig/rules";
import { periodRange } from "@/lib/insights/calc";
import type { Closing } from "@/lib/insights/closing";
import { buildSheets } from "@/lib/insights/exportSheets";
import { loadRaw, pages } from "@/lib/insights/load";

// 인사이트 데이터 받기 (운영진 전용. 인사이트 열람자·ah!channel·브랜드·CC는 403)
// POST { creatorIds, from, to, includeClients, lang } → 엑셀 파일. 받은 기록을 남기지 못하면 파일을 주지 않음
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const runtime = "nodejs";
const isUuid = (s: unknown) => typeof s === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const CLOSING = "creator_id, month, followers_start, followers_start_date, followers_end, followers_end_date, followers_change, followers_start_est, followers_end_est, posts, reach, views, accounts_engaged, save_rate, share_rate, top_posts, female_pct, female_date, needs_check, retro";

export async function POST(req: NextRequest) {
  const auth = await requireActiveAdmin(req);
  if ("error" in auth) return fail(auth.error, auth.status);
  const { admin, user } = auth, b = await req.json().catch(() => null) as { creatorIds?: unknown; from?: unknown; to?: unknown; includeClients?: unknown; lang?: unknown } | null;
  const ids = Array.isArray(b?.creatorIds) ? [...new Set(b.creatorIds as string[])] : [], today = jstToday();
  if (!b || !ids.length || ids.length > 100 || !ids.every(isUuid) || !isDay(b.from) || !isDay(b.to) || b.from > b.to || b.from < ARCHIVE_SINCE || b.to > addDays(today, -1)) return fail("CC와 기간을 확인해 주세요", 400);
  const { from, to } = b, includeClients = b.includeClients === true;
  try {
    const all = await loadRaw(admin, periodRange("all", today)), raws = ids.flatMap((id) => all.find((r) => r.id === id) ?? []);
    if (raws.length !== ids.length) return fail("CC와 기간을 확인해 주세요", 400);
    const closed = (cols: string) => pages((x, y) => admin.from("creator_month_closings").select(cols).in("creator_id", ids).order("creator_id").order("month").range(x, y));
    const [cl, brands, cont, clients] = await Promise.all([
      closed(`${CLOSING}, views_days, reach_days, follows, unfollows`).then((r) => (r.error ? closed(CLOSING) : r)), // insights_closing_v2.sql 실행 전이면 새 칸 없이
      pages((x, y) => admin.from("brands").select("id, name, aliases").order("id").range(x, y)),
      pages((x, y) => admin.from("contents").select("id, client").not("client", "is", null).order("id").range(x, y)),
      pages((x, y) => admin.from("clients").select("id, name").order("id").range(x, y)),
    ]);
    for (const r of [cl, brands, cont]) if (r.error) throw new Error(r.error);
    if (clients.error && !includeClients) throw new Error(clients.error); // 가릴 이름을 모르면 만들지 않음
    const names = [...brands.rows.flatMap((x) => [x.name, ...((x.aliases as unknown[]) ?? [])]), ...cont.rows.map((x) => x.client), ...clients.rows.map((x) => x.name)].filter(Boolean).map(String);
    const closings = cl.rows.map((r) => ({ ...r, save_rate: r.save_rate == null ? null : Number(r.save_rate), share_rate: r.share_rate == null ? null : Number(r.share_rate) })) as unknown as Closing[];
    const sheets = buildSheets({ raws, closings, from, to, today, includeClients, lang: b.lang === "ja" ? "ja" : "ko", clientOf: new Map(cont.rows.map((r) => [String(r.id), String(r.client)])), hideNames: names });
    const wb = new ExcelJS.Workbook();
    for (const s of sheets) {
      const ws = wb.addWorksheet(s.name, { views: [{ state: "frozen", ySplit: 1 }] });
      ws.columns = s.columns.map((c) => ({ header: c.header, width: c.width, ...(c.fmt ? { style: { numFmt: c.fmt } } : {}) }));
      ws.getRow(1).font = { bold: true };
      ws.addRows(s.rows);
    }
    const file = await wb.xlsx.writeBuffer();
    const log = await admin.from("insight_exports").insert({ user_id: user.id, creator_ids: ids, creator_names: raws.map((r) => r.name), date_from: from, date_to: to, include_clients: includeClients });
    if (log.error) throw new Error("기록 저장: " + log.error.message);
    return new NextResponse(file, { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="insight_${from}_${to}.xlsx"`, "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[데이터 받기]", (e as Error).message);
    return /insight_exports|creator_month_closings/.test((e as Error).message) ? fail("DB 준비 필요: supabase/insights_archive.sql 을 실행해 주세요", 503) : fail("파일을 만들지 못했습니다", 500);
  }
}
