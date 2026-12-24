import type { SupabaseClient } from "@supabase/supabase-js";
import { igGet, IgApiError } from "@/lib/ingest/meta";
import { CONNECTED, endedCreators, loadAccounts, oldestFirst, patchAcct, type Acct } from "./collect";
import { classifyError, errText } from "./health";
import { breakdownMap, isMetricError } from "./insights";
import { isoTime, scrubTokens } from "./rules";

// 스토리 수집 (6시간마다, 매일 04시 수집과 별도). 스토리는 24시간만 조회되므로 같은 스토리 줄을 계속 갱신.
// - 숫자만 저장: 이미지·영상·답장 수는 저장하지 않음
// - 시청자 5명 미만이면 인스타가 오류(#10)를 줌 → 실패가 아니라 「데이터 부족」
// - 공식 문서에 이 로그인 방식의 스토리 목록 안내가 뚜렷하지 않음 → 안 되면 story_error 에 사유만 남기고,
//   연결 상태(status)는 절대 바꾸지 않음 (CC에게 재연결을 요구하지 않음)

const METRICS = ["views", "reach", "shares", "profile_visits", "follows"];
const NAV: Record<string, string> = { TAP_FORWARD: "tap_forward", TAP_BACK: "tap_back", TAP_EXIT: "tap_exit", SWIPE_FORWARD: "swipe_forward" };
const tooFew = (e: unknown) => e instanceof IgApiError && e.code === 10 && /not enough viewers/i.test(e.message);

/** 스토리 1개의 숫자. 시청자가 부족하면 null */
async function storyMetrics(token: string, id: string, errors: Set<string>): Promise<Record<string, number> | null> {
  const out: Record<string, number> = {};
  const get = async (metric: string, extra: Record<string, string> = {}) => (await igGet(`${id}/insights`, { metric, access_token: token, ...extra })).data ?? [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = (rows: any[]) => { for (const r of rows) { const v = r.values?.[0]?.value ?? r.total_value?.value; if (typeof v === "number") out[r.name] = v; } };
  const soft = async (metric: string, fn: () => Promise<void>) => { try { await fn(); } catch (e) { if (!isMetricError(e)) throw e; errors.add(`${metric}: ${scrubTokens((e as Error).message)}`); } };
  try {
    try { read(await get(METRICS.join(","))); }
    catch (e) { if (!isMetricError(e)) throw e; for (const m of METRICS) await soft(m, async () => read(await get(m))); } // 안 되는 지표만 빼고
    await soft("navigation", async () => {
      const b = breakdownMap((await get("navigation", { breakdown: "story_navigation_action_type" }))[0]);
      for (const [k, col] of Object.entries(NAV)) if (b[k] != null) out[col] = b[k];
    });
  } catch (e) { if (tooFew(e)) return null; throw e; }
  return out;
}

async function collectStories(admin: SupabaseClient, a: Acct, deadline: number) {
  const list = (await igGet(`${a.ig_user_id || "me"}/stories`, { fields: "id,timestamp", access_token: a.token })).data ?? [];
  const errors = new Set<string>();
  let saved = 0, few = 0, complete = true;
  for (const s of list as { id: string; timestamp?: string }[]) {
    if (Date.now() > deadline) { complete = false; break; }
    const m = await storyMetrics(a.token, String(s.id), errors);
    const row = { creator_id: a.creator_id, story_id: String(s.id), posted_at: isoTime(s.timestamp), captured_at: new Date().toISOString() };
    if (m && !Object.keys(m).length) continue; // 받은 값이 없으면 저장하지 않음
    const { error } = m
      ? await admin.from("ig_story_metrics").upsert({ ...row, ...m, insufficient: false }, { onConflict: "creator_id,story_id" })
      : await admin.from("ig_story_metrics").upsert({ ...row, insufficient: true }, { onConflict: "creator_id,story_id", ignoreDuplicates: true }); // 이미 받은 값은 지우지 않음
    if (error) { errors.add(`스토리 저장: ${error.message}`); complete = false; } else if (m) saved++; else few++;
  }
  return { stories: list.length, saved, few, complete, errors: [...errors] };
}

export async function runStories(admin: SupabaseClient, deadline: number) {
  const startedAt = new Date().toISOString();
  const { accts, v4Ready } = await loadAccounts(admin);
  if (!v4Ready) return { v4Ready }; // SQL 실행 전
  const ended = await endedCreators(admin);
  const list = oldestFirst(accts.filter((a) => CONNECTED.includes(a.status) && a.token && !ended.has(a.creator_id)), "last_story_at");
  const results: Record<string, unknown>[] = [];
  let left = 0, stop = false;
  for (const a of list) {
    if (stop || Date.now() > deadline) { left++; continue; }
    try {
      const r = await collectStories(admin, a, deadline);
      results.push({ creatorId: a.creator_id, ...r });
      await patchAcct(admin, a.creator_id, { ...(r.complete ? { last_story_at: new Date().toISOString() } : {}), story_error: null });
    } catch (e) {
      const kind = classifyError(e);
      results.push({ creatorId: a.creator_id, error: errText(kind, e) });
      if (kind === "rate_limit") stop = true;
      else await patchAcct(admin, a.creator_id, { story_error: errText(kind, e) });
    }
  }
  const log = { v4Ready, accounts: list.length, left, results };
  const w = await admin.from("ig_collect_runs").insert({ job: "stories", started_at: startedAt, finished_at: new Date().toISOString(), log });
  if (w.error) console.error("[스토리 수집] 실행 기록", w.error.message);
  return log;
}
