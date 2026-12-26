// X-43: how many calls `.m(` does the index hold that mast_callers('C.m') neither verifies nor mentions?
// usage: node count.mjs <checkout of mast, built> <graph.db> [methods to sample]
// Counts pieces of code (chunks), not calls. Opens the index for writing nothing.
import { createRequire } from 'node:module'; import { join } from 'node:path';
const [mast, file, sample = '400'] = process.argv.slice(2);
const db = createRequire(join(mast, 'package.json'))('better-sqlite3')(file);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const all = db.prepare("SELECT id, name FROM symbols WHERE kind = 'method' AND name LIKE '%.%'").all().sort((a, b) => a.id - b.id);
const picked = [...new Map(Array.from({ length: Number(sample) }, () => all[Math.floor(rnd() * all.length)]).map((s) => [s.name, s])).values()];
const ids = db.prepare('SELECT id FROM symbols WHERE name = ?').pluck();
const verified = db.prepare("SELECT count(*) FROM edges WHERE edge_type = 'POTENTIAL_CALL' AND to_id = ?").pluck();
const listed = db.prepare('SELECT count(*) FROM identifier_fts WHERE identifier_fts MATCH ?').pluck();
const bare = db.prepare('SELECT count(*) FROM identifier_fts WHERE identifier_fts MATCH ?').pluck();
const calls = db.prepare('SELECT chunk_id FROM chunk_fts WHERE chunk_fts MATCH ?').pluck();
const chunk = db.prepare('SELECT file_path, start_line, end_line FROM chunks WHERE chunk_id = ?');
// Every linked call by the last part of its target's name: file -> lines. Read once, as a scan per method takes most of a second.
const linked = new Map();
for (const r of db.prepare(`SELECT t.name AS name, f.path AS path, e.call_line AS line FROM edges e JOIN symbols t ON t.id = e.to_id
  JOIN symbols s ON s.id = e.from_id JOIN files f ON f.id = s.file_id WHERE e.edge_type = 'POTENTIAL_CALL' AND t.name LIKE '%.%'`).iterate()) {
  const m = r.name.slice(r.name.lastIndexOf('.') + 1); const files = linked.get(m) ?? new Map(); linked.set(m, files);
  files.set(r.path, [...(files.get(r.path) ?? []), r.line]);
}
const rows = [];
for (const { name } of picked) {
  const m = name.slice(name.lastIndexOf('.') + 1); if (!/^[\w$]+$/.test(m)) continue;
  const v = ids.all(name).reduce((n, id) => n + verified.get(id), 0);
  const t0 = performance.now(); const hits = calls.all(`".${m}("`); const t1 = performance.now();
  const at = linked.get(m) ?? new Map();
  let unlinked = 0;
  for (const id of hits) { const c = chunk.get(id); if (c && !(at.get(c.file_path) ?? []).some((l) => l >= c.start_line && l <= c.end_line)) unlinked++; }
  rows.push({ name, v, listed: listed.get(`"${name}"`), bare: bare.get(`"${m}"`), hits: hits.length, unlinked, ms: performance.now() - t0, fts: t1 - t0 });
}
const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const line = (label, xs) => console.log(`${label.padEnd(34)} median ${q(xs, 0.5).toFixed(0).padStart(6)}  p75 ${q(xs, 0.75).toFixed(0).padStart(6)}  p90 ${q(xs, 0.9).toFixed(0).padStart(6)}  max ${Math.max(...xs).toFixed(0).padStart(6)}`);
console.log(`${file.split('/').slice(-2)[0]}: ${all.length} methods, ${rows.length} sampled`);
line('pieces with the bare name', rows.map((r) => r.bare)); line('pieces with `.m(`', rows.map((r) => r.hits)); line('  of those, no linked call of a .m', rows.map((r) => r.unlinked)); line('milliseconds', rows.map((r) => r.ms));
const none = rows.filter((r) => r.v === 0); console.log(`0 verified: ${none.length}; of these with an unlinked call: ${none.filter((r) => r.unlinked > 0).length}`);
console.log(`0 unlinked: ${rows.filter((r) => r.unlinked === 0).length}, 1-10: ${rows.filter((r) => r.unlinked > 0 && r.unlinked <= 10).length}, 11-100: ${rows.filter((r) => r.unlinked > 10 && r.unlinked <= 100).length}, over 100: ${rows.filter((r) => r.unlinked > 100).length}`);
console.log('largest:', rows.sort((a, b) => b.unlinked - a.unlinked).slice(0, 6).map((r) => `${r.name} ${r.unlinked}`).join(', '));
console.log('examples with 0 verified and few:', none.filter((r) => r.unlinked > 0 && r.unlinked < 6).slice(0, 6).map((r) => `${r.name} ${r.unlinked}`).join(', '));
