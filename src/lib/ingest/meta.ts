// Instagram API with Instagram Login (Graph API) 어댑터.
// 크리에이터의 인스타 프로페셔널 계정 데이터를 graph.instagram.com에서 수집.
// 환경변수: IG_APP_ID, IG_APP_SECRET, NEXT_PUBLIC_APP_URL
import { igApiVersion } from "@/lib/ig/version";
import type {
  IngestProvider, ReelRaw, ContentMetric, AccountMetric, AudienceMetric, TokenHealth,
} from "./provider";

const GRAPH = "https://graph.instagram.com";

export function igConfig() {
  // IG_* 또는 META_* 둘 다 허용
  const appId = process.env.IG_APP_ID ?? process.env.META_APP_ID ?? "";
  const appSecret = process.env.IG_APP_SECRET ?? process.env.META_APP_SECRET ?? "";
  const redirectEnv = process.env.META_REDIRECT_URI ?? process.env.IG_REDIRECT_URI ?? "";
  const appUrl = process.env.NEXT_PUBLIC_APP_URL
    ?? (redirectEnv ? redirectEnv.replace(/\/api\/ig\/callback\/?$/, "") : "https://cc-os.81degree.com");
  const redirectUri = redirectEnv || `${appUrl}/api/ig/callback`;
  return { appId, appSecret, appUrl, redirectUri, configured: !!(appId && appSecret) };
}

// 1) 사용자 동의 URL (연동 시작)
// opts.messaging=true 일 때만 DM 메시징 스코프 추가(ah!channel PR Inbox 전용).
// 기본은 꺼짐 — 크리에이터 인사이트 연동에는 영향 없음(미승인 스코프로 연동 깨짐 방지).
export function authorizeUrl(state: string, opts?: { messaging?: boolean }) {
  const { appId, redirectUri } = igConfig();
  const scope = "instagram_business_basic,instagram_business_manage_insights"
    + (opts?.messaging ? ",instagram_business_manage_messages" : "");
  const p = new URLSearchParams({ client_id: appId, redirect_uri: redirectUri, response_type: "code", scope, state });
  // 끝의 "/" 가 중요: Instagram iOS 앱은 instagram.com 주소를 가로채는데, 예외 목록(apple-app-site-association)이
  // "/oauth/authorize/*" 라서 슬래시 없는 "/oauth/authorize" 는 앱으로 넘어가 「プロフィールは存在しません」이 됨.
  // 슬래시를 붙이면 브라우저에서 그대로 열림. (서버 동작은 같음: 둘 다 /oauth/authorize/third_party/ 로 이동)
  return `https://www.instagram.com/oauth/authorize/?${p.toString()}`;
}

// 2) code → 단기 토큰(+user_id)
export async function exchangeCode(code: string): Promise<{ accessToken: string; userId: string }> {
  const { appId, appSecret, redirectUri } = igConfig();
  const body = new URLSearchParams({
    client_id: appId, client_secret: appSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code,
  });
  const res = await fetch("https://api.instagram.com/oauth/access_token", { method: "POST", body });
  const j = await res.json();
  if (!res.ok || j.error_message || j.error) throw new Error(j.error_message || j.error?.message || "code 교환 실패");
  return { accessToken: j.access_token, userId: String(j.user_id) };
}

// 3) 단기 → 장기 토큰(60일)
export async function longLivedToken(shortToken: string): Promise<{ accessToken: string; expiresIn: number }> {
  const { appSecret } = igConfig();
  const p = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: appSecret, access_token: shortToken });
  const res = await fetch(`${GRAPH}/access_token?${p.toString()}`);
  const j = await res.json();
  if (!res.ok || j.error) throw new Error(j.error?.message || "장기 토큰 교환 실패");
  return { accessToken: j.access_token, expiresIn: j.expires_in ?? 5184000 };
}

