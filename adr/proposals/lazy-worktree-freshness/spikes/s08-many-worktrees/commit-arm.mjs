// ARM=default|nockpt|nomerge|both ; reports time in commit as well
import { createRequire } from 'node:module';
const D = createRequire('/Users/spikedpunchvictim/projects/mast/package.json')('better-sqlite3'); const arm = process.env.ARM; const pragma = D.prototype.pragma, prepare = D.prototype.prepare; let ms = 0, n = 0;
D.prototype.pragma = function (s, o) { const r = pragma.call(this, s, o); if (/^foreign_keys = ON/.test(s)) {
  if (arm === 'nockpt' || arm === 'both') pragma.call(this, 'wal_autocheckpoint = 0');
  if (arm === 'nomerge' || arm === 'both') for (const t of ['chunk_fts', 'identifier_fts']) { try { this.exec(`insert into ${t}(${t}, rank) values('automerge', 0)`); } catch (e) { if (!/no such table/.test(String(e))) throw e; } } } return r; };
D.prototype.prepare = function (sql) { const st = prepare.call(this, sql); if (/^commit/i.test(sql)) { const f = st.run; st.run = function (...x) { const a = performance.now(); try { return f.apply(this, x); } finally { ms += performance.now() - a; n++; } }; } return st; };
process.on('exit', () => console.log(`${arm} commits ${n} ${Math.round(ms)} ms`));
