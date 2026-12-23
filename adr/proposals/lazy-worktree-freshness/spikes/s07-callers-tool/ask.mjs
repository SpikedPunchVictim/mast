// Asks mast_callers itself while files wait, and compares each answer with the same question on a caught-up index.
// Usage: <mast> <repo at the old commit> <waiting state> <caught-up state> <scratch dir> [seconds] [every]
// Each question starts from its own copy of both states: a tool may refresh a file or finish waiting ones. Half the symbols have a link missing, half have none.
import { execFileSync } from 'node:child_process'; import { rmSync } from 'node:fs'; import { join } from 'node:path';
const [m, repo, st, truth, tmp, secs = '60', every = '25'] = process.argv.slice(2);
const imp = (p) => import(join(m, 'dist', p));
const { openDatabase, sql } = await imp('graph/db.js'); const { resolveConfig } = await imp('store/config.js'); const { SqliteChunkStore } = await imp('store/sqliteChunkStore.js'); const { registerCallersTool } = await imp('mcp/tools/callers.js');
const links = async (db) => { const g = new Map(); for (const r of (await sql`SELECT tf.path tp, t.name tn, sf.path sp, s.name sn FROM edges e JOIN symbols s ON s.id=e.from_id JOIN files sf ON sf.id=s.file_id JOIN symbols t ON t.id=e.to_id JOIN files tf ON tf.id=t.file_id WHERE e.edge_type LIKE '%CALL%'`.execute(db)).rows) { const k = `${r.tp}|${r.tn}`; if (!g.has(k)) g.set(k, new Set()); g.get(k).add(`${r.sp}|${r.sn}`); } return g; };
const a = openDatabase(st), b = openDatabase(truth); const now = await links(a), full = await links(b);
console.log('waiting', (await sql`SELECT count(*) n FROM edge_repair_pending`.execute(a)).rows[0].n); await a.destroy();
const same = (x = new Set(), y = new Set()) => x.size === y.size && [...x].every((v) => y.has(v));
const off = [...full.keys()].filter((k) => !same(now.get(k), full.get(k))).sort(); const ok = [...full.keys()].filter((k) => same(now.get(k), full.get(k))).sort();
const picks = off.filter((_, i) => i % Number(every) === 0).flatMap((k, i, all) => [k, ok[Math.floor((i * ok.length) / all.length)]]);
const ask = async (db, dir, symbol, file_path) => { let handler; registerCallersTool({ tool: (_n, _d, _s, h) => { handler = h; } }, { db, chunkStore: new SqliteChunkStore(db), config: resolveConfig({ projectRoot: repo, stateDirOverride: dir }), sessionId: 's07' }); const t = performance.now(); const r = JSON.parse((await handler({ symbol, file_path })).content[0].text); return { ms: performance.now() - t, naming: r.pending_edge_repairs_naming_symbol, set: r.verified_callers.map((c) => `${c.file_path}:${c.caller_symbol}`).sort().join() }; };
const t0 = Date.now(); const n = { right: 0, 'right, warned': 0, 'short, warned': 0, 'WRONG, NOT WARNED': 0 }; const ms = [];
for (const k of picks) { if (Date.now() - t0 > Number(secs) * 1000) break; const [path, name] = k.split('|'); const dir = join(tmp, 'ask'); rmSync(dir, { recursive: true, force: true }); execFileSync('cp', ['-c', '-R', st, dir]);
  const tdir = join(tmp, 'ask-truth'); rmSync(tdir, { recursive: true, force: true }); execFileSync('cp', ['-c', '-R', truth, tdir]); const tdb = openDatabase(tdir); const want = await ask(tdb, tdir, name, path); await tdb.destroy(); const db = openDatabase(dir); const got = await ask(db, dir, name, path); await db.destroy(); ms.push(got.ms);
  const warned = (got.naming ?? 0) > 0; const verdict = got.set === want.set ? (warned ? 'right, warned' : 'right') : warned ? 'short, warned' : 'WRONG, NOT WARNED'; n[verdict]++; console.log(`${verdict.padEnd(18)} ${got.ms.toFixed(0).padStart(6)} ms  naming left ${got.naming}  ${k}`); }
ms.sort((x, y) => x - y); console.log(JSON.stringify(n), `of ${ms.length}; median ${ms[ms.length >> 1].toFixed(0)} ms, p90 ${ms[Math.floor(ms.length * 0.9)].toFixed(0)} ms, max ${ms.at(-1).toFixed(0)} ms`); process.exit(0);
