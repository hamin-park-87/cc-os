// 대외 자료용 엑셀 내용 (요청서 ⑨-4). 순수 계산만 — 서버(/api/insights/export)와 테스트가 씀.
// 원칙: 금액·보수·계좌·연락처·본명은 다루지 않음 · 추정은 항상 「추정」으로 표시 · 값이 없으면 0이 아니라 빈칸
import { addDays, diffDays, followerPoints, pointAt, zeroRuns } from "@/lib/ig/rules";
import { TX } from "@/lib/i18n";
import { dedupePosts, isPr, postStats, type RawCreator, type RawPost } from "./calc";
import type { Closing } from "./closingRow";
import { accuracy, estimateFollowers } from "./estimate";

export type Cell = string | number | null;
export type Sheet = { name: string; columns: { header: string; width: number; fmt?: string }[]; rows: Cell[][] };
export type ExportInput = {
  raws: RawCreator[]; closings: Closing[]; from: string; to: string; today: string; lang?: "ko" | "ja";
  includeClients: boolean; clientOf?: Map<string, string>; // 게시물 id → 의뢰사
  hideNames?: string[]; // 의뢰사를 뺄 때 제목에서 가릴 브랜드·의뢰사 이름
};
const INT = "#,##0", PCT = '0.00"%"', DEC = "0.0";
const COMPANY = "의뢰사", MASK = "○○";
const HIDE = { few: "비교할 기록 부족 → 추정 숨김", error: "평균 오차나 첫 기록까지 오차 2% 초과 → 추정 숨김", swapped: "팔로우·언팔로우 뒤바뀜 의심 → 추정 숨김" };

/** 의뢰사·브랜드 이름을 가림 (긴 이름부터, 대소문자·전각 구분 없이) */
export function maskNames(text: string, names: string[]): string {
  let out = text.normalize("NFKC");
  for (const n of [...new Set(names.map((x) => x.normalize("NFKC").trim()))].filter((x) => x.length > 1).sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), MASK);
  return out;
}

