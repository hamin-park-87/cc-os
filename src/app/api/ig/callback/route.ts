import { NextRequest, NextResponse } from "next/server";
import { exchangeCode, longLivedToken, fetchProfile, igConfig } from "@/lib/ingest/meta";
import { verifyState } from "@/lib/ig/state";
import { normHandle } from "@/lib/ig/auth";
import { getAdminClient } from "@/lib/supabase/admin";
import { saveConnection } from "@/lib/ig/connection";
import { classifyIgError, recordResult, type IgResult } from "@/lib/ig/attempts";

// 인스타 동의 후 콜백: code → 장기토큰 → (계정명 확인) → ig_accounts 저장 후 앱으로 복귀.
// - state에는 연결을 시작한 로그인 사용자가 묶여 있음 → 그 사용자가 지금도 이 CC를 연결할 권한이 있는지 다시 확인
// - 연결된 IG 계정명이 등록된 핸들과 다르면: 핸들을 덮어쓰지 않고 연결 보류(ig_link_requests) → 운영진 승인 후 확정
// 복귀 주소: /?ig=connected | pending | mismatch | denied | tester | not_pro | invalid | forbidden | failed
//   (failed 등 원인을 모를 때는 &ig_msg=<오류 원문 앞부분> 을 붙여 화면에 일부 보여 줌)
// 결과는 ig_connect_attempts 에도 기록(운영진 「連携状態」 화면용, SQL 실행 전에는 건너뜀)
export async function GET(req: NextRequest) {
  const { appUrl } = igConfig();
  const sp = req.nextUrl.searchParams;
  const st = verifyState(sp.get("state") ?? "");
  let admin: ReturnType<typeof getAdminClient> | null = null;
  try { admin = getAdminClient(); } catch { /* 서버 설정 없음 */ }

  // 복귀 + 결과 기록 (누구의 시도인지 알 수 있을 때만 기록)
  const back = async (q: IgResult, detail?: string) => {
    if (admin && st) await recordResult(admin, st.creatorId, q, detail);
    const msg = detail && (q === "failed" || q === "not_pro") ? `&ig_msg=${encodeURIComponent(detail.slice(0, 120))}` : "";
    return NextResponse.redirect(`${appUrl}/?ig=${q}${msg}`);
  };

  // Instagram이 오류를 붙여 돌려보낸 경우 (취소·테스터 미승인 등)
  const errParam = sp.get("error");
  if (errParam) {
    const raw = [errParam, sp.get("error_reason"), sp.get("error_description")].filter(Boolean).join(" / ");
    const kind = classifyIgError(raw);
    // 기존과 같이: 원인을 모르는 오류도 "취소"로 안내하던 것을, 알 수 있으면 원인별로
    return back(kind ?? (errParam === "access_denied" ? "denied" : "failed"), raw);
  }
  const code = sp.get("code");
  if (!code || !st) return back("invalid");
  const { creatorId, userId } = st;
  try {
    if (!admin) throw new Error("서버 DB 설정 없음");
    // 권한 재확인: 운영진이거나, 그 CC 본인
    const { data: prof } = await admin.from("profiles").select("role").eq("id", userId).maybeSingle();
    const { data: cr } = await admin.from("creators").select("id, handle, user_id").eq("id", creatorId).maybeSingle();
    if (!cr) return back("invalid");
    const isAdmin = prof?.role === "admin";
    if (!isAdmin && cr.user_id !== userId) return back("forbidden");

    const { accessToken: shortTok } = await exchangeCode(code);
    const { accessToken: token, expiresIn } = await longLivedToken(shortTok);
    const profile = await fetchProfile(token);
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    const username = String(profile.username ?? "");
    const igUserId = String(profile.user_id ?? "");

    // 계정명 확인: 등록 핸들이 있는데 다르면 보류
    const registered = normHandle(cr.handle);
    if (registered && normHandle(username) !== registered) {
      const { error } = await admin.from("ig_link_requests").upsert({
        creator_id: creatorId, ig_user_id: igUserId, ig_username: username, registered_handle: cr.handle,
        token, expires_at: expiresAt, requested_by: userId, created_at: new Date().toISOString(),
      }, { onConflict: "creator_id" });
      if (error) { console.warn("[ig/callback] 보류 저장 실패:", error.message); return back("mismatch", `@${username}`); } // DB 준비 전: 연결하지 않고 안내만
      return back("pending", `@${username}`);
    }

    await saveConnection(admin, { creatorId, igUserId, username, token, expiresAt });
    // 등록 핸들이 비어 있을 때만 채움 (다른 값으로 덮어쓰지 않음)
    if (!registered && username) await admin.from("creators").update({ handle: "@" + username }).eq("id", creatorId);
    return back("connected", `@${username}`);
  } catch (e) {
    const m = (e as Error).message ?? "";
    console.warn("[ig/callback]", m);
    const kind = classifyIgError(m);
    return back(kind === "tester" || kind === "not_pro" ? kind : "failed", m);
  }
}
