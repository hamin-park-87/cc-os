// 오리엔시트 문구 자동 번역 (한국어 ↔ 일본어) — 서버 전용.
// 기존 AI 호출 방식(/api/public/deal/brief 와 같은 Anthropic Messages API 직접 호출 · ORIENT_AI_MODEL)을 그대로 씀.
import type { SupabaseClient } from "@supabase/supabase-js";

const MODEL = process.env.ORIENT_AI_MODEL || "claude-haiku-4-5-20251001";

export type OrientTr = { src_lang: "ko" | "ja" | "other"; title_ko: string; title_ja: string; description_ko: string | null; description_ja: string | null };

// 원문 언어 간단 판단: 한글이 있으면 ko, 가나가 있으면 ja, 한자만 있으면 ja, 그 외 other
export function detectLang(text: string): "ko" | "ja" | "other" {
  const hangul = (text.match(/[가-힣]/g) ?? []).length;
  const kana = (text.match(/[぀-ヿ]/g) ?? []).length;
  const kanji = (text.match(/[一-鿿]/g) ?? []).length;
  if (hangul && hangul >= kana) return "ko";
  if (kana || kanji) return "ja";
  return "other";
}

const PROMPT = `너는 한국 화장품·뷰티 브랜드와 일본 크리에이터 사이의 오리엔시트(콘텐츠 제작 가이드) 번역가다.
아래 [제목]과 [문구]를 한국어와 일본어로 번역해서 JSON 하나만 출력해라. 설명·코드블록 없이 JSON만.
- 원문 언어 쪽은 원문을 한 글자도 바꾸지 말고 그대로 넣는다.
- 제품명·브랜드명·해시태그(#…)·URL·숫자·날짜는 바꾸지 않는다. 줄바꿈과 글머리표 구조는 유지한다.
- 자연스러운 업무용 문체(일본어는 です・ます체).
- [문구]가 비어 있으면 description_ko·description_ja 는 null.
형식: {"src_lang":"ko|ja|other","title_ko":"","title_ja":"","description_ko":"","description_ja":""}`;

export async function translateOrient(title: string, description: string | null): Promise<OrientTr> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY 미설정");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 4000, messages: [{ role: "user", content: `${PROMPT}\n\n[제목]\n${title}\n\n[문구]\n${description ?? ""}` }] }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j?.error?.message || "Claude 요청 실패");
  if (j?.stop_reason === "max_tokens") throw new Error("AI 응답이 잘렸어요(max_tokens)");
  const text = (j?.content?.[0]?.text ?? "").trim().replace(/^```json\s*|\s*```$/g, "");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AI 응답 형식 오류");
  const o = JSON.parse(m[0]);
  const src = detectLang(`${title}\n${description ?? ""}`);
  const srcLang: OrientTr["src_lang"] = o.src_lang === "ko" || o.src_lang === "ja" ? o.src_lang : src;
  const out: OrientTr = {
    src_lang: srcLang,
    title_ko: String(o.title_ko ?? "").trim() || title,
    title_ja: String(o.title_ja ?? "").trim() || title,
    description_ko: description ? (String(o.description_ko ?? "").trim() || null) : null,
    description_ja: description ? (String(o.description_ja ?? "").trim() || null) : null,
  };
  // 원문 쪽은 반드시 원문 그대로 (AI가 다듬지 않게)
  if (srcLang === "ko") { out.title_ko = title; out.description_ko = description; }
  if (srcLang === "ja") { out.title_ja = title; out.description_ja = description; }
  return out;
}

// 1건 번역 후 저장. 실패해도 예외를 던지지 않고 tr_status='failed' 기록 (저장은 이미 끝난 뒤라 원문만 표시됨)
export async function translateAndSave(admin: SupabaseClient, row: { id: string; title: string; description: string | null }): Promise<boolean> {
  try {
    const tr = await translateOrient(row.title, row.description);
    const { error } = await admin.from("orient_sheets").update({ ...tr, tr_status: "done", tr_at: new Date().toISOString() }).eq("id", row.id);
    if (error) throw error;
    return true;
  } catch (e) {
    console.warn("[orient translate]", row.id, (e as Error).message);
    await admin.from("orient_sheets").update({ src_lang: detectLang(`${row.title}\n${row.description ?? ""}`), tr_status: "failed", tr_at: new Date().toISOString() }).eq("id", row.id);
    return false;
  }
}