export function buildSheets(o: ExportInput): Sheet[] {
  const t = (s: string) => (o.lang === "ja" ? TX[s] ?? s : s), col = (header: string, width = 12, fmt?: string) => ({ header: t(header), width, fmt });
  const label = (r: RawCreator) => `${r.code ? r.code + " " : ""}${r.name}${r.contractState === "ended" ? ` (${t("종료")})` : ""}`;
  const title = (s: string, pr: boolean) => (o.includeClients ? s : pr ? t("PR 게시물") : maskNames(s, o.hideNames ?? []));
  const sponsors = (p: RawPost) => [...new Set((p.cards ?? [p]).flatMap((c) => o.clientOf?.get(c.id) ?? c.brand ?? []))].join(", ") || null; // 한 게시물에 PR 카드가 여러 장이면 모두
  const basis: Cell[][] = [];
  const summary: Cell[][] = [], trend: Cell[][] = [], posts: Cell[][] = [];
  for (const r of o.raws) {
    const end = r.contractState === "ended" && r.contractEndedOn && r.contractEndedOn < o.to ? r.contractEndedOn : o.to; // 계약 종료일 뒤는 넣지 않음
    const pts = followerPoints(r.followers).filter((p) => p.date <= end), last = pointAt(pts, end), base = pointAt(pts, addDays(o.from, -1)) ?? pts.find((p) => p.date >= o.from);
    const ok = last && base && last.date > base.date, change = ok ? last.followers - base.followers : null;
    const list = dedupePosts(r.posts).filter((p): p is RawPost & { day: string } => !!p.day && p.day >= o.from && p.day <= end).sort((a, b) => (a.day < b.day ? -1 : 1)), st = postStats(list);
    summary.push([label(r), last?.followers ?? null, last?.date ?? null, change, ok ? Math.round((change! / base.followers) * 10000) / 100 : null, ok ? base.date : null, st.posts, st.reachMedian, st.saveRate, st.shareRate, st.watch, r.audience?.female ?? null, r.audience?.date ?? null]);
    const acc = accuracy(r.followers, r.daily), real = new Map(pts.map((p) => [p.date, p.followers]));
    const est = new Map((acc.hide ? [] : estimateFollowers(r.followers, r.daily, o.from)).map((p) => [p.date, p.followers]));
    let nEst = 0, none = 0;
    for (let i = 0; i <= diffDays(o.from, end); i++) {
      const d = addDays(o.from, i), a = real.get(d), e = est.get(d);
      if (a != null) trend.push([d, label(r), a, t("실제")]); else if (e != null) { nEst++; trend.push([d, label(r), e, t("추정")]); } else none++;
    }
    for (const p of list) {
      const s = postStats([p]), pr = isPr(p);
      posts.push([p.day, label(r), title(p.title, pr), pr ? "PR" : t("일반"), ...(o.includeClients ? [pr ? sponsors(p) : null] : []), p.permalink, p.m.reach ?? null, p.m.views ?? null, p.m.likes ?? null, p.m.comments ?? null, p.m.saved ?? null, p.m.shares ?? null, s.saveRate, s.shareRate, p.m.avg_watch_time ?? null, p.m.skip_rate ?? null, p.m.captured_at?.slice(0, 10) ?? null]);
    }
    const runs = zeroRuns(r.daily).filter(([a, b]) => a <= end && b >= o.from);
    basis.push([label(r), `${t("첫 실제 팔로워 기록")}: ${followerPoints(r.followers)[0]?.date ?? t("없음")} / ${t("추정한 날")}: ${nEst} / ${t("기록이 없는 날")}: ${none}`]);
    if (acc.avgErr != null) basis.push([label(r), `${t("추정 정확도")}: ${t("평균 오차")} ${acc.avgErr}% / ${t("첫 기록까지 오차")} ${acc.firstErr}% (${acc.from}~${acc.to}, ${acc.compared}${t("일")})`]);
    if (acc.hide) basis.push([label(r), t(HIDE[acc.hide])]);
    for (const [a, b] of runs) basis.push([label(r), `${t("확인 필요")}: ${a}~${b} · ${t("모든 값이 0인 날이 7일 이상 이어져 계산에서 뺐어요.")}`]);
    if (!r.connected) basis.push([label(r), t("인스타 연동이 끊겨 있음. 연동돼 있던 동안 받은 값만 들어 있음")]);
  }
  const byId = new Map(o.raws.map((r) => [r.id, r]));
  const monthly = o.closings.filter((c) => byId.has(c.creator_id) && c.month >= o.from.slice(0, 7) && c.month <= o.to.slice(0, 7)).sort((a, b) => (a.month + a.creator_id < b.month + b.creator_id ? -1 : 1)).map((c): Cell[] => {
    const top = [0, 1, 2].map((i) => c.top_posts[i]).map((p) => (p ? `${title(p.title, p.pr)} (${t("도달")} ${p.reach.toLocaleString("en-US")})` : null));
    return [c.month, label(byId.get(c.creator_id)!), c.followers_start, c.followers_start_est, c.followers_end, c.followers_end_est, c.followers_change, c.follows, c.unfollows, c.posts, c.reach, c.reach_days, c.views, c.views_days, c.accounts_engaged, c.save_rate, c.share_rate, c.female_pct, ...top, c.retro ? t("소급") : null, c.needs_check ? t("확인 필요") : null];
  });
  const notes = [
    ["기간", `${o.from} ~ ${o.to}`], ["만든 날", o.today],
    ["팔로워", "「실제」는 그날 인스타에서 받은 값이에요. 「추정」은 실제 기록에서 그날의 팔로우 수와 언팔로우 수의 차이를 하루씩 거꾸로 뺀 값이라 실제와 다를 수 있어요."],
    ["추정하지 않는 경우", "일별 지표가 빠진 날보다 앞의 날짜, 그리고 실제 기록과 비교한 평균 오차나 첫 기록까지 오차가 2%를 넘는 CC는 추정하지 않아요. 첫 기록까지 오차는 가장 최근 기록에서 첫 실제 기록까지 거꾸로 계산했을 때의 차이예요."],
    ["기간 증감", "실제 기록끼리만 비교해요. 시작일 전날의 기록이 없으면 기간 안의 가장 이른 실제 기록과 비교하고, 그 날짜를 「증감 비교일」에 적었어요."],
    ["도달 중앙값", "게시물별 도달을 순서대로 놓았을 때 가운데 값이에요."], ["저장률·공유율", "저장(공유) 합계 ÷ 도달 합계. 도달이 없는 게시물은 빼고 계산해요."], ["평균 시청 시간", "조회수로 가중 평균한 값이에요 (초)."],
    ["게시물 지표", "「지표를 잰 날」까지 쌓인 값이에요. 오래된 게시물일수록 더 오래 쌓였어요."], ["여성 비율", "성별이 확인된 팔로워 기준이에요. 과거 시점의 값은 인스타가 주지 않아요."],
    ["종류", "「PR」은 의뢰를 받아 올린 게시물과, 글에 #PR·#ad·#광고가 있는 게시물이에요."],
    ["월별 조회수", "그 달 모든 날의 조회수가 있으면 하루씩 더한 값이에요. 하루라도 없으면 인스타가 주는 월간 값(최대 30일치)이에요."],
    ["월별 도달·반응한 계정 수", "같은 사람을 한 번만 센 값이라 날짜별로 더할 수 없어요. 그래서 인스타가 주는 월간 값(최대 30일치)을 그대로 넣었어요."],
    ["집계 일수", "값에 들어간 날 수예요. 그 달의 날 수보다 적으면 1일부터 그 날 수만큼의 값이에요. 31일인 달의 월간 값은 1~30일, 계약이 달 중간에 끝난 CC는 종료일까지예요. 반응한 계정 수는 도달과 같은 날 수예요."],
    ["월별 팔로우·언팔로우", "그 달 모든 날의 값을 더한 수예요. 하루라도 값이 없으면 비워 두었어요."],
    ["소급", "그 달이 끝난 직후가 아니라 나중에 모아서 만든 기록이에요."], ["빈칸", "인스타가 값을 주지 않았거나 연동 전이라 받지 못한 값이에요. 0이라는 뜻이 아니에요."],
    ...(o.includeClients ? [] : [["의뢰사 이름", "의뢰사·브랜드 이름은 뺐어요. PR 게시물의 제목은 「PR 게시물」로 바꾸고, 일반 게시물 제목의 이름은 ○○로 가렸어요."]]),
  ].map(([a, b]): Cell[] => [t(a), t(b)]);
  const rate = (h: string) => col(h, 10, PCT), int = (h: string, w = 11) => col(h, w, INT);
  return [
    { name: t("요약"), columns: [col("CC", 22), int("팔로워"), col("팔로워 기준일"), int("기간 증감"), rate("증감률"), col("증감 비교일"), int("투고 수", 9), int("도달 중앙값"), rate("저장률"), rate("공유율"), col("평균 시청 시간", 13, DEC), col("여성 비율", 10, '0"%"'), col("여성 비율 기준일", 15)], rows: summary },
    { name: t("팔로워 추이"), columns: [col("날짜"), col("CC", 22), int("팔로워"), col("실제/추정", 11)], rows: trend },
    { name: t("월별"), columns: [col("월", 10), col("CC", 22), int("시작 팔로워 (실제)", 17), int("시작 팔로워 (추정)", 17), int("끝 팔로워 (실제)", 17), int("끝 팔로워 (추정)", 17), int("증감 (실제)", 12), int("팔로우", 9), int("언팔로우", 9), int("투고 수", 9), int("도달"), int("도달 집계 일수", 14), int("조회수"), int("조회수 집계 일수", 15), int("반응한 계정 수", 14), rate("저장률"), rate("공유율"), col("여성 비율", 10, '0"%"'), col("상위 게시물 1", 34), col("상위 게시물 2", 34), col("상위 게시물 3", 34), col("소급", 8), col("확인 필요", 10)], rows: monthly },
    { name: t("게시물"), columns: [col("투고일"), col("CC", 22), col("제목", 40), col("종류", 8), ...(o.includeClients ? [col(COMPANY, 18)] : []), col("링크", 44), int("도달"), int("조회수"), int("좋아요"), int("댓글"), int("저장"), int("공유"), rate("저장률"), rate("공유율"), col("평균 시청 시간", 13, DEC), col("스킵률", 9, '0.0"%"'), col("지표를 잰 날", 13)], rows: posts },
    { name: t("기준"), columns: [col("항목", 24), col("설명", 110)], rows: [...notes, ...basis] },
  ];
}
