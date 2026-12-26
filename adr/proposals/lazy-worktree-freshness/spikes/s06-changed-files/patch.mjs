// node --import ./patch.mjs changed-only.mjs …  with MAST=<mast>. PRAGMAS='a=1;b=2' sets pragmas; CACHE=1 keeps one statement per SQL text.
import { createRequire } from 'node:module';
const D = createRequire(process.env.MAST + '/package.json')('better-sqlite3'); const prepare = D.prototype.prepare; const seen = new WeakMap(); let commit = 0, n = 0, compiled = 0, asked = 0;
D.prototype.prepare = function (q) { let c = seen.get(this); if (!c) { seen.set(this, (c = new Map())); for (const p of (process.env.PRAGMAS ?? '').split(';').filter(Boolean)) this.pragma(p); }
  asked++; let s = process.env.CACHE ? c.get(q) : undefined; if (s) return s; s = prepare.call(this, q); compiled++; if (process.env.CACHE) c.set(q, s);
  if (/^commit/i.test(q)) { const f = s.run; s.run = function (...a) { const b = performance.now(); const r = f.apply(this, a); commit += performance.now() - b; n++; return r; }; } return s; };
process.on('exit', () => console.log(`  commits ${commit.toFixed(0)} ms in ${n}; statements compiled ${compiled} of ${asked}`));
