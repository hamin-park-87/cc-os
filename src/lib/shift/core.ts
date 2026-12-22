// 출근봇 — 날짜 계산과 Slack 메시지 모양. 다른 파일을 import 하지 않음(테스트에서 바로 불러 쓰기 위해)

export type Time = { start: string; end: string } | null; // null = 時間未定
export type Day = { date: string; time: Time };
export type ShiftState = { creatorId: string; slackUserId: string; ym: string; status: "pending" | "confirmed"; baseWeekdays: number[]; baseTime: Time; days: Day[] };

// 2027년 일본 공휴일(대체휴일 포함). 제안에서만 빼고, 본인이 직접 고르는 건 막지 않음.
// 매년 12월에 내각부 「国民の祝日」 발표를 보고 다음 해 분을 추가할 것.
export const HOLIDAYS = new Set([
  "2027-01-01", "2027-01-11", "2027-02-11", "2027-02-23", "2027-03-21", "2027-03-22", "2027-04-29", "2027-05-03", "2027-05-04", "2027-05-05",
  "2027-07-19", "2027-08-11", "2027-09-20", "2027-09-23", "2027-10-11", "2027-11-03", "2027-11-23",
]);

const WD = ["月", "火", "水", "木", "金", "土", "日"];
export const todayJst = (now = new Date()) => new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
export function nextYm(ym: string): string { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; }
export function weekday(date: string): number { return new Date(date + "T00:00:00Z").getUTCDay() || 7; } // 1=월 … 7=일
export function monthDates(ym: string): string[] {
  const [y, m] = ym.split("-").map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`);
}
export const propose = (ym: string, base: number[], today: string) => monthDates(ym).filter((d) => d >= today && base.includes(weekday(d)) && !HOLIDAYS.has(d));
export const label = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}(${WD[weekday(d) - 1]})`;

// 모달에서 고를 수 있는 날짜를 주 단위로 묶음 (체크박스는 한 묶음에 10개까지만 가능)
export function weeks(ym: string, today: string): string[][] {
  const out: string[][] = [];
  for (const d of monthDates(ym)) { if (d < today) continue; if (!out.length || weekday(d) === 1) out.push([]); out[out.length - 1].push(d); }
  return out;
}

const btn = (action: string, text: string, value: string, primary = false) => ({ type: "button", action_id: action, value, text: { type: "plain_text", text }, ...(primary ? { style: "primary" } : {}) });
const month = (ym: string) => `${Number(ym.slice(5))}月`;
export const keyOf = (s: { creatorId: string; ym: string }) => `${s.creatorId}|${s.ym}`;
export function parseKey(v: string | undefined): { creatorId: string; ym: string } | null {
  const [creatorId, ym] = String(v ?? "").split("|");
  return /^[0-9a-f-]{36}$/i.test(creatorId) && /^\d{4}-\d{2}$/.test(ym ?? "") ? { creatorId, ym } : null;
}
export const timeLabel = (t: Time) => (t ? `${t.start}〜${t.end}` : "時間未定");
// DB의 "10:00:00" 두 칸 → Time
export const toTime = (a: string | null | undefined, b: string | null | undefined): Time => (a && b ? { start: a.slice(0, 5), end: b.slice(0, 5) } : null);

export function message(s: ShiftState): { text: string; blocks: unknown[] } {
  const k = keyOf(s), who = `<@${s.slackUserId}>`, base = timeLabel(s.baseTime);
  // 기본 시간과 다른 날·미정인 날만 시간을 붙여 짧게 보여줌
  const list = s.days.length ? s.days.map((d) => label(d.date) + (d.time && timeLabel(d.time) === base ? "" : `【${timeLabel(d.time)}】`)).join("、") : "出勤なし";
  const baseLine = s.baseTime && s.days.length ? `\n基本 ${base}` : "";
  const timeBtn = s.days.length ? [btn("shift_time", "時間を変更", k)] : [];
  let body: string, buttons: unknown[];
  if (s.status === "confirmed") {
    body = `✅ ${who} ${month(s.ym)}の出勤予定（確定・${s.days.length}日）${baseLine}\n${list}`;
    buttons = [btn("shift_edit", "日付を変更", k), ...timeBtn];
  } else if (!s.baseWeekdays.length) {
    body = `${who} ${month(s.ym)}の出勤予定を登録します。\nまず、普段の出勤曜日と時間を選んでください（次の月からは自動で提案します）。`;
    buttons = [btn("shift_base", "曜日・時間を選ぶ", k, true)];
  } else {
    body = `${who} ${month(s.ym)}の出勤予定です（${s.days.length}日・未確定）${baseLine}\n${list}\n違う日があれば変更して、最後に「このままでOK」を押してください（25日まで）。`;
    buttons = [btn("shift_ok", "このままでOK", k, true), btn("shift_edit", "日付を変更", k), ...timeBtn, btn("shift_base", "曜日・時間を選び直す", k)];
  }
  return { text: body, blocks: [{ type: "section", text: { type: "mrkdwn", text: body } }, { type: "actions", elements: buttons }] };
}

const plain = (text: string) => ({ type: "plain_text", text });
const opt = (value: string, text: string) => ({ value, text: plain(text) });
const checkboxes = (options: ReturnType<typeof opt>[], on: Set<string>) => {
  const initial = options.filter((o) => on.has(o.value)); // 빈 배열을 보내면 Slack이 거절하므로 없으면 뺌
  return { type: "checkboxes", action_id: "v", options, ...(initial.length ? { initial_options: initial } : {}) };
};
const input = (block_id: string, title: string, element: unknown) => ({ type: "input", block_id, label: plain(title), element }); // optional 을 안 쓰면 필수 ("任意" 표시 없음)
const modal = (callback: string, s: ShiftState, title: string, blocks: unknown[]) => ({
  type: "modal", callback_id: callback, private_metadata: keyOf(s), title: plain(title), submit: plain("決定"), close: plain("キャンセル"), blocks,
});
const FIXED = "fixed", TBD = "tbd";
// 시간 고르기: 「時間を指定 / 時間未定」 + 시작·종료
function timeBlocks(title: string, tbdLabel: string, t: Time, tbd: boolean) {
  const options = [opt(FIXED, "下の時間で登録"), opt(TBD, tbdLabel)];
  const picker = (id: string, name: string, v: string) => ({ type: "section", block_id: id, text: { type: "mrkdwn", text: name }, accessory: { type: "timepicker", action_id: "v", initial_time: v } });
  return [input("mode", title, { type: "radio_buttons", action_id: "v", options, initial_option: options[tbd ? 1 : 0] }), picker("start", "開始", t?.start ?? "10:00"), picker("end", "終了", t?.end ?? "19:00")];
}

export const editModal = (s: ShiftState, today: string) => {
  const on = new Set(s.days.map((d) => d.date));
  return modal("shift_edit", s, `${month(s.ym)}の出勤日`, weeks(s.ym, today).flatMap((w, i) => [
    { type: "section", text: { type: "mrkdwn", text: `*${label(w[0])}〜${label(w[w.length - 1])}*` } },
    { type: "actions", block_id: `w${i}`, elements: [checkboxes(w.map((d) => opt(d, label(d) + (HOLIDAYS.has(d) ? " 祝" : ""))), on)] },
  ]));
};
export const baseModal = (s: ShiftState) => modal("shift_base", s, "基本の曜日と時間", [
  input("base", "普段出勤する曜日", checkboxes(WD.map((w, i) => opt(String(i + 1), `${w}曜日`)), new Set(s.baseWeekdays.map(String)))),
  ...timeBlocks("普段の時間", "日によって違う（時間未定で登録）", s.baseTime, s.baseWeekdays.length > 0 && !s.baseTime),
]);
export const timeModal = (s: ShiftState, today: string) => modal("shift_time", s, `${month(s.ym)}の出勤時間`, [
  input("days", "時間を変える日（複数選択できます）", { type: "multi_static_select", action_id: "v", placeholder: plain("日付を選ぶ"), options: s.days.filter((d) => d.date >= today).map((d) => opt(d.date, `${label(d.date)}　${timeLabel(d.time)}`)) }),
  ...timeBlocks("時間", "時間未定", s.baseTime, false),
]);

// 모달에서 체크·선택된 값 모으기
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function picked(view: any): string[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return Object.values(view?.state?.values ?? {}).flatMap((b: any) => (b?.v?.selected_options ?? []).map((o: any) => String(o.value)));
}
// 모달의 시간 → Time. 잘못된 입력이면 안내 문구를 돌려줌
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function pickedTime(view: any): { time: Time } | { error: string } {
  const v = view?.state?.values ?? {};
  if (v.mode?.v?.selected_option?.value === TBD) return { time: null };
  const start = String(v.start?.v?.selected_time ?? ""), end = String(v.end?.v?.selected_time ?? ""), ok = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!ok.test(start) || !ok.test(end)) return { error: "開始と終了の時間を選んでください。" };
  if (start >= end) return { error: "終了は開始より後の時間にしてください。" };
  return { time: { start, end } };
}

// 오늘 크론이 할 일. 20일을 놓쳐도 다음 날 이어서 보냄
export function cronPlan(today: string, startYm: string): { ym: string; send: boolean; remind: boolean } {
  const day = Number(today.slice(8)), ym = nextYm(today.slice(0, 7)), on = /^\d{4}-\d{2}$/.test(startYm) && ym >= startYm;
  return { ym, send: on && day >= 20, remind: on && day >= 25 };
}
