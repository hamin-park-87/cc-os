// 출근봇 — 날짜 계산과 Slack 메시지 모양. 다른 파일을 import 하지 않음(테스트에서 바로 불러 쓰기 위해)

export type ShiftState = { creatorId: string; slackUserId: string; ym: string; status: "pending" | "confirmed"; baseWeekdays: number[]; dates: string[] };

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

export function message(s: ShiftState): { text: string; blocks: unknown[] } {
  const k = keyOf(s), who = `<@${s.slackUserId}>`, list = s.dates.length ? s.dates.map(label).join("、") : "出勤なし";
  let body: string, buttons: unknown[];
  if (s.status === "confirmed") {
    body = `✅ ${who} ${month(s.ym)}の出勤予定（確定・${s.dates.length}日）\n${list}`;
    buttons = [btn("shift_edit", "変更する", k)];
  } else if (!s.baseWeekdays.length && !s.dates.length) {
    body = `${who} ${month(s.ym)}の出勤予定を登録します。\nまず、普段出勤する曜日を選んでください（次の月からは自動で提案します）。`;
    buttons = [btn("shift_base", "曜日を選ぶ", k, true), btn("shift_edit", "日付で選ぶ", k)];
  } else {
    body = `${who} ${month(s.ym)}の出勤予定です（${s.dates.length}日）\n${list}\n25日までに確認をお願いします。`;
    buttons = [btn("shift_ok", "このままでOK", k, true), btn("shift_edit", "変更する", k), btn("shift_base", "曜日から選び直す", k)];
  }
  return { text: body, blocks: [{ type: "section", text: { type: "mrkdwn", text: body } }, { type: "actions", elements: buttons }] };
}

const opt = (value: string, text: string) => ({ value, text: { type: "plain_text", text } });
const checks = (id: string, title: string, options: ReturnType<typeof opt>[], on: Set<string>) => {
  const initial = options.filter((o) => on.has(o.value)); // 빈 배열을 보내면 Slack이 거절하므로 없으면 뺌
  return { type: "input", block_id: id, optional: true, label: { type: "plain_text", text: title }, element: { type: "checkboxes", action_id: "v", options, ...(initial.length ? { initial_options: initial } : {}) } };
};
const modal = (callback: string, s: ShiftState, title: string, blocks: unknown[]) => ({
  type: "modal", callback_id: callback, private_metadata: keyOf(s), title: { type: "plain_text", text: title },
  submit: { type: "plain_text", text: "決定" }, close: { type: "plain_text", text: "キャンセル" }, blocks,
});
export const editModal = (s: ShiftState, today: string) => modal("shift_edit", s, `${month(s.ym)}の出勤日`,
  weeks(s.ym, today).map((w, i) => checks(`w${i}`, `${label(w[0])}〜${label(w[w.length - 1])}`, w.map((d) => opt(d, label(d) + (HOLIDAYS.has(d) ? " 祝" : ""))), new Set(s.dates))));
export const baseModal = (s: ShiftState) => modal("shift_base", s, "基本の出勤曜日",
  [checks("base", "普段出勤する曜日", WD.map((w, i) => opt(String(i + 1), `${w}曜日`)), new Set(s.baseWeekdays.map(String)))]);

// 모달에서 체크된 값 모으기
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function picked(view: any): string[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return Object.values(view?.state?.values ?? {}).flatMap((b: any) => (b?.v?.selected_options ?? []).map((o: any) => String(o.value)));
}

// 오늘 크론이 할 일. 20일을 놓쳐도 다음 날 이어서 보냄
export function cronPlan(today: string, startYm: string): { ym: string; send: boolean; remind: boolean } {
  const day = Number(today.slice(8)), ym = nextYm(today.slice(0, 7)), on = /^\d{4}-\d{2}$/.test(startYm) && ym >= startYm;
  return { ym, send: on && day >= 20, remind: on && day >= 25 };
}
