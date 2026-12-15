import { NextRequest, NextResponse } from "next/server";
import { requireActiveAdmin } from "@/lib/auth/requireAdminApi";

// 관리자용 계정 목록: profiles(role/status/display_name) + auth(last_sign_in_at) + 연결된 CC·브랜드.
// dupKey: 같은 CC·같은 브랜드로 보이는 계정끼리 같은 값 → 화면에서 「重複の可能性」 표시.
const norm = (s?: string | null) => (s ?? "").toLowerCase().replace(/&/g, "a").replace(/[^a-z0-9]/g, "");
const idPart = (email?: string | null) => (email ?? "").split("@")[0];

export async function GET(req: NextRequest) {
  const a = await requireActiveAdmin(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { admin } = a;

  const [{ data: profiles }, authRes, { data: bm }, { data: crs }, { data: brands }] = await Promise.all([
    admin.from("profiles").select("id, email, role, status, display_name"),
    admin.auth.admin.listUsers({ perPage: 1000 }),
    admin.from("brand_members").select("user_id, brand_id"),
    admin.from("creators").select("id, user_id, name, code, handle, aliases, dormant"),
    admin.from("brands").select("id, name, code, aliases"),
  ]);
  const lastById = new Map((authRes.data?.users ?? []).map((u) => [u.id, u.last_sign_in_at]));
  const brandById = new Map((brands ?? []).map((b) => [b.id as string, b]));
  const brandsByUser = new Map<string, string[]>();
  for (const r of bm ?? []) { const l = brandsByUser.get(r.user_id) ?? []; l.push(r.brand_id); brandsByUser.set(r.user_id, l); }
  const creatorByUser = new Map((crs ?? []).filter((c) => c.user_id).map((c) => [c.user_id as string, c]));
  // 연결 안 된 계정 → 로그인 ID로 어느 CC·브랜드인지 추정 (중복 판정용)
  const guessCreator = (email: string) => {
    const k = norm(idPart(email)); if (!k) return null;
    return (crs ?? []).find((c) => norm(c.handle) === k || norm(c.name) === k || (c.aliases ?? []).some((x: string) => norm(x) === k)) ?? null;
  };
  const guessBrand = (email: string) => {
    const k = norm(idPart(email)); if (!k) return null;
    return (brands ?? []).find((b) => norm(b.name) === k || (b.aliases ?? []).some((x: string) => norm(x) === k)) ?? null;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (profiles ?? []).map((r: any) => {
    const email = r.email ?? "";
    const brandIds = r.role === "brand" ? (brandsByUser.get(r.id) ?? []) : [];
    const brandNames = brandIds.map((id) => brandById.get(id)?.name).filter(Boolean) as string[];
    const cr = r.role === "creator" ? creatorByUser.get(r.id) ?? null : null;
    let dupKeys: string[] = [];
    if (r.role === "creator") {
      const c = cr ?? guessCreator(email);
      dupKeys = [...(c ? ["c:" + c.id] : []), "id:" + norm(idPart(email))]; // 같은 CC 또는 같은 로그인 ID
    } else if (r.role === "brand") {
      const g = brandIds.length ? brandIds : (() => { const b = guessBrand(email); return b ? [b.id as string] : []; })();
      dupKeys = g.map((id) => "b:" + id);
    }
    return {
      id: r.id, email, role: r.role, status: r.status, displayName: r.display_name ?? null,
      scope: r.role === "admin" ? "81degree" : r.role === "brand" ? (brandNames.join(", ") || "—") : r.role === "creator" ? (cr?.name ?? "—") : r.role === "ahchannel" ? "ah!channel" : "—",
      creatorName: cr?.name ?? null, creatorCode: cr?.code ?? null, creatorDormant: !!cr?.dormant,
      brandIds, brandNames,
      dupKeys, lastLogin: lastById.get(r.id) ?? null,
    };
  });
  // 같은 키를 가진 활성 계정이 2개 이상이면 중복 가능성
  const cnt = new Map<string, number>();
  for (const r of rows) if (r.status !== "disabled") for (const k of r.dupKeys) cnt.set(k, (cnt.get(k) ?? 0) + 1);
  const out = rows.map(({ dupKeys, ...r }) => ({ ...r, duplicate: r.status !== "disabled" && dupKeys.some((k) => (cnt.get(k) ?? 0) > 1) }));
  return NextResponse.json({ rows: out, brands: (brands ?? []).map((b) => ({ id: b.id, name: b.name, code: b.code })) });
}
