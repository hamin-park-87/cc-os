// 월 마감 한 줄 계산 (요청서 ⑨-3, ⑩-A). 순수 계산만 — 마감 저장(closing.ts)과 「월별 이력」(monthly.ts)이 같은 함수를 씀
import { addDays, followerPoints, zeroRuns } from "@/lib/ig/rules";
import { dedupePosts, isPr, lastDayOf, monthFigures, postStats, type MonthFigures, type RawCreator } from "./calc";
import { accuracy, estimateFollowers, followersOn } from "./estimate";

export const CLOSING_SINCE = "2026-06";
export type TopPost = { title: string; permalink: string | null; day: string; pr: boolean; reach: number; views: number | null };
export type Closing = MonthFigures & {
  creator_id: string; month: string; followers_start: number | null; followers_start_date: string | null; followers_end: number | null; followers_end_date: string | null; followers_change: number | null;
  followers_start_est: number | null; followers_end_est: number | null; posts: number; save_rate: number | null; share_rate: number | null;
  top_posts: TopPost[]; female_pct: number | null; female_date: string | null; needs_check: boolean; retro: boolean;
};

/** 한 줄 계산. 저장할 내용이 하나도 없으면 null. 팔로워 추정은 _est 칸에만 넣음. cut: 아직 끝나지 않은 달은 이날까지만 (마감 저장에는 쓰지 않음) */
export function buildClosing(raw: RawCreator, month: string, audience: { date: string; female: number | null }[], retro: boolean, cut?: string): Closing | null {
  const first = month + "-01", before = addDays(first, -1), end = lastDayOf(raw, month, cut);
  if (!end) return null; // 이 달 전에 계약이 끝남
  const est = accuracy(raw.followers, raw.daily).hide ? new Map<string, number>() : new Map(estimateFollowers(raw.followers, raw.daily, before).map((p) => [p.date, p.followers]));
  const pts = followerPoints(raw.followers), from = followersOn(pts, est, before), to = followersOn(pts, est, end), s = from.real, e = to.real, ok = s && e && e.date > s.date;
  const posts = dedupePosts(raw.posts).filter((p) => p.day && p.day >= first && p.day <= end), st = postStats(posts), f = monthFigures(raw, month, cut);
  const aud = audience.filter((a) => a.female != null && a.date >= first && a.date <= addDays(end, 3)).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  const row: Closing = {
    creator_id: raw.id, month, followers_start: s?.followers ?? null, followers_start_date: s?.date ?? null, followers_end: e?.followers ?? null, followers_end_date: e?.date ?? null, followers_change: ok ? e.followers - s.followers : null,
    followers_start_est: from.est, followers_end_est: to.est,
    posts: posts.length, ...f, save_rate: st.saveRate, share_rate: st.shareRate,
    top_posts: posts.filter((p) => p.m.reach != null).sort((a, b) => b.m.reach! - a.m.reach!).slice(0, 3).map((p) => ({ title: p.title, permalink: p.permalink, day: p.day!, pr: isPr(p), reach: p.m.reach!, views: p.m.views ?? null })),
    female_pct: aud?.female ?? null, female_date: aud?.date ?? null, needs_check: zeroRuns(raw.daily).some(([a, b]) => a <= end && b >= first), retro,
  };
  return s || e || row.followers_start_est != null || row.followers_end_est != null || posts.length || Object.values(f).some((x) => x != null) ? row : null;
}
