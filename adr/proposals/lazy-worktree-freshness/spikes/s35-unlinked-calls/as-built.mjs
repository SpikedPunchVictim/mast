// X-43: the count as mast would make it: distinct lines `.m(` in code, no Markdown, capped, links looked up from the files hit.
// usage: node as-built.mjs <checkout of mast> <graph.db> <methods to sample> [cap on pieces]
import { createRequire } from 'node:module'; import { join } from 'node:path';
const [mast, file, sample = '150', cap = '1000'] = process.argv.slice(2);
const db = createRequire(join(mast, 'package.json'))('better-sqlite3')(file);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const all = db.prepare("SELECT DISTINCT name FROM symbols WHERE kind = 'method' AND name LIKE '%.%' ORDER BY name").pluck().all();
const picked = [...new Set(Array.from({ length: Number(sample) }, () => all[Math.floor(rnd() * all.length)]))];
const hits = db.prepare('SELECT c.file_path AS path, c.start_line AS a, c.end_line AS z, c.content AS text, c.language AS language FROM chunk_fts JOIN chunks c ON c.id = chunk_fts.rowid WHERE chunk_fts MATCH ? LIMIT ?');
const linkedIn = db.prepare(`SELECT e.call_line FROM files f JOIN symbols s ON s.file_id = f.id JOIN edges e ON e.from_id = s.id AND e.edge_type = 'POTENTIAL_CALL'
  JOIN symbols t ON t.id = e.to_id WHERE f.path = ? AND substr(t.name, -length(?)) = ?`).pluck();
const verified = db.prepare("SELECT count(*) FROM symbols t JOIN edges e ON e.to_id = t.id AND e.edge_type = 'POTENTIAL_CALL' WHERE t.name = ?").pluck();
const rows = [];
for (const name of picked) {
  const m = name.slice(name.lastIndexOf('.') + 1); if (!/^[\w$]+$/.test(m)) continue;
  const t0 = performance.now(); const found = hits.all(`".${m}("`, Number(cap) + 1); const links = new Map(); const lines = new Set();
  for (const c of found) {
    if (c.language === 'markdown') continue;
    if (!links.has(c.path)) links.set(c.path, linkedIn.all(c.path, `.${m}`, `.${m}`));
    if (links.get(c.path).some((l) => l >= c.a && l <= c.z)) continue;
    c.text.split('\n').forEach((l, i) => { if (l.includes(`.${m}(`) && !/^\s*(\/\/|\*|\/\*)/.test(l)) lines.add(`${c.path}:${c.a + i}`); });
  }
  rows.push({ name, n: lines.size, files: new Set([...lines].map((l) => l.slice(0, l.lastIndexOf(':')))).size, capped: found.length > Number(cap), ms: performance.now() - t0, v: verified.get(name) });
}
const q = (k, p) => { const s = rows.map((r) => r[k]).sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
for (const k of ['n', 'files', 'ms']) console.log(`${k.padEnd(6)} median ${q(k, 0.5).toFixed(0)}  p75 ${q(k, 0.75).toFixed(0)}  p90 ${q(k, 0.9).toFixed(0)}  p99 ${q(k, 0.99).toFixed(0)}  max ${q(k, 1).toFixed(0)}`);
const none = rows.filter((r) => r.v === 0);
console.log(`${rows.length} methods; none unlinked ${rows.filter((r) => r.n === 0).length}, 1-10 ${rows.filter((r) => r.n > 0 && r.n <= 10).length}, more ${rows.filter((r) => r.n > 10).length}, capped ${rows.filter((r) => r.capped).length}`);
console.log(`0 verified: ${none.length}, of these with unlinked calls ${none.filter((r) => r.n > 0).length}`);
console.log('slowest:', [...rows].sort((a, b) => b.ms - a.ms).slice(0, 4).map((r) => `${r.name} ${r.ms.toFixed(0)} ms ${r.n}${r.capped ? '+' : ''}`).join(', '));
