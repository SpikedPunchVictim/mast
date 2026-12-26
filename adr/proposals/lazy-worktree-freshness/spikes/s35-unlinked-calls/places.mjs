// X-43: the source lines behind the counts, for methods with no verified caller and 1 to 5 pieces, and the call forms `.m(` misses.
// usage: node places.mjs <checkout of mast> <graph.db> <methods to show>
import { createRequire } from 'node:module'; import { join } from 'node:path';
const [mast, file, show = '8'] = process.argv.slice(2);
const db = createRequire(join(mast, 'package.json'))('better-sqlite3')(file);
let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const linked = new Map(); const verified = new Set();
for (const r of db.prepare(`SELECT t.name AS name, f.path AS path, e.call_line AS line FROM edges e JOIN symbols t ON t.id = e.to_id
  JOIN symbols s ON s.id = e.from_id JOIN files f ON f.id = s.file_id WHERE e.edge_type = 'POTENTIAL_CALL' AND t.name LIKE '%.%'`).iterate()) {
  const m = r.name.slice(r.name.lastIndexOf('.') + 1); verified.add(r.name);
  linked.set(`${m} ${r.path}`, [...(linked.get(`${m} ${r.path}`) ?? []), r.line]);
}
const all = db.prepare("SELECT DISTINCT s.name AS name, f.path AS path, s.line AS line FROM symbols s JOIN files f ON f.id = s.file_id WHERE s.kind = 'method' AND s.name LIKE '%.%'").all();
const calls = db.prepare('SELECT c.file_path, c.start_line, c.end_line, c.content FROM chunk_fts JOIN chunks c ON c.id = chunk_fts.rowid WHERE chunk_fts MATCH ?');
const open = (m) => calls.all(`".${m}("`).filter((c) => !(linked.get(`${m} ${c.file_path}`) ?? []).some((l) => l >= c.start_line && l <= c.end_line));
let shown = 0;
for (let i = 0; i < 4000 && shown < Number(show); i++) {
  const s = all[Math.floor(rnd() * all.length)]; const m = s.name.slice(s.name.lastIndexOf('.') + 1);
  if (verified.has(s.name) || !/^[\w$]+$/.test(m)) continue;
  const at = open(m); if (at.length === 0 || at.length > 5) continue;
  shown++; const others = db.prepare("SELECT count(*) n FROM symbols WHERE kind='method' AND name LIKE ?").get(`%.${m}`).n;
  console.log(`\n${s.name}  (${s.path}; ${others} declarations of .${m})`);
  for (const c of at.slice(0, 2)) console.log(`   ${c.file_path}: ${c.content.split('\n').find((l) => l.includes(`.${m}(`))?.trim().slice(0, 130)}`);
}
// Forms `.m(` does not find, over 2,000 random pieces of code: `.m<T>(`, `.m?.(`, `.m!(`, a break before `(`.
let plain = 0, odd = 0; const top = db.prepare('SELECT max(id) n FROM chunks').get().n; const one = db.prepare("SELECT content FROM chunks WHERE id = ? AND language <> 'markdown'");
for (let i = 0; i < 6000; i++) { const t = one.get(1 + Math.floor(rnd() * top))?.content; if (!t) continue; plain += (t.match(/\.[\w$]+\(/g) ?? []).length; odd += (t.match(/\.[\w$]+(?:<[\w$.,[\]| '"]+>\(|\?\.\(|!\(|\s+\()/g) ?? []).length; }
console.log(`\ncalls written .m( ${plain}, other forms ${odd} (${(100 * odd / (plain + odd)).toFixed(1)}%)`);
