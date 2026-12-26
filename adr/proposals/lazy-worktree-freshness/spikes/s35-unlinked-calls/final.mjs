// X-43: the count as shipped, over random methods: its size, its time, and whether every listed line does hold the call.
// usage: node final.mjs <built mast> <state dir> <repository> [methods to sample] [context_lines]
import { readFileSync } from 'node:fs'; import { join } from 'node:path'; import { pathToFileURL } from 'node:url';
const [mast, state, repo, sample = '400', context = '3'] = process.argv.slice(2);
const load = (p) => import(pathToFileURL(join(mast, 'dist', p)).href);
const { openDatabase } = await load('graph/db.js'); const { findUnlinkedCalls } = await load('search/unlinked-calls.js');
const { querySymbolByName, queryVerifiedCallers, declarationsOf } = await load('graph/queries.js');
const db = openDatabase(state); let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const all = [...new Set((await db.selectFrom('symbols').select('name').where('kind', '=', 'method').where('name', 'like', '%.%').orderBy('name').execute()).map((r) => r.name))];
const picked = [...new Set(Array.from({ length: Number(sample) }, () => all[Math.floor(rnd() * all.length)]))];
const rows = []; let right = 0, wrong = 0, ofClass = 0; const twice = [];
for (const name of picked) {
  const ids = declarationsOf(await querySymbolByName(db, name)).map((s) => s.id);
  const verified = (await queryVerifiedCallers(db, ids, false)).length;
  const t0 = performance.now(); const found = await findUnlinkedCalls(db, Number(context), name, []); const ms = performance.now() - t0;
  const call = `.${name.slice(name.lastIndexOf('.') + 1)}(`;
  for (const p of found?.places ?? []) {
    const line = readFileSync(join(repo, p.file_path), 'utf8').split('\n')[p.line - 1] ?? '';
    if (line.includes(call)) right++; else if (/\bclass\b|^\s*@/.test(line)) ofClass++; else { wrong++; if (wrong < 4) console.log('WRONG', name, p); }
  }
  if (found?.places !== undefined && new Set(found.places.map((p) => `${p.file_path}:${p.line}:${p.context}`)).size !== found.places.length) { twice.push(name); if (twice.length < 3) console.log('TWICE', JSON.stringify(found.places)); }
  rows.push({ name, n: found?.count ?? 0, cut: found?.at_least === true, ms, verified });
}
const q = (k, p) => { const s = rows.map((r) => r[k]).sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const none = rows.filter((r) => r.verified === 0);
console.log(`${repo.split('/').pop()}: ${rows.length} methods; none ${rows.filter((r) => r.n === 0).length}, 1-10 ${rows.filter((r) => r.n > 0 && r.n <= 10).length}, more ${rows.filter((r) => r.n > 10).length}, cut ${rows.filter((r) => r.cut).length}`);
for (const k of ['n', 'ms']) console.log(`  ${k}: median ${q(k, 0.5).toFixed(0)}, p90 ${q(k, 0.9).toFixed(0)}, p99 ${q(k, 0.99).toFixed(0)}, most ${q(k, 1).toFixed(0)}`);
console.log(`  no verified caller ${none.length}, of these with unlinked calls ${none.filter((r) => r.n > 0).length}`);
console.log(`  listed lines that hold the call ${right}, the class's line ${ofClass}, wrong ${wrong}, listed twice ${twice.length}`);
await db.destroy();
