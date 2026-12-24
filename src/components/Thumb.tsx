"use client";
import { useEffect, useState } from "react";
import { getSupabase, supabaseConfigured } from "@/lib/supabase/client";
import { thumbExpired } from "@/lib/ig/thumbUrl";

// 게시물 썸네일: 원본 주소가 열리지 않으면(만료·연동 끊김) 보관해 둔 이미지를 보여 줌 (/api/content-thumbs)
type Wait = { id: string; done: (url: string | null) => void };
const cache = new Map<string, { at: number; url: Promise<string | null> }>();
let queue: Wait[] = [];
async function flush() {
  const jobs = queue; queue = [];
  for (let i = 0; i < jobs.length; i += 60) {
    const part = jobs.slice(i, i + 60);
    let urls: Record<string, string> = {};
    try {
      const { data: { session } } = await getSupabase().auth.getSession();
      if (session) { const r = await fetch(`/api/content-thumbs?ids=${part.map((j) => j.id).join(",")}`, { headers: { Authorization: `Bearer ${session.access_token}` } }); if (r.ok) urls = (await r.json()).urls ?? {}; }
    } catch { /* 이미지가 없을 때와 같게 */ }
    part.forEach((j) => j.done(urls[j.id] ?? null));
  }
}
function storedThumb(id: string): Promise<string | null> {
  if (!supabaseConfigured() || !/^[0-9a-f-]{36}$/i.test(id)) return Promise.resolve(null);
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < 50 * 60_000) return hit.url; // 임시 주소는 1시간짜리
  const url = new Promise<string | null>((done) => { if (!queue.length) setTimeout(flush, 60); queue.push({ id, done }); });
  cache.set(id, { at: Date.now(), url });
  return url;
}
const alive = (url?: string | null) => (url && !thumbExpired(url) ? url : null);

/** 배경 이미지로 쓸 주소. 아직 없으면 null */
export function useThumb(id: string, url?: string | null): string | null {
  const key = `${id}|${url ?? ""}`, first = alive(url), [st, setSt] = useState<{ key: string; src: string | null } | null>(null);
  useEffect(() => {
    let off = false;
    const fallback = () => { storedThumb(id).then((src) => { if (!off) setSt({ key, src }); }); };
    if (!first) fallback(); else { const im = new Image(); im.onerror = fallback; im.src = first; }
    return () => { off = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return st?.key === key ? st.src : first;
}
/** 배경 이미지 칸. 이미지가 없으면 empty 모양 */
export function ThumbBox({ id, url, className, empty, children }: { id: string; url?: string | null; className: string; empty: React.CSSProperties; children?: React.ReactNode }) {
  const src = useThumb(id, url);
  return <div className={className} style={src ? { backgroundImage: `url(${JSON.stringify(src)})`, backgroundSize: "cover", backgroundPosition: "center", backgroundColor: "#000" } : empty}>{children}</div>;
}
/** img 태그. 보관한 이미지도 없으면 empty */
export function ThumbImg({ id, url, style, empty = null }: { id: string; url?: string | null; style?: React.CSSProperties; empty?: React.ReactNode }) {
  const key = `${id}|${url ?? ""}`, first = alive(url), [st, setSt] = useState<{ key: string; src: string | null } | null>(null);
  const cur = st?.key === key ? st : null, src = cur ? cur.src : first;
  useEffect(() => {
    if (first) return;
    let off = false;
    storedThumb(id).then((s) => { if (!off) setSt({ key, src: s }); });
    return () => { off = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!src) return <>{empty}</>;
  return <img src={src} alt="" loading="lazy" style={style} onError={() => { if (cur) setSt({ key, src: null }); else storedThumb(id).then((s) => setSt({ key, src: s })); }} />; // eslint-disable-line @next/next/no-img-element
}