// Instagram API 오류 — code(190=토큰 무효 등)·type을 보존해 "끊김"과 "일시 오류"를 구분할 수 있게 함
export class IgApiError extends Error {
  code?: number; subcode?: number; type?: string;
  constructor(message: string, info: { code?: number; subcode?: number; type?: string } = {}) {
    super(message); this.name = "IgApiError";
    this.code = info.code; this.subcode = info.subcode; this.type = info.type;
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function igError(j: any, fallback: string): IgApiError {
  const e = j?.error ?? {};
  return new IgApiError(e.message || j?.error_message || fallback, { code: e.code, subcode: e.error_subcode, type: e.type });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getJson(url: string): Promise<{ ok: boolean; j: any }> {
  const res = await fetch(url);
  const j = await res.json().catch(() => ({}));
  return { ok: res.ok, j };
}

// 장기 토큰 갱신 (만료 전 재발급). 발급 24시간 이후 + 만료 전에만 가능.
export async function refreshToken(token: string): Promise<{ accessToken: string; expiresIn: number }> {
  const p = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token });
  const { ok, j } = await getJson(`${GRAPH}/refresh_access_token?${p.toString()}`);
  if (!ok || j.error || !j.access_token) throw igError(j, "토큰 갱신 실패");
  return { accessToken: j.access_token, expiresIn: j.expires_in ?? 5184000 };
}

export async function igGet(path: string, params: Record<string, string>) {
  const p = new URLSearchParams(params);
  const { ok, j } = await getJson(`${GRAPH}/${igApiVersion()}/${path}?${p.toString()}`);
  if (!ok || j.error) throw igError(j, `Graph 요청 실패: ${path}`);
  return j;
}

// 계정 프로필 (username·account_type·followers·media_count)
export async function fetchProfile(token: string) {
  return igGet("me", { fields: "user_id,username,account_type,followers_count,follows_count,media_count", access_token: token });
}

// IngestProvider 구현 — 토큰을 클로저로 주입해 사용
export function metaProvider(token: string): IngestProvider {
  return {
    async fetchRecentReels(): Promise<ReelRaw[]> {
      const out: ReelRaw[] = [];
      const MAX = 300; // 상한 (페이지네이션으로 전체 수집)
      const fields = "id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp";
      let url = `${GRAPH}/${igApiVersion()}/me/media?` + new URLSearchParams({ fields, limit: "50", access_token: token }).toString();
      while (url && out.length < MAX) {
        const res = await fetch(url);
        const j = await res.json();
        if (!res.ok || j.error) break;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const m of (j.data ?? [])) out.push({
          igMediaId: m.id, permalink: m.permalink ?? "", caption: m.caption ?? "",
          thumbnailUrl: m.thumbnail_url || m.media_url || "", publishedAt: (m.timestamp ?? "").slice(0, 10),
        });
        url = j.paging?.next ?? "";
      }
      return out.slice(0, MAX);
    },
    async fetchContentMetrics(igMediaId: string): Promise<ContentMetric> {
      const j = await igGet(`${igMediaId}/insights`, { metric: "views,reach,likes,comments,saved,shares", access_token: token });
      const v: Record<string, number> = {};
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const row of (j.data ?? [])) v[row.name] = row.values?.[0]?.value ?? row.total_value?.value ?? 0;
      return {
        views: v.views ?? 0, reach: v.reach ?? 0, likes: v.likes ?? 0, comments: v.comments ?? 0,
        saved: v.saved ?? 0, shares: v.shares ?? 0, follows: 0, avgWatchTime: 0,
      };
    },
    async fetchAccountMetrics(): Promise<AccountMetric> {
      const p = await fetchProfile(token);
      return { followers: p.followers_count ?? 0, reach: 0, views: 0, profileViews: 0 };
    },
    async fetchAudience(igUserId: string): Promise<AudienceMetric> {
      const call = (breakdown: string) => igGet(`${igUserId}/insights`, {
        metric: "follower_demographics", period: "lifetime", metric_type: "total_value", breakdown, access_token: token,
      }).then((j) => j.data ?? []).catch(() => []);
      try {
        const [genderAge, country, city] = await Promise.all([call("age,gender"), call("country"), call("city")]);
        return { genderAge, country, city };
      } catch { return { genderAge: null, country: null, city: null }; }
    },
    async checkTokenHealth(): Promise<TokenHealth> {
      try { await fetchProfile(token); return { status: "active" }; }
      catch { return { status: "expired" }; }
    },
  };
}
