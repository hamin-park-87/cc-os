// 테스트용 메모리 DB — supabase-js 중 수집 코드가 쓰는 부분만 흉내 냄. opts.missing: 없는 칸, opts.fail: 강제 오류
let seq = 0;
export function fakeDb(tables, opts = {}) {
  const uniq = { contents: ["ig_media_id"] };
  const calls = [];
  const from = (t) => {
    const rows = (tables[t] ??= []);
    const st = { op: "select", filters: [], cols: "*", range: null, order: [] };
    const miss = (o) => (opts.missing?.[t] ?? []).find((c) => (typeof o === "string" ? new RegExp(`\\b${c}\\b`).test(o) : [].concat(o).some((r) => c in r)));
    const run = () => {
      const forced = opts.fail?.[`${t}.${st.op}`]; if (forced) return { data: null, error: { message: forced } };
      if (opts.missingTables?.includes(t)) return { data: null, error: { message: `relation "${t}" does not exist` } };
      const m = miss(st.op === "select" ? st.cols : st.val); if (m) return { data: null, error: { message: `column ${t}.${m} does not exist` } };
      const hit = () => rows.filter((r) => st.filters.every((f) => f(r)));
      calls.push({ t, op: st.op, val: st.val, cols: st.cols });
      if (st.op === "select") {
        const alias = [...st.cols.matchAll(/(\w+):(\w+)->>(\w+)/g)]; // "until:account_raw->>until" 처럼 원본(jsonb) 안의 값 1개만 꺼내 읽기
        let out = hit().map((r) => ({ ...r, ...Object.fromEntries(alias.map(([, name, col, key]) => [name, r[col]?.[key] ?? null])) }));
        for (const [k, asc, nullsFirst] of [...st.order].reverse()) out.sort((a, b) => (a[k] == null || b[k] == null ? ((a[k] == null) - (b[k] == null)) * (nullsFirst ? -1 : 1) : (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (asc ? 1 : -1)));
        if (st.range && !st.order.length && out.length) { const k = (calls.length * 37) % out.length; out = [...out.slice(k), ...out.slice(0, k)]; } // 실제 DB처럼, 순서를 정하지 않고 나눠 읽으면 요청마다 줄 순서가 달라짐
        out = st.range ? out.slice(st.range[0], st.range[1] + 1) : out.slice(0, st.lim ?? 1000);
        return { data: st.single ? out[0] ?? null : out, error: null };
      }
      if (st.op === "update") {
        const target = hit();
        for (const k of uniq[t] ?? []) if (st.val[k] != null && rows.some((r) => r[k] === st.val[k] && !target.includes(r))) return { data: null, error: { message: `duplicate key ${k}` } };
        opts.beforeUpdate?.(t); const still = hit(); // beforeUpdate: 읽은 뒤 저장 직전에 다른 사람이 바꾼 상황
        for (const r of still) Object.assign(r, st.val); return { data: st.ret ? still.map((r) => ({ ...r })) : null, error: null };
      }
      const keys = (st.conflict ?? "id").split(","); let last = null; const added = [];
      if (st.op === "insert" && opts.unique?.[t] && [].concat(st.val).some((v) => rows.some((r) => opts.unique[t].every((k) => r[k] === v[k])))) return { data: null, error: { code: "23505", message: "duplicate key" } };
      for (const v of [].concat(st.val)) {
        const ex = st.op === "upsert" && rows.find((r) => keys.every((k) => v[k] != null && r[k] === v[k]));
        if (ex) { if (!st.ignore) Object.assign(ex, v); } else { rows.push(last = { id: t === "ig_collect_runs" ? ++seq + 1e6 : `new${++seq}`, ...v }); added.push(last); }
      }
      return { data: st.single ? last && { ...last } : st.ret ? added.map((r) => ({ ...r })) : null, error: null };
    };
    const q = {
      select(c = "*") { st.cols = c; if (st.op !== "select") st.ret = true; return q; }, update(v) { st.op = "update"; st.val = v; return q; }, insert(v) { st.op = "insert"; st.val = v; return q; },
      upsert(v, o = {}) { st.op = "upsert"; st.val = v; st.conflict = o.onConflict; st.ignore = o.ignoreDuplicates; return q; },
      eq(k, v) { st.filters.push((r) => r[k] === v); return q; }, neq(k, v) { st.filters.push((r) => r[k] != null && r[k] !== v); return q; }, // 실제 DB처럼 빈 값은 「같지 않음」에도 걸리지 않음
      in(k, v) { st.filters.push((r) => v.includes(r[k])); return q; }, is(k, v) { st.filters.push((r) => (r[k] ?? null) === v); return q; },
      not(k, _o, v) { st.filters.push((r) => (r[k] ?? null) !== v); return q; },
      gte(k, v) { st.filters.push((r) => r[k] != null && r[k] >= v); return q; }, lte(k, v) { st.filters.push((r) => r[k] != null && r[k] <= v); return q; },
      lt(k, v) { st.filters.push((r) => r[k] != null && r[k] < v); return q; }, gt(k, v) { st.filters.push((r) => r[k] != null && r[k] > v); return q; },
      or() { st.filters.push((r) => ["d7", "d30"].includes(r.milestone) || r.is_late === true); return q; }, // 수집 코드가 쓰는 조건 1가지만
      order(k, o = {}) { st.order.push([k, o.ascending !== false, o.nullsFirst ?? o.ascending === false]); return q; }, limit(n) { st.lim = n; return q; }, range(a, b) { st.range = [a, b]; return q; },
      maybeSingle() { st.single = true; return q; }, single() { st.single = true; return q; },
      then(ok, no) { return Promise.resolve().then(run).then(ok, no); },
    };
    return q;
  };
  return { from, tables, calls, rpc: async (n, a) => opts.rpc?.[n] ? { data: await opts.rpc[n](a), error: null } : { data: null, error: { message: `function ${n} does not exist` } } };
}
