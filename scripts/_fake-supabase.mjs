// API 테스트용 가짜 supabase-js. globalThis.__fakeSupabase = { db, users: { 토큰: 계정ID }, uploads }
// 가짜 DB는 요청한 칸과 상관없이 행의 모든 칸을 돌려줌 → API가 행을 통째로 내보내면 테스트가 잡아냄
// f.rls(토큰) → 그 계정 권한으로 보이는 DB (로그인 토큰을 넘겨 만든 연결일 때만)
export function createClient(_url, _key, o) {
  const f = globalThis.__fakeSupabase, tok = o?.global?.headers?.Authorization?.replace("Bearer ", ""), db = tok && f.rls ? f.rls(tok) : f.db;
  return {
    from: (t) => db.from(t), rpc: (n, a) => db.rpc(n, a),
    auth: { getUser: async (token) => ({ data: { user: f.users[token] ? { id: f.users[token], email: "canary-mail@example.com" } : null } }) },
    storage: { from: (b) => ({
      upload: async (path, buf, o) => { f.uploads.push({ b, path, size: buf.length, ...o }); return { data: { path }, error: null }; },
      createSignedUrls: async (paths) => ({ data: paths.map((path) => ({ path, signedUrl: `https://db.example.com/signed/${b}/${path}`, error: null })), error: null }),
      getPublicUrl: (path) => ({ data: { publicUrl: `https://db.example.com/storage/v1/object/public/${b}/${path}` } }),
    }) },
  };
}
