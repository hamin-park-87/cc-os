import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { discoveryConfig, discoveryTargets, discoverCreator, DiscoveryError, sleep, GAP_MS } from "@/lib/ig/discovery";

// Vercel Cron: 하루 1회, 회사 계정으로 CC 공개 데이터 수집 (Business Discovery).
// 가장 오래 수집 안 된 CC부터. 시간이 모자라거나 호출 제한에 걸리면 남은 CC는 다음 회차로.
// 기존 /api/ig/cron (CC별 연동 동기화)은 그대로 둔다.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!discoveryConfig().configured) return NextResponse.json({ skipped: "IG_DISCOVERY 환경변수 미설정" });
  let admin;
  try { admin = getAdminClient(); } catch { return NextResponse.json({ error: "service role 미설정" }, { status: 500 }); }

  const started = Date.now();
  const deadline = started + 240_000; // 300초 제한 전에 여유를 두고 멈춤
  const targets = await discoveryTargets(admin);
  const { data: st } = await admin.from("ig_discovery_status").select("creator_id, last_attempt_at");
  const lastAt = new Map((st ?? []).map((r) => [r.creator_id as string, (r.last_attempt_at as string) || ""]));
  const cutoff = new Date(started - 20 * 3600_000).toISOString(); // 20시간 안에 시도한 CC는 건너뜀(중복 실행 대비)
  const queue = targets
    .filter((c) => !lastAt.get(c.id) || lastAt.get(c.id)! < cutoff)
    .sort((a, b) => (lastAt.get(a.id) || "").localeCompare(lastAt.get(b.id) || ""));

  let ok = 0, failed = 0, stopped = "";
  for (let i = 0; i < queue.length; i++) {
    if (Date.now() > deadline) { stopped = "time"; break; }
    try {
      const r = await discoverCreator(admin, queue[i], { mode: "daily", deadline });
      if (r.ok) ok++; else failed++;
    } catch (e) {
      stopped = e instanceof DiscoveryError ? e.code : "other"; // 토큰·호출 제한 → 이번 회차 중단
      break;
    }
    if (i < queue.length - 1) await sleep(GAP_MS);
  }
  return NextResponse.json({ targets: targets.length, queued: queue.length, ok, failed, remaining: queue.length - ok - failed, stopped: stopped || null });
}
