// API 테스트용 가짜 supabase-js. globalThis.__fakeSupabase = { db, users: { 토큰: 계정ID }, uploads }
// 가짜 DB는 요청한 칸과 상관없이 행의 모든 칸을 돌려줌 → API가 행을 통째로 내보내면 테스트가 잡아냄
export function createClient() {
  const f = globalThis.__fakeSupabase;
  return {
    from: (t) => f.db.from(t), rpc: (n, a) => f.db.rpc(n, a),
    auth: { getUser: async (token) => ({ data: { user: f.users[token] ? { id: f.users[token], email: "canary-mail@example.com" } : null } }) },
    storage: { from: (b) => ({
      upload: async (path, buf, o) => { f.uploads.push({ b, path, size: buf.length, ...o }); return { data: { path }, error: null }; },
      getPublicUrl: (path) => ({ data: { publicUrl: `https://db.example.com/storage/v1/object/public/${b}/${path}` } }),
    }) },
  };
}
