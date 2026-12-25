import type { SupabaseClient } from "@supabase/supabase-js";
import { isContractEnded } from "@/lib/creatorState";
import { slackPost } from "@/lib/notify";
import { CONNECTED } from "./collect";
import { addDays, jstDay } from "./rules";

// 연동 끊김 알림 (요청서 ⑩-B-3·B-5). 매일 아침 한 번 확인해서 「새로 생긴 일」만 슬랙에 글 하나로 보냄.
//  - 보낸 일은 실행 기록(ig_collect_runs, job = alert)의 log.open 에 적어 두고, 풀릴 때까지 다시 보내지 않음
//  - 글에는 CC 이름과 할 일만. 토큰과 오류 원문은 글·기록·응답 어디에도 넣지 않음
const CHANNEL = "C0C84LC8127"; // #04_cc_os_개발

const TEXT = {
  lost: ["인스타 연동이 끊김", "CC에게 다시 연동해 달라고 해 주세요. 연결 링크는 「연동 상태」 화면에서 복사할 수 있어요."],
  failing: ["인스타 수집 오류가 3일 이상 이어짐", "「연동 상태」 화면에서 마지막 오류를 확인해 주세요. 오류가 없는 CC는 3일째 값이 들어오지 않은 것이니, 인스타가 프로 계정(비즈니스·크리에이터)인지 확인해 주세요. 계속되면 CC에게 다시 연동해 달라고 해 주세요."],
  daily: ["오늘 새벽 매일 수집이 돌지 않았거나 끝나지 않음", "Vercel에서 /api/ig/cron 실행 기록을 확인해 주세요."],
  closings: ["월 마감을 저장하지 못함", "월 마감 저장 권한과 실행 기록(ig_collect_runs 의 archive)을 확인해 주세요."],
} as const;
type Kind = keyof typeof TEXT;
const KINDS = Object.keys(TEXT) as Kind[];
type Item = { kind: Kind; key: string; name?: string };
type Found = Record<Kind, Item[] | null>; // null = 오늘은 알 수 없음 → 전에 보낸 기록을 그대로 둠

const QUIET_DAYS = 3;
/** 끊김·3일 연속 오류. 연동한 시각까지 묶어서 구분 → 다시 연동한 뒤 또 끊기면 새 일.
 *  quiet: 연동은 살아 있는데 최근 3일의 일별 조회수가 하나도 없는 CC. 오류 횟수만 보면 놓치는 경우가 있음 — 03:00 연결 확인이 성공하면 횟수가 0으로 돌아가고, 인사이트만 막히면 오류로 기록되지 않음 */
async function connections(admin: SupabaseClient, day: string, now: number): Promise<Pick<Found, "lost" | "failing"> & { quiet: Item[] | null }> {
  const [al, cr, ig, got] = await Promise.all([
    admin.rpc("ccos_ig_alerts"), admin.from("creators").select("id, code, name, contract_state"), admin.from("ig_accounts").select("creator_id, status, linked_at"),
    admin.from("creator_daily_metrics").select("creator_id").gte("date", addDays(day, -QUIET_DAYS)).lte("date", addDays(day, -1)).not("views", "is", null),
  ]);
  if (al.error || cr.error || ig.error) return { lost: null, failing: null, quiet: null };
  const creators = cr.data ?? [], accts = ig.data ?? [], linked = new Map(accts.map((a) => [a.creator_id, a.linked_at]));
  const item = (kind: Kind, cc: string | null, name: string, c?: (typeof creators)[number]): Item[] => (c && isContractEnded({ contractState: c.contract_state }) ? []
    : [{ kind, key: `${kind}|${c?.id ?? name}|${linked.get(c?.id) ?? ""}`, name: [cc, name].filter(Boolean).join(" ") }]);
  const pick = (label: string, kind: Kind) => ((al.data ?? []) as { kind: string; cc: string | null; name: string }[]).filter((a) => a.kind === label).flatMap((a) => item(kind, a.cc, a.name, creators.find((c) => c.code === a.cc && c.name === a.name)));
  const has = new Set((got.data ?? []).map((r) => r.creator_id)), isNew = (at: string) => Date.parse(at) > now - QUIET_DAYS * 86_400_000; // 연동한 지 3일이 안 됨
  const quiet = accts.filter((a) => CONNECTED.includes(a.status) && !isNew(a.linked_at) && !has.has(a.creator_id)).flatMap((a) => { const c = creators.find((x) => x.id === a.creator_id); return c ? item("failing", c.code, c.name, c) : []; });
  return { lost: pick("끊김", "lost"), failing: pick("3일 연속 오류", "failing"), quiet: got.error ? null : quiet };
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
    connections(admin, day, now),
  ]);
  if (today.error || past.error) return { sent: 0, error: "실행 기록을 읽지 못해 보내지 않음" };
  const before = past.data as Run[];
  if (before.some((r) => r.id < mine.data.id && !r.finished_at && now - Date.parse(r.started_at) < 5 * 60_000)) { await save({ skipped: "다른 실행이 진행 중" }); return { sent: 0 }; } // 동시에 두 번 불림
  const known = before.find((r) => Array.isArray(r.log?.open))?.log?.open ?? [];
  const job = jobs(today.data as Run[]), quiet = job.daily?.length ? null : conn.quiet; // 매일 수집이 끝나지 않은 날은 값이 왜 없는지 알 수 없음
  const failing = conn.failing && [...conn.failing, ...(quiet ?? []).filter((q) => !conn.failing!.some((f) => f.key === q.key))]; // 두 조건에 모두 걸려도 한 번만
  const found: Found = { lost: conn.lost, failing, ...job }, items = KINDS.flatMap((k) => found[k] ?? []);
  const unsure = (k: Kind) => found[k] === null || (k === "failing" && quiet === null); // 오늘은 풀렸는지 알 수 없음
  const fresh = items.filter((i) => !known.includes(i.key)), still = known.filter((key) => unsure(key.split("|")[0] as Kind) || items.some((i) => i.key === key));
  const error = conn.lost === null ? "연동 상태를 읽지 못함" : conn.quiet === null ? "일별 값을 읽지 못함" : undefined, open = [...still, ...fresh.map((i) => i.key)];
  // 보내기 전에 먼저 「보냄」으로 적음 → 보낸 뒤 기록에 실패해서 다음 날 또 보내는 일이 없음. 슬랙에 올리지 못했으면 고쳐 적고 다음 날 다시
  if ((await save({ open, sent: fresh.length, error })).error) return { sent: 0, error: "실행 기록을 남기지 못해 보내지 않음" };
  if (fresh.length && !(await slackPost(CHANNEL, message(fresh, day)))) {
    const e = "슬랙에 올리지 못함"; await save({ open: still, sent: 0, error: e }); return { sent: 0, open: still.length, error: e };
  }
  return { sent: fresh.length, open: open.length, error };
}
