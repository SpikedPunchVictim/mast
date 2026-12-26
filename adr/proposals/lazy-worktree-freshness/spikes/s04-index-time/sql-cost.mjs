// Usage: node --import ./sql-cost.mjs <mast>/dist/cli/index.js index <dir> --state-dir <dir>. Time and calls by SQL text, on exit.
import { createRequire } from 'node:module';
const Database = createRequire(process.argv[1])('better-sqlite3'); const stats = new Map(); let prepMs = 0, preps = 0;
const prepare = Database.prototype.prepare;
Database.prototype.prepare = function (sql) { const a = performance.now(); const st = prepare.call(this, sql); prepMs += performance.now() - a; preps++; const key = sql.replace(/\((\s*\?\s*,?)+\)(,\s*\((\s*\?\s*,?)+\))*/g, '(?…)').replace(/\s+/g, ' '); let s = stats.get(key); if (!s) stats.set(key, (s = { n: 0, ms: 0, rows: 0 }));
  for (const m of ['all', 'run', 'get']) { const f = st[m]; st[m] = function (...x) { const b = performance.now(); const r = f.apply(this, x); s.ms += performance.now() - b; s.n++; if (Array.isArray(r)) s.rows += r.length; return r; }; } return st; };
process.on('exit', () => { const all = [...stats].sort((a, b) => b[1].ms - a[1].ms); console.log(`prepare ${preps} calls ${(prepMs / 1000).toFixed(1)}s; run ${(all.reduce((t, x) => t + x[1].ms, 0) / 1000).toFixed(1)}s in ${all.reduce((t, x) => t + x[1].n, 0)} calls, ${all.length} texts`); for (const [k, s] of all.slice(0, 14)) console.log(`${(s.ms / 1000).toFixed(1)}s n=${s.n} ${(1000 * s.ms / s.n).toFixed(0)}us rows=${s.rows} ${k.slice(0, 330)}`); });
