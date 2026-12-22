import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { message, toTime, type ShiftState, type Time } from "./core";

// 출근봇 전용 토큰. coocoo(SLACK_BOT_TOKEN)와 섞이지 않게 별도 이름을 씀
export async function slack(method: string, body: unknown): Promise<{ ok: boolean; ts?: string; channel?: string; error?: string }> {
  const token = process.env.SHIFT_SLACK_BOT_TOKEN;
  if (!token) return { ok: false, error: "SHIFT_SLACK_BOT_TOKEN 미설정" };
  try {
    const r = await fetch(`https://slack.com/api/${method}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!j.ok) console.warn("[shift]", method, j.error, JSON.stringify(j.response_metadata ?? ""));
    return j;
  } catch (e) { console.warn("[shift]", method, (e as Error).message); return { ok: false, error: (e as Error).message }; }
}

// 비밀값이 없으면 통과가 아니라 거절
export function safeEqual(a: string, b: string | undefined): boolean {
  if (!a || !b) return false;
  const h = (s: string) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}
export function verifySlack(raw: string, ts: string, sig: string, now = Date.now()): boolean {
  const secret = process.env.SHIFT_SLACK_SIGNING_SECRET;
  if (!secret || !ts || !(Math.abs(now / 1000 - Number(ts)) <= 300)) return false;
  return safeEqual(sig, "v0=" + crypto.createHmac("sha256", secret).update(`v0:${ts}:${raw}`).digest("hex"));
}

export async function loadState(sb: SupabaseClient, creatorId: string, ym: string): Promise<(ShiftState & { channel: string | null; ts: string | null }) | null> {
  const [{ data: set }, { data: req }, { data: days, error }] = await Promise.all([
    sb.from("shift_settings").select("slack_user_id, base_weekdays, base_start, base_end").eq("creator_id", creatorId).maybeSingle(),
    sb.from("shift_requests").select("status, slack_channel, slack_ts").eq("creator_id", creatorId).eq("ym", ym).maybeSingle(),
    sb.from("shift_days").select("date, start_time, end_time").eq("creator_id", creatorId).gte("date", `${ym}-01`).lte("date", lastDay(ym)).order("date"),
  ]);
  if (!set || !req || error) return null;
  return { creatorId, ym, slackUserId: set.slack_user_id, baseWeekdays: set.base_weekdays ?? [], baseTime: toTime(set.base_start, set.base_end), status: req.status,
    days: (days ?? []).map((d) => ({ date: d.date, time: toTime(d.start_time, d.end_time) })), channel: req.slack_channel, ts: req.slack_ts };
}
const lastDay = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

// 봇 대상 명단. CC는 creators 의 이름·계약 상태를 쓰고, 크리에이터가 아닌 사람은 display_name 을 씀
export type Member = { id: string; name: string; baseWeekdays: number[]; active: boolean };
export async function loadMembers(sb: SupabaseClient): Promise<Member[]> {
  const [set, cr] = await Promise.all([sb.from("shift_settings").select("*"), sb.from("creators").select("id, name, dormant, contract_state")]);
  if (set.error || cr.error) throw new Error((set.error ?? cr.error)!.message);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byId = new Map(((cr.data ?? []) as any[]).map((c) => [c.id as string, c]));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((set.data ?? []) as any[]).flatMap((s) => {
    const c = byId.get(s.creator_id), name = c?.name ?? s.display_name;
    if (!name) return []; // 삭제된 크리에이터
    return [{ id: s.creator_id, name, baseWeekdays: s.base_weekdays ?? [], active: s.active && !(c && (c.dormant || c.contract_state === "ended")) }]; // 휴면·계약종료 제외
  });
}

// confirm: 확정한 사람의 Slack ID (있으면 확정까지) / reset: 모든 날짜를 기본 시간으로 새로 넣음
export async function saveDays(sb: SupabaseClient, creatorId: string, ym: string, dates: string[], today: string, opts: { confirm?: string; reset?: boolean } = {}): Promise<void> {
  const { error } = await sb.rpc("shift_save_days", { p_creator: creatorId, p_ym: ym, p_dates: dates, p_today: today, p_confirm: !!opts.confirm, p_actor: opts.confirm ?? null, p_reset: !!opts.reset });
  if (error) throw new Error(error.message);
}
// 고른 날짜들의 시간만 바꿈 (지난 날짜 제외)
export async function saveTime(sb: SupabaseClient, creatorId: string, dates: string[], today: string, time: Time): Promise<void> {
  const { error } = await sb.from("shift_days").update({ start_time: time?.start ?? null, end_time: time?.end ?? null }).eq("creator_id", creatorId).in("date", dates).gte("date", today);
  if (error) throw new Error(error.message);
}

// DB의 현재 내용으로 Slack 메시지를 다시 그림
export async function redraw(sb: SupabaseClient, creatorId: string, ym: string): Promise<void> {
  const s = await loadState(sb, creatorId, ym);
  if (s?.channel && s.ts) await slack("chat.update", { channel: s.channel, ts: s.ts, ...message(s) });
}
