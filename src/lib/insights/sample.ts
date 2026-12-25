// 연습용 예시 데이터 (Supabase 키가 없을 때만). 화면 모양 확인용이며 실제 값이 아님
import { addDays } from "@/lib/ig/rules";
import type { Creator } from "@/lib/types";
import type { RawCreator, RawPost, StoryView } from "./calc";

export function sampleRaw(creators: Creator[], today: string): RawCreator[] {
  return creators.filter((c) => c.status === "active").map((c, n) => {
    let seed = n * 97 + 13;
    const rnd = (a: number, b: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(a + (seed / 2147483648) * (b - a + 1)); };
    const connected = n % 4 !== 2, lacking = n % 5 === 4;
    let f = c.followers || 12000;
    const followers = [], daily = [], posts: RawPost[] = [];
    for (let i = 1; i <= (lacking ? 4 : 230); i++) {
      const date = addDays(today, -i), d = rnd(-12, 40);
      if (i < 14 || (i > 19 && i <= 95)) followers.push({ date, followers: f }); // 6일치 비움 → 선이 끊기는지 확인
      f -= d;
      if (connected && i !== 180) daily.push({ date, follows: d + 15, unfollows: 15, views: n % 3 === 1 && i % 29 === 0 ? null : 9000 + ((i * 7919) % 9000) }); // 하루가 빠진 CC는 조회수가 월간 값(1~30일 기준)으로 나오는지 확인
      if (rnd(0, 2) === 0) {
        const reach = rnd(1500, 60000), pr = rnd(0, 3) === 0;
        posts.push({ id: `${c.id}-${i}`, kind: pr ? "pr" : "own", ...(!pr && i % 8 === 0 ? { tagged: true } : {}), brand: pr ? ["abib", "naming", "amuse"][rnd(0, 2)] : null, title: pr ? "브랜드 콘텐츠" : `데일리 메이크업 ${i}`, permalink: `https://www.instagram.com/reel/SAMPLE${n}_${i}/`, thumb: null, day: date,
          m: { captured_at: `${addDays(today, -1)}T00:00:00Z`, reach, views: Math.round(reach * 1.4), likes: Math.round(reach * 0.03), comments: rnd(0, 60), saved: i % 7 ? Math.round(reach * rnd(5, 30) / 1000) : null, shares: Math.round(reach * rnd(1, 12) / 1000), avg_watch_time: rnd(30, 120) / 10, skip_rate: rnd(250, 600) / 10 } });
      }
    }
    const ym = today.slice(0, 8) + "01", m1 = addDays(ym, -1).slice(0, 7), m2 = addDays(m1 + "-01", -1).slice(0, 7);
    const ages: [string, number][] = [["13–17", 6], ["18–24", 44], ["25–34", 33], ["35–44", 11], ["45+", 6]];
    return {
      id: c.id, code: c.code ?? null, name: c.name, handle: c.handle ?? null, dormant: !!c.dormant, contractState: c.contractState === "ended" ? "ended" : "active", contractEndedOn: c.contractEndedOn ?? null,
      connected, followers, daily, posts, contractStart: addDays(today, -115 + n * 5),
      months: [{ month: m1, reach: 182000, reach_followers: 41000, reach_non_followers: 141000, views: 410000, accounts_engaged: 9200, profile_links_taps: 130 }, { month: m2, reach: 150300, reach_followers: 45000, reach_non_followers: 105300, views: 388000, accounts_engaged: 8800, profile_links_taps: null }],
      audience: { female: 60 + rnd(0, 28), unknown: 55 + rnd(0, 15), ages, countries: [["JP", 91], ["KR", 3], ["TW", 2]], cities: [["Tokyo", 18], ["Osaka", 9]], date: `${m1}-28` },
      engaged: n % 2 ? null : { female: 82, unknown: 48, ages, date: `${m1}-28`, timeframe: "this_month" },
      stories: [0, 1, 2].map((i) => ({ id: `s${i}`, postedAt: `${addDays(today, -1 - i)}T0${3 + i}:20:00Z`, insufficient: i === 2, ...Object.fromEntries(["views", "reach", "shares", "profile_visits", "follows", "tap_forward", "tap_back", "tap_exit", "swipe_forward"].map((k, j) => [k, i === 2 ? null : [820, 760, 4, 31, null, 640, 22, 85, 40][j]])) }) as StoryView),
    };
  });
}
