import type { SupabaseClient } from "@supabase/supabase-js";
import { mergeLatest, type LatestMetric } from "@/lib/ig/rules";

const COLS = "content_id, captured_at, views, reach, likes, comments, saved, shares, avg_watch_time";

/** 게시물별 최신 지표 (항목마다 값이 있는 가장 최근 값, 없으면 빈 값). DB 함수가 없으면(SQL 실행 전) 직접 읽어서 계산 */
export async function latestMetrics(admin: SupabaseClient, ids: string[]): Promise<Map<string, LatestMetric>> {
  const out = new Map<string, LatestMetric>();
  if (!ids.length) return out;
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 500) chunks.push(ids.slice(i, i + 500));
  const viaRpc = await Promise.all(chunks.map((c) => admin.rpc("ccos_latest_metrics", { p_ids: c })));
  if (viaRpc.every((r) => !r.error)) {
    for (const r of viaRpc) for (const [k, v] of mergeLatest(r.data ?? [])) out.set(k, v);
    return out;
  }
  // skip_rate 칸은 v3 SQL 이후에만 있음 → 확인 후 포함
  const cols = (await admin.from("content_metric_snapshots").select("skip_rate").limit(1)).error ? COLS : COLS + ", skip_rate";
  const small: string[][] = [];
  for (let i = 0; i < ids.length; i += 50) small.push(ids.slice(i, i + 50));
  const read = async (c: string[]) => {
    const rows: Record<string, unknown>[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from("content_metric_snapshots").select(cols).in("content_id", c).order("id").range(from, from + 999);
      if (error) throw new Error(error.message);
      rows.push(...((data ?? []) as unknown as Record<string, unknown>[]));
      if ((data ?? []).length < 1000) break;
    }
    for (const [k, v] of mergeLatest(rows)) out.set(k, v);
  };
  for (let i = 0; i < small.length; i += 6) await Promise.all(small.slice(i, i + 6).map(read)); // 한 번에 6묶음씩
  return out;
}
