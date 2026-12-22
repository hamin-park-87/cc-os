import { NextRequest, NextResponse, after } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { baseModal, editModal, monthDates, parseKey, picked, propose, todayJst } from "@/lib/shift/core";
import { loadState, redraw, saveDays, slack, verifySlack } from "@/lib/shift/server";

export const runtime = "nodejs";
export const maxDuration = 30;
const done = () => new NextResponse(null, { status: 200 });

// 출근봇 버튼·창 입력을 받는 곳 (Slack 앱의 Interactivity Request URL). Slack은 3초 안에 답을 받아야 함
export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!verifySlack(raw, req.headers.get("x-slack-request-timestamp") ?? "", req.headers.get("x-slack-signature") ?? "")) return NextResponse.json({ error: "bad signature" }, { status: 401 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let p: any;
  try { p = JSON.parse(new URLSearchParams(raw).get("payload") ?? ""); } catch { return done(); }

  const act = p.type === "block_actions" ? p.actions?.[0] : null;
  const isSubmit = p.type === "view_submission";
  const key = parseKey(act ? act.value : isSubmit ? p.view?.private_metadata : undefined);
  if (!key) return done();
  const { creatorId, ym } = key, user = String(p.user?.id ?? ""), today = todayJst(), sb = getAdminClient();
  const viewError = (text: string) => NextResponse.json({ response_action: "errors", errors: { [String(p.view?.blocks?.[0]?.block_id ?? "base")]: text } });
  const tell = (text: string) => { if (p.channel?.id) after(() => slack("chat.postEphemeral", { channel: p.channel.id, user, text })); return done(); };

  try {
    const s = await loadState(sb, creatorId, ym);
    if (!s) return isSubmit ? viewError("登録情報が見つかりません。YUTAに連絡してください。") : tell("登録情報が見つかりません。YUTAに連絡してください。");
    // 본인 또는 담당자(대리 입력)만
    if (user !== s.slackUserId && user !== process.env.SHIFT_ADMIN_SLACK_USER) return isSubmit ? viewError("本人のみ変更できます。") : tell("本人のみ操作できます🙏");
    if (monthDates(ym).at(-1)! < today) return isSubmit ? viewError("過去の月は変更できません。") : tell("過去の月は変更できません。");

    if (act) {
      if (act.action_id === "shift_edit") await slack("views.open", { trigger_id: p.trigger_id, view: editModal(s, today) });
      else if (act.action_id === "shift_base" && s.status === "pending") await slack("views.open", { trigger_id: p.trigger_id, view: baseModal(s) });
      else if (act.action_id === "shift_ok" && s.status === "pending") { await saveDays(sb, creatorId, ym, s.dates, today, true, user); after(() => redraw(sb, creatorId, ym)); }
      else after(() => redraw(sb, creatorId, ym)); // 예전 화면의 버튼을 눌렀으면 최신 상태로 다시 그림
      return done();
    }

    const values = picked(p.view);
    if (p.view.callback_id === "shift_base") {
      const base = [...new Set(values.map(Number))].filter((n) => n >= 1 && n <= 7).sort();
      if (!base.length) return viewError("曜日を1つ以上選んでください。");
      if (s.status !== "pending") return viewError("すでに確定済みです。「変更する」から日付を変更してください。");
      const { error } = await sb.from("shift_settings").update({ base_weekdays: base }).eq("creator_id", creatorId);
      if (error) throw new Error(error.message);
      await saveDays(sb, creatorId, ym, propose(ym, base, today), today, false, null);
    } else if (p.view.callback_id === "shift_edit") {
      const valid = new Set(monthDates(ym));
      await saveDays(sb, creatorId, ym, [...new Set(values)].filter((d) => valid.has(d)), today, true, user);
    }
    after(() => redraw(sb, creatorId, ym));
    return done();
  } catch (e) {
    console.warn("[shift slack]", (e as Error).message);
    return isSubmit ? viewError("保存できませんでした。もう一度お試しください。") : tell("エラーが発生しました。もう一度お試しください。");
  }
}
