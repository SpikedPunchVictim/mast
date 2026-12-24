// --import into a server: SIGUSR2 prints the cost by SQL text since the last signal, to stderr, and starts again
import { createRequire } from 'node:module'; import { isMainThread } from 'node:worker_threads';
if (isMainThread) {
const Database = createRequire(new URL('../../../../../package.json', import.meta.url))('better-sqlite3'); let stats = new Map(), prepMs = 0, preps = 0, cpu = process.cpuUsage(), t0 = performance.now(), elu = performance.eventLoopUtilization();
const get = (k) => { let s = stats.get(k); if (!s) stats.set(k, (s = { n: 0, ms: 0, rows: 0 })); return s; };
const prepare = Database.prototype.prepare;
Database.prototype.prepare = function (sql) { const a = performance.now(); const st = prepare.call(this, sql); prepMs += performance.now() - a; preps++; const key = sql.replace(/\((\s*\?\s*,?)+\)(,\s*\((\s*\?\s*,?)+\))*/g, '(?…)').replace(/\s+/g, ' ');
  for (const m of ['all', 'run', 'get']) { const f = st[m]; st[m] = function (...x) { const b = performance.now(); const r = f.apply(this, x); const s = get(key); s.ms += performance.now() - b; s.n++; if (Array.isArray(r)) s.rows += r.length; return r; }; } return st; };
const exec = Database.prototype.exec; Database.prototype.exec = function (q) { const b = performance.now(); const r = exec.call(this, q); const s = get('EXEC ' + q.slice(0, 60)); s.ms += performance.now() - b; s.n++; return r; };
process.on('SIGUSR2', () => { const all = [...stats].sort((a, b) => b[1].ms - a[1].ms); const u = process.cpuUsage(cpu); const e = performance.eventLoopUtilization(elu);
  process.stderr.write(`--- ${Math.round(performance.now() - t0)}ms wall, main thread busy ${Math.round(e.active)}ms, process cpu ${Math.round((u.user + u.system) / 1000)}ms; prepare ${preps} in ${Math.round(prepMs)}ms; sql ${Math.round(all.reduce((t, x) => t + x[1].ms, 0))}ms in ${all.reduce((t, x) => t + x[1].n, 0)} calls\n` + all.slice(0, 26).map(([k, s]) => `${Math.round(s.ms)}ms n=${s.n} ${Math.round(1000 * s.ms / s.n)}us rows=${s.rows} ${k.slice(0, 700)}\n`).join(''));
  stats = new Map(); prepMs = 0; preps = 0; cpu = process.cpuUsage(); t0 = performance.now(); elu = performance.eventLoopUtilization(); });
}
