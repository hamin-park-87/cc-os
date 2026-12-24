import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { sendSlack, sendEmail, slackPost } from "@/lib/notify";
import { MASTER_EMAIL } from "@/lib/roles";
import {
  buildPlan, ccItems, readAll, creatorEmailHtml, jstDate, jstWeekday, uploadOf, POSTED_RANGE,
  renderCalendar, renderCleanup, renderCreatorChannel, renderDeals, isInactive,
  type RAssignment, type RBrand, type RContent, type RCreator, type RDeal, type ROwnPost,
} from "@/lib/reminders";

const PR_CHANNEL = process.env.PR_SLACK_CHANNEL || "C0BT56NHA5D"; // #cc_pr_gmail (팀)
const CREATOR_CHANNEL = process.env.CREATOR_SLACK_CHANNEL || "C0B2VEM6SAF"; // #05_cc (크리에이터 참여)

export const maxDuration = 60;

// 마감 임박/지연 리마인드 — 매주 월요일 09:00(JST) (vercel.json).
//   📅 #cc_pr_gmail: 콘텐츠 카드 / 📣 #cc_pr_gmail: PR 안건 / 🧹 #cc_pr_gmail: 정리 필요
//   🌱 #05_cc + CC 개인 메일: 확실한 건만 (계약종료·휴면·배정 없음·오래된 건·ah!channel 안건 제외)
// ?dry=1 → 아무것도 보내지 않고 보낼 내용만 JSON 으로 반환 (?today=YYYY-MM-DD 로 기준일 바꿔 보기 가능)
// ?force=1 → 월요일이 아니어도 #05_cc 발송
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret) { if (req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 }); }
  let admin: SupabaseClient;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "service role 미설정" }, { status: 500 }); }

  const sp = req.nextUrl.searchParams;
  const dry = sp.get("dry") === "1";
  const now = new Date();
  const todayParam = sp.get("today");
  const today = dry && todayParam && /^\d{4}-\d{2}-\d{2}$/.test(todayParam) ? todayParam : jstDate(now);

  let plan: ReturnType<typeof buildPlan>;
  let creators: RCreator[];
  try {
    // 크리에이터: 계약 상태 칸이 아직 없으면(contract_status_sync.sql 실행 전) 휴면만으로 판단
    try { creators = await readAll<RCreator>("creators", () => admin.from("creators").select("id, name, email, contract_state, dormant")); }
    catch { creators = await readAll<RCreator>("creators", () => admin.from("creators").select("id, name, email, dormant")); }

    const [brands, contents, assignments] = await Promise.all([
      readAll<RBrand>("brands", () => admin.from("brands").select("id, name, aliases")),
      readAll<RContent>("contents", () => admin.from("contents")
        .select("id, product, creator_id, brand_id, year_month, sched, sample_status")
        .eq("kind", "pr").eq("status", "planned").not("sched->>upload", "is", null)),
      readAll<RAssignment>("assignments", () => admin.from("assignments").select("id, creator_id, brand_id, year_month, quota")),
    ]);
    // 드랍 칸이 아직 없으면(deal_drop.sql 실행 전) 드랍 조건 없이 조회
    const dealCols = "id, title, client, creator_id, due_date, step, manager, type";
    let deals: RDeal[];
    try { deals = await readAll<RDeal>("deals", () => admin.from("deals").select(dealCols).lt("step", 5).not("due_date", "is", null).is("dropped_at", null)); }
    catch (e) {
      if (!/dropped_/.test(String(e))) throw e;
      deals = await readAll<RDeal>("deals", () => admin.from("deals").select(dealCols).lt("step", 5).not("due_date", "is", null));
    }

    // 지연 카드의 CC 개인 투고(kind='own') — 「이미 올렸을 가능성」 확인용
    const late = contents.map((c) => ({ c, up: uploadOf(c) })).filter((x) => x.up && x.up < today);
    const ownPosts: ROwnPost[] = [];
    if (late.length) {
      const ups = late.map((x) => x.up as string).sort();
      const shift = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString();
      const ids = [...new Set(late.map((x) => x.c.creator_id))];
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        ownPosts.push(...await readAll<ROwnPost>("contents(own)", () => admin.from("contents")
          .select("id, creator_id, caption, permalink, published_at").eq("kind", "own").neq("status", "canceled").in("creator_id", chunk)
          .gte("published_at", shift(ups[0], -(POSTED_RANGE + 1))).lte("published_at", shift(ups[ups.length - 1], POSTED_RANGE + 1))));
      }
    }
    plan = buildPlan({ today, creators, brands, contents, deals, assignments, ownPosts });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }

  const cById = new Map(creators.map((c) => [c.id, c]));
  const names = new Map(creators.map((c) => [c.id, c.name]));
  const calendar = renderCalendar(plan);
  const prPost = renderDeals(plan);
  const cleanup = renderCleanup(plan);
  const ccMsg = renderCreatorChannel(plan, names);
  const isMonday = jstWeekday(now) === 1 || sp.get("force") === "1";
  const perCc = ccItems(plan);
  const emails = [...perCc].flatMap(([cid, items]) => {
    const c = cById.get(cid);
    return c && !isInactive(c) && c.email && c.email.includes("@") ? [{ to: c.email, name: c.name, html: creatorEmailHtml(items) }] : [];
  });
  const adminText = [calendar && `${calendar.head}\n${calendar.body}`, prPost && `${prPost.head}\n${prPost.body}`].filter(Boolean).join("\n\n");

  const counts = { cards: plan.cards.length, deals: plan.deals.length, cleanup: plan.cleanup.length, ccCreators: perCc.size };
  if (dry) {
    return NextResponse.json({
      dry: true, today, counts,
      prChannel: { calendar, deals: prPost, cleanup },
      creatorChannel: { wouldSend: !!ccMsg && isMonday, text: ccMsg },
      creatorEmails: emails.map((m) => ({ name: m.name, html: m.html })), // 주소는 표시하지 않음
      adminEmail: adminText || null,
      plan: { cards: plan.cards, deals: plan.deals, cleanup: plan.cleanup },
    });
  }

  // ── 실제 발송 (보낼 내용이 없는 글은 올리지 않음) ──
  const post = async (ch: string, p: { head: string; body: string } | null) => {
    if (!p) return false;
    const ts = await slackPost(ch, p.head);
    if (!ts) return false;
    await slackPost(ch, p.body, ts);
    return true;
  };
  let slackSent = false;
  if (calendar) {
    slackSent = await sendSlack(`${calendar.head}\n\n${calendar.body}`); // 웹훅(설정 시)
    if (await post(process.env.SCHEDULE_SLACK_CHANNEL || PR_CHANNEL, calendar)) slackSent = true;
  }
  const prReminderSent = await post(PR_CHANNEL, prPost);
  const cleanupSent = await post(PR_CHANNEL, cleanup);
  const creatorSlackSent = !!(ccMsg && isMonday && await slackPost(CREATOR_CHANNEL, ccMsg));
  let creatorMails = 0;
  for (const m of emails) if (await sendEmail(m.to, "[81DEGREE] 업로드 일정 리마인드", m.html)) creatorMails++;
  if (adminText) await sendEmail(MASTER_EMAIL, "[81DEGREE] 이번 주 마감 리마인드", `<pre>${adminText.replace(/\*/g, "").replace(/</g, "&lt;")}</pre>`);

  return NextResponse.json({ today, ...counts, slackSent, prReminderSent, cleanupSent, creatorSlackSent, creatorMails });
}
