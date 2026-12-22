import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { cronPlan, message, propose, todayJst } from "@/lib/shift/core";
import { loadState, safeEqual, saveDays, slack } from "@/lib/shift/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 매일 10:00(JST) 실행. 20일부터: 다음 달 제안 발송 / 25일부터: 미답변자에게 1회 재알림 + 담당자에게 명단
export async function GET(req: NextRequest) {
  if (!safeEqual(req.headers.get("authorization") ?? "", process.env.CRON_SECRET && `Bearer ${process.env.CRON_SECRET}`)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const today = todayJst(), plan = cronPlan(today, process.env.SHIFT_START_MONTH ?? ""), channel = process.env.SHIFT_SLACK_CHANNEL;
  if (!plan.send) return NextResponse.json({ ok: true, skipped: true, ym: plan.ym });
  if (!channel) return NextResponse.json({ error: "SHIFT_SLACK_CHANNEL 미설정" }, { status: 500 });
  const sb = getAdminClient(), ym = plan.ym;

  const { data, error } = await sb.from("shift_settings").select("creator_id, base_weekdays, creators!inner(name, dormant, contract_state)").eq("active", true);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const targets = ((data ?? []) as any[]).filter((t) => !t.creators.dormant && t.creators.contract_state !== "ended"); // 휴면·계약종료 제외

  let sent = 0, reminded = 0; const failed: string[] = [], waiting: string[] = [];
  for (const t of targets) {
    const id = t.creator_id as string, name = t.creators.name as string;
    try {
      const ins = await sb.from("shift_requests").upsert({ creator_id: id, ym }, { onConflict: "creator_id,ym", ignoreDuplicates: true });
      if (ins.error) throw new Error(ins.error.message);
      let s = await loadState(sb, id, ym);
      if (!s) throw new Error("상태 조회 실패");
      if (!s.ts) { // 아직 못 보낸 사람만 (실패했으면 다음 날 다시 시도)
        if (s.status === "pending") { await saveDays(sb, id, ym, propose(ym, t.base_weekdays ?? [], today), today, false, null); s = (await loadState(sb, id, ym)) ?? s; }
        const r = await slack("chat.postMessage", { channel, ...message(s) });
        if (!r.ok) throw new Error(r.error);
        const up = await sb.from("shift_requests").update({ slack_channel: r.channel, slack_ts: r.ts }).eq("creator_id", id).eq("ym", ym);
        if (up.error) throw new Error(up.error.message);
        sent++;
        continue;
      }
      if (plan.remind && s.status === "pending") {
        // 먼저 "알림 보냄"으로 표시한 뒤 발송 → 크론이 두 번 돌아도 중복 알림 없음
        const mark = await sb.from("shift_requests").update({ reminded_at: new Date().toISOString() }).eq("creator_id", id).eq("ym", ym).is("reminded_at", null).select("creator_id");
        if (!mark.data?.length) continue;
        waiting.push(name);
        const r = await slack("chat.postMessage", { channel: s.channel, thread_ts: s.ts, text: `<@${s.slackUserId}> ${Number(ym.slice(5))}月の出勤予定がまだ確定していません。上のボタンから確認をお願いします🙏` });
        if (r.ok) reminded++; else failed.push(name);
      }
    } catch (e) { console.warn("[shift cron]", name, (e as Error).message); failed.push(name); }
  }
  const admin = process.env.SHIFT_ADMIN_SLACK_USER;
  if (admin && (waiting.length || failed.length)) await slack("chat.postMessage", { channel: admin, text: `[출근봇] ${ym}\n미답변: ${waiting.join(", ") || "없음"}\n발송 실패: ${failed.join(", ") || "없음"}` });
  return NextResponse.json({ ok: !failed.length, ym, targets: targets.length, sent, reminded, failed });
}
