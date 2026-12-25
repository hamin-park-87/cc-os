// 회사 인스타 프로페셔널 계정 1개로 CC 계정의 "공개 데이터"를 사용자명으로 조회 (Business Discovery).
// CC 본인 로그인(ig_accounts 토큰) 없이 팔로워 수·게시물·좋아요·댓글(가능하면 조회수)을 수집.
// 환경변수(서버 전용): IG_DISCOVERY_USER_ID, IG_DISCOVERY_TOKEN
// ⚠️ 토큰 값은 응답·로그·DB 어디에도 남기지 않는다. (요청 URL에만 사용)
import { igApiVersion } from "@/lib/ig/version";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";
import type { ReelRaw } from "@/lib/ingest/provider";
import { getAdminClient } from "@/lib/supabase/admin";
import { upsertReelsToContents } from "./sync";
import { jstDay } from "./rules";
import { isDisabledUser, DISABLED_MSG } from "@/lib/auth/active";

/** 과거분 일괄 수집 시작일 */
export const BACKFILL_SINCE = "2026-09-01";
/** CC 사이 간격(ms) — 호출 횟수 제한 대비 */
export const GAP_MS = 1500;
const PAGE_GAP_MS = 500;

export function discoveryConfig() {
  const userId = (process.env.IG_DISCOVERY_USER_ID ?? "").trim();
  const token = (process.env.IG_DISCOVERY_TOKEN ?? "").trim();
  return { userId, token, configured: !!(userId && token) };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "@abc", "https://instagram.com/abc/" 같은 입력 → "abc" */
export function normalizeHandle(h?: string | null): string {
  let s = (h ?? "").trim();
  const m = s.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
  if (m) s = m[1];
  s = s.replace(/^@+/, "").replace(/[\s/]+/g, "");
  return /^[A-Za-z0-9._]{1,30}$/.test(s) ? s.toLowerCase() : "";
}

export type DiscoveryErrorCode = "not_found" | "rate_limit" | "token" | "not_configured" | "other";
export class DiscoveryError extends Error {
  constructor(public code: DiscoveryErrorCode, message: string) { super(message); }
  /** 회차 전체를 멈춰야 하는 오류(토큰·호출 제한) — 이 CC를 실패로 표시하지 않고 다음 회차에 재시도 */
  get stopsRun() { return this.code === "rate_limit" || this.code === "token" || this.code === "not_configured"; }
}

export type DiscoveredMedia = ReelRaw & { likes: number | null; comments: number | null; views: number | null; timestamp: string };
type Page = { followers: number | null; mediaCount: number | null; media: DiscoveredMedia[]; after: string };

// Instagram 로그인 토큰(IG…)은 graph.instagram.com, Facebook 로그인 토큰은 graph.facebook.com
function graphHost(token: string) { return token.startsWith("IG") ? "https://graph.instagram.com" : "https://graph.facebook.com"; }

const FULL_FIELDS = "id,caption,like_count,comments_count,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,view_count";
const BASE_FIELDS = "id,caption,like_count,comments_count,media_type,media_product_type,media_url,permalink,timestamp";
let useBaseFields = false; // 조회수·썸네일 칸을 지원하지 않는 응답이면 기본 칸으로 전환(같은 실행 중 기억)

function scrub(msg: string, token: string) {
  let s = String(msg || "");
  if (token) s = s.split(token).join("***");
  return s.slice(0, 300);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function classify(err: any, token: string): DiscoveryError {
  const code = Number(err?.code), sub = Number(err?.error_subcode);
  const msg = scrub(err?.error_user_msg || err?.message || "Graph 요청 실패", token);
  if ([4, 17, 32, 613, 80002].includes(code) || sub === 2207051) return new DiscoveryError("rate_limit", msg);
  if ([190, 102, 10, 200].includes(code)) return new DiscoveryError("token", msg);
  if (code === 110 || sub === 2207013 || /cannot be found|not found|invalid user|does not exist|business|creator/i.test(msg)) return new DiscoveryError("not_found", msg);
  return new DiscoveryError("other", msg);
}

async function fetchPage(username: string, opts: { after?: string; limit: number }): Promise<Page> {
  const { userId, token, configured } = discoveryConfig();
  if (!configured) throw new DiscoveryError("not_configured", "IG_DISCOVERY_USER_ID / IG_DISCOVERY_TOKEN 미설정");
  const attempt = async (fields: string) => {
    const media = `media${opts.after ? `.after(${opts.after})` : ""}.limit(${opts.limit}){${fields}}`;
    const p = new URLSearchParams({
      fields: `business_discovery.username(${username}){followers_count,media_count,${media}}`,
      access_token: token,
    });
    let res: Response;
    try { res = await fetch(`${graphHost(token)}/${igApiVersion()}/${encodeURIComponent(userId)}?${p.toString()}`, { cache: "no-store" }); }
    catch (e) { throw new DiscoveryError("other", scrub((e as Error).message || "네트워크 오류", token)); }
    const j = await res.json().catch(() => ({}));
    return { ok: res.ok && !j.error, j };
  };
  let r = await attempt(useBaseFields ? BASE_FIELDS : FULL_FIELDS);
  // 조회수(view_count)·썸네일 칸 미지원(code 100) → 기본 칸으로 한 번 재시도
  if (!r.ok && !useBaseFields && Number(r.j?.error?.code) === 100 && /field|param/i.test(r.j?.error?.message ?? "")) {
    useBaseFields = true;
    r = await attempt(BASE_FIELDS);
  }
  if (!r.ok) throw classify(r.j?.error ?? { message: "Graph 요청 실패" }, token);
  const bd = r.j?.business_discovery;
  if (!bd) throw new DiscoveryError("not_found", "business_discovery 응답 없음");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const list: any[] = bd.media?.data ?? [];
  return {
    followers: typeof bd.followers_count === "number" ? bd.followers_count : null,
    mediaCount: typeof bd.media_count === "number" ? bd.media_count : null,
    media: list.map((m) => ({
      igMediaId: String(m.id), permalink: m.permalink ?? "", caption: m.caption ?? "",
      // 동영상의 media_url은 영상 파일이라 썸네일로 쓰지 않음
      thumbnailUrl: m.thumbnail_url || (m.media_type === "VIDEO" ? "" : m.media_url || ""),
      publishedAt: jstDay(m.timestamp) ?? "", timestamp: m.timestamp ?? "",
      // 좋아요 수를 숨긴 게시물은 값이 오지 않음 → 0이 아니라 빈 값
      likes: typeof m.like_count === "number" ? m.like_count : null, comments: typeof m.comments_count === "number" ? m.comments_count : null,
      views: typeof m.view_count === "number" ? m.view_count : null,
    })),
    // 다음 페이지: next 링크가 있거나, 한 페이지를 꽉 채웠고 커서가 있을 때
    after: (bd.media?.paging?.next || list.length >= opts.limit) ? (bd.media?.paging?.cursors?.after ?? "") : "",
  };
}

/**
 * CC 1명 공개 데이터 수집.
 * - mode "daily": 최근 게시물 1페이지(25건)
 * - mode "backfill": BACKFILL_SINCE 이후 게시물 전부(페이지 넘김)
 * 실패 시 ig_discovery_status에 사유 기록. 회차 전체를 멈춰야 하는 오류(토큰·호출 제한)는 기록하지 않고 throw.
 */
export async function discoverCreator(
  admin: SupabaseClient, creator: { id: string; handle: string | null },
  opts: { mode: "daily" | "backfill"; deadline?: number },
) {
  const username = normalizeHandle(creator.handle);
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const setStatus = (row: Record<string, unknown>) =>
    admin.from("ig_discovery_status").upsert({ creator_id: creator.id, username, last_attempt_at: now, updated_at: now, ...row }, { onConflict: "creator_id" });
  if (!username) {
    await setStatus({ ok: false, error_code: "not_found", error_message: "인스타 핸들 형식이 올바르지 않습니다" });
    return { ok: false as const, code: "not_found" as DiscoveryErrorCode };
  }
  try {
    const media: DiscoveredMedia[] = [];
    let first: Page | null = null;
    let after = "";
    let complete = true;
    for (let page = 0; ; page++) {
      const pg = await fetchPage(username, { after: after || undefined, limit: opts.mode === "daily" ? 25 : 50 });
      if (!first) first = pg;
      const keep = opts.mode === "backfill" ? pg.media.filter((m) => m.publishedAt >= BACKFILL_SINCE) : pg.media;
      media.push(...keep);
      if (opts.mode === "daily") break;
      const reachedOld = pg.media.some((m) => m.publishedAt && m.publishedAt < BACKFILL_SINCE);
      if (reachedOld || !pg.after || !pg.media.length) break;
      if (page >= 60 || (opts.deadline && Date.now() > opts.deadline)) { complete = false; break; }
      after = pg.after;
      await sleep(PAGE_GAP_MS);
    }

    // 팔로워 — 새 표 + 기존 팔로워 추이 표 + creators.followers
    if (first?.followers != null) {
      await admin.from("creator_follower_snapshots").upsert(
        { creator_id: creator.id, date: today, followers: first.followers, media_count: first.mediaCount, captured_at: now },
        { onConflict: "creator_id,date" });
      await admin.from("creator_account_snapshots").upsert(
        { creator_id: creator.id, date: today, followers: first.followers }, { onConflict: "creator_id,date" });
      await admin.from("creators").update({ followers: first.followers }).eq("id", creator.id);
    }

    // 게시물 → contents (기존 분류 규칙 그대로), 좋아요·댓글·조회수 → content_metric_snapshots
    let metrics = 0;
    const dbErrors: string[] = [];
    if (media.length) {
      const idByMedia = await upsertReelsToContents(admin, creator.id, media, dbErrors);
      const capturedAt = `${today}T00:00:00Z`;
      // 못 받은 항목은 보내지 않음(기존 값 보존). 한 번에 저장하려면 칸 구성이 같아야 해서 구성별로 묶음
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const m of media) {
        const cid = idByMedia.get(m.igMediaId);
        if (!cid) continue;
        const vals = Object.entries({ likes: m.likes, comments: m.comments, views: m.views }).filter(([, v]) => v != null);
        if (!vals.length) continue;
        const key = vals.map(([k]) => k).join();
        groups.set(key, [...(groups.get(key) ?? []), { content_id: cid, captured_at: capturedAt, ...Object.fromEntries(vals) }]);
      }
      for (const rows of groups.values()) {
        for (let i = 0; i < rows.length; i += 200) {
          const { error } = await admin.from("content_metric_snapshots").upsert(rows.slice(i, i + 200), { onConflict: "content_id,captured_at" });
          if (error) dbErrors.push("지표 저장: " + error.message); else metrics += Math.min(200, rows.length - i);
        }
      }
    }
    if (dbErrors.length) console.error("[discovery]", creator.id, dbErrors.join(" / "));

    await setStatus({
      ok: true, error_code: null, error_message: null, last_success_at: now,
      ...(opts.mode === "backfill" && complete ? { backfill_done_at: now } : {}),
    });
    return { ok: true as const, followers: first?.followers ?? null, contents: media.length, metrics, complete, dbErrors };
  } catch (e) {
    const err = e instanceof DiscoveryError ? e : new DiscoveryError("other", String((e as Error)?.message ?? e).slice(0, 300));
    if (err.stopsRun) throw err; // 다음 회차에 재시도 — 이 CC를 실패로 표시하지 않음
    await setStatus({ ok: false, error_code: err.code, error_message: err.message });
    return { ok: false as const, code: err.code };
  }
}

/** 수집 대상: 휴면이 아니고 인스타 핸들이 있는 CC */
export async function discoveryTargets(admin: SupabaseClient) {
  const { data } = await admin.from("creators").select("id, code, name, handle").eq("dormant", false).not("handle", "is", null);
  return (data ?? []).filter((c) => normalizeHandle(c.handle as string)) as { id: string; code: string | null; name: string; handle: string }[];
}

/** 관리자 요청 확인 (Authorization: Bearer <세션 토큰>) → service_role 클라이언트 or 오류 응답 정보 */
export async function requireAdmin(req: NextRequest): Promise<{ admin: SupabaseClient } | { error: string; status: number }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { error: "Supabase 미설정", status: 500 };
  const token = req.headers.get("authorization")?.replace("Bearer ", "");
  if (!token) return { error: "로그인 필요", status: 401 };
  const { data: { user } } = await createClient(url, anonKey).auth.getUser(token);
  if (!user) return { error: "인증 실패", status: 401 };

  if (await isDisabledUser(user.id)) return { error: DISABLED_MSG, status: 403 };
  let admin: SupabaseClient;
  try { admin = getAdminClient(); } catch { return { error: "service role 미설정", status: 500 }; }
  const { data: caller } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (caller?.role !== "admin") return { error: "관리자만 사용할 수 있습니다", status: 403 };
  return { admin };
}
