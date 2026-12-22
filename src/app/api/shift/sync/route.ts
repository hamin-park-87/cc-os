import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { monthDates, nextYm, todayJst, toTime } from "@/lib/shift/core";
import { loadMembers, safeEqual } from "@/lib/shift/server";

export const dynamic = "force-dynamic";

// 구글 Apps Script가 10분마다 읽어 가는 출근일 목록 (오늘 ~ 다음 달 말). 이름·날짜·시간만 내려줌
export async function GET(req: NextRequest) {
  if (!safeEqual(req.headers.get("x-shift-secret") ?? "", process.env.SHIFT_SYNC_SECRET)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sb = getAdminClient(), from = todayJst(), to = monthDates(nextYm(from.slice(0, 7))).at(-1)!;
  const [days, reqs] = await Promise.all([
    sb.from("shift_days").select("creator_id, date, start_time, end_time").gte("date", from).lte("date", to).order("date"),
    sb.from("shift_requests").select("creator_id, ym, status, reminded_at").gte("ym", from.slice(0, 7)),
  ]);
  // 조회에 실패하면 빈 목록이 아니라 오류로 답함 (빈 목록이면 캘린더 일정이 지워질 수 있음)
  if (days.error || reqs.error) return NextResponse.json({ error: "db" }, { status: 500 });
  let names: Map<string, string>;
  try { names = new Map((await loadMembers(sb)).map((m) => [m.id, m.name])); } catch { return NextResponse.json({ error: "db" }, { status: 500 }); }
  const st = new Map((reqs.data ?? []).map((r) => [`${r.creator_id}|${r.ym}`, r]));
  const shifts = (days.data ?? []).flatMap((d) => {
    const r = st.get(`${d.creator_id}|${d.date.slice(0, 7)}`);
    const name = names.get(d.creator_id);
    if (!r || !name || (r.status === "pending" && !r.reminded_at)) return []; // 25일 재알림 전의 미답변은 아직 표시하지 않음
    const time = toTime(d.start_time, d.end_time); // 시간이 없으면 종일 일정 + 「時間未定」
    return [{ key: `${d.creator_id}|${d.date}`, date: d.date, start: time?.start ?? null, end: time?.end ?? null, title: `[${r.status === "confirmed" ? "出勤" : "未確認"}] ${name}${time ? "" : "（時間未定）"}` }];
  });
  return NextResponse.json({ ok: true, from, to, shifts });
}
