// usage: node searchdiff.mjs <build a> <state a> <build b> <state b> [n]
// Asks both builds' whole search the same n symbol names, each on its own index, and compares the answers.
import { join, resolve } from 'node:path';
const [, , ba, sa, bb, sb, n = '300'] = process.argv;
const load = async (b, s) => {
  const m = (f) => import(join(resolve(b), 'dist', f));
  const [{ openDatabase, sql }, { fusedSearch }, { SqliteChunkStore }] = await Promise.all([m('graph/db.js'), m('search/fused.js'), m('store/sqliteChunkStore.js')]);
  const db = openDatabase(resolve(s)); const store = new SqliteChunkStore(db); let ms = 0;
  return { db, sql, ms: () => ms, ask: async (query) => { const t = performance.now(); const r = await fusedSearch(db, { query, limit: 20 }, { rrf_k: 60, declaration_exact_ranker: true }, store); ms += performance.now() - t; return JSON.stringify(r.results ?? r); } };
};
const a = await load(ba, sa), b = await load(bb, sb);
const names = (await a.sql`SELECT DISTINCT symbol_name n FROM chunks WHERE length(symbol_name) > 3 ORDER BY n`.execute(a.db)).rows.map((r) => r.n);
const step = Math.max(1, Math.floor(names.length / Number(n))); let same = 0, all = 0, first;
for (let i = 0; i < names.length; i += step) { const [x, y] = i % 2 ? [await a.ask(names[i]), await b.ask(names[i])] : await b.ask(names[i]).then(async (q) => [await a.ask(names[i]), q]); all++; if (x === y) same++; else first ??= [names[i], x.slice(0, 300), y.slice(0, 300)]; }
console.log(`searches ${all}, identical ${same}; mean ms a ${(a.ms() / all).toFixed(1)}, b ${(b.ms() / all).toFixed(1)}`); if (first) console.log(first.join('\n'));
await a.db.destroy(); await b.db.destroy();
