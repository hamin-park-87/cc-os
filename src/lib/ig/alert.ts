import type { SupabaseClient } from "@supabase/supabase-js";
import { isContractEnded } from "@/lib/creatorState";
import { slackPost } from "@/lib/notify";
import { jstDay } from "./rules";

// 연동 끊김 알림 (요청서 ⑩-B-3). 매일 아침 한 번 확인해서 「새로 생긴 일」만 슬랙에 글 하나로 보냄.
//  - 보낸 일은 실행 기록(ig_collect_runs, job = alert)의 log.open 에 적어 두고, 풀릴 때까지 다시 보내지 않음
//  - 글에는 CC 이름과 할 일만. 토큰과 오류 원문은 글·기록·응답 어디에도 넣지 않음
const CHANNEL = "C0C84LC8127"; // #04_cc_os_개발

const TEXT = {
  lost: ["인스타 연동이 끊김", "CC에게 다시 연동해 달라고 해 주세요. 연결 링크는 「연동 상태」 화면에서 복사할 수 있어요."],
  failing: ["인스타 수집 오류가 3일 이상 이어짐", "「연동 상태」 화면에서 마지막 오류를 확인해 주세요. 계속되면 CC에게 다시 연동해 달라고 해 주세요."],
  daily: ["오늘 새벽 매일 수집이 돌지 않았거나 끝나지 않음", "Vercel에서 /api/ig/cron 실행 기록을 확인해 주세요."],
  closings: ["월 마감을 저장하지 못함", "월 마감 저장 권한과 실행 기록(ig_collect_runs 의 archive)을 확인해 주세요."],
} as const;
type Kind = keyof typeof TEXT;
const KINDS = Object.keys(TEXT) as Kind[];
type Item = { kind: Kind; key: string; name?: string };
type Found = Record<Kind, Item[] | null>; // null = 오늘은 알 수 없음 → 전에 보낸 기록을 그대로 둠

/** 끊김·3일 연속 오류. 연동한 시각까지 묶어서 구분 → 다시 연동한 뒤 또 끊기면 새 일 */
async function connections(admin: SupabaseClient): Promise<Pick<Found, "lost" | "failing">> {
  const [al, cr, ig] = await Promise.all([admin.rpc("ccos_ig_alerts"), admin.from("creators").select("id, code, name, contract_state"), admin.from("ig_accounts").select("creator_id, linked_at")]);
  if (al.error || cr.error || ig.error) return { lost: null, failing: null };
  const who = new Map((cr.data ?? []).map((c) => [`${c.code}|${c.name}`, c])), linked = new Map((ig.data ?? []).map((a) => [a.creator_id, a.linked_at]));
  const pick = (label: string, kind: Kind) => ((al.data ?? []) as { kind: string; cc: string | null; name: string }[]).filter((a) => a.kind === label).flatMap((a): Item[] => {
    const c = who.get(`${a.cc}|${a.name}`);
    if (c && isContractEnded({ contractState: c.contract_state })) return [];
    return [{ kind, key: `${kind}|${c?.id ?? a.name}|${linked.get(c?.id) ?? ""}`, name: [a.cc, a.name].filter(Boolean).join(" ") }];
  });
  return { lost: pick("끊김", "lost"), failing: pick("3일 연속 오류", "failing") };
}

type Run = { id: number; job: string; started_at: string; finished_at: string | null; log: { open?: string[]; closings?: { error?: string; ready?: boolean } } | null };
/** 오늘 새벽 작업: 매일 수집이 끝났는지, 월 마감 저장이 실패했는지. 저장을 해 보지 못한 날은 알 수 없음 */
function jobs(runs: Run[]): Pick<Found, "daily" | "closings"> {
  const cl = runs.filter((r) => r.job === "archive").at(-1)?.log?.closings;
  return {
    daily: runs.some((r) => r.job === "daily" && r.finished_at) ? [] : [{ kind: "daily", key: "daily" }],
    closings: cl?.error ? [{ kind: "closings", key: "closings" }] : cl?.ready ? [] : null,
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const message = (items: Item[], day: string) => [`🔔 *인스타 수집 확인이 필요해요* (${+day.slice(5, 7)}/${+day.slice(8, 10)})`, ...KINDS.flatMap((k) => {
  const list = items.filter((i) => i.kind === k), names = list.flatMap((i) => i.name ?? []).sort().map(esc).join(", ");
  return list.length ? [`*${TEXT[k][0]}*${names && `: ${names}`}\n→ ${TEXT[k][1]}`] : [];
})].join("\n\n");

export async function alertJob(admin: SupabaseClient, now = Date.now()): Promise<{ sent: number; open?: number; error?: string }> {
  const table = () => admin.from("ig_collect_runs"), day = jstDay(new Date(now).toISOString())!;
  const mine = await table().insert({ job: "alert", started_at: new Date(now).toISOString() }).select("id").single();
  if (mine.error) return { sent: 0, error: "실행 기록을 남기지 못해 보내지 않음" }; // 기록이 없으면 같은 알림이 매일 나감
  const save = (log: Record<string, unknown>) => table().update({ finished_at: new Date().toISOString(), log }).eq("id", mine.data.id);
  const [today, past, conn] = await Promise.all([
    table().select("id, job, started_at, finished_at, log").in("job", ["daily", "archive"]).gte("started_at", new Date(`${day}T00:00:00+09:00`).toISOString()).order("started_at"),
    table().select("id, started_at, finished_at, log").eq("job", "alert").order("id", { ascending: false }).limit(30),
    connections(admin),
  ]);
  if (today.error || past.error) return { sent: 0, error: "실행 기록을 읽지 못해 보내지 않음" };
  const before = past.data as Run[];
  if (before.some((r) => r.id < mine.data.id && !r.finished_at && now - Date.parse(r.started_at) < 5 * 60_000)) { await save({ skipped: "다른 실행이 진행 중" }); return { sent: 0 }; } // 동시에 두 번 불림
  const known = before.find((r) => Array.isArray(r.log?.open))?.log?.open ?? [];
  const found: Found = { ...conn, ...jobs(today.data as Run[]) }, items = KINDS.flatMap((k) => found[k] ?? []);
  const fresh = items.filter((i) => !known.includes(i.key)), still = known.filter((key) => found[key.split("|")[0] as Kind] === null || items.some((i) => i.key === key));
  const error = conn.lost === null ? "연동 상태를 읽지 못함" : undefined, open = [...still, ...fresh.map((i) => i.key)];
  // 보내기 전에 먼저 「보냄」으로 적음 → 보낸 뒤 기록에 실패해서 다음 날 또 보내는 일이 없음. 슬랙에 올리지 못했으면 고쳐 적고 다음 날 다시
  if ((await save({ open, sent: fresh.length, error })).error) return { sent: 0, error: "실행 기록을 남기지 못해 보내지 않음" };
  if (fresh.length && !(await slackPost(CHANNEL, message(fresh, day)))) {
    const e = "슬랙에 올리지 못함"; await save({ open: still, sent: 0, error: e }); return { sent: 0, open: still.length, error: e };
  }
  return { sent: fresh.length, open: open.length, error };
}
