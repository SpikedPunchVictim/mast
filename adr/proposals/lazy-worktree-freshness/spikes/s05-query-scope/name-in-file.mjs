// For every stored edge between two files: does the calling file's text contain the target's own name?
// If it always does, a callers query can find the files it depends on by name. Usage: <mast> <repo> <state-dir>
import { readFileSync } from 'node:fs'; import { join } from 'node:path';
const [m, repo, st] = process.argv.slice(2); const { openDatabase, sql } = await import(join(m, 'dist/graph/db.js')); const db = openDatabase(st);
const r = await sql`SELECT sf.path p, t.name n, e.edge_type t, e.resolution r, t.is_default_export d, tf.path tp FROM edges e JOIN symbols s ON s.id=e.from_id JOIN files sf ON sf.id=s.file_id JOIN symbols t ON t.id=e.to_id JOIN files tf ON tf.id=t.file_id WHERE sf.id<>tf.id`.execute(db); await db.destroy();
const text = new Map(); const words = (p) => { let w = text.get(p); if (!w) { let src = ''; try { src = readFileSync(join(repo, p), 'utf8'); } catch {} text.set(p, (w = new Set(src.match(/[\w$#]+/g) ?? []))); } return w; };
let miss = 0, total = 0; const by = new Map(), ex = [];
for (const e of r.rows) { total++; const last = e.n.split('.').pop(); const names = last === 'constructor' ? [e.n.split('.').at(-2)] : [last]; if (names.some((n) => words(e.p).has(n))) continue; miss++; const k = `${e.t}/${e.r} default=${e.d ?? 0}`; by.set(k, (by.get(k) ?? 0) + 1); if (ex.length < 6) ex.push(`${e.p} -> ${e.n} (${k})`); }
console.log(`${total} edges between files, ${miss} where the name is not in the file`); console.log(Object.fromEntries([...by].sort((a, b) => b[1] - a[1]).slice(0, 10))); for (const x of ex) console.log(' ', x);
