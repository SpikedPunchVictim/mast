// Preload: prints every SQLite call and every event-loop stall over 30 ms. usage: node --import slow-calls.mjs ...
import { createRequire } from 'node:module';
const Database = createRequire(`${process.env.MAST_DIR}/package.json`)('better-sqlite3');
const t0 = performance.now(); const say = (what, ms, more) => { if (ms > 30) console.log(`      [${Math.round(performance.now() - t0)}] ${what} ${Math.round(ms)} ms ${String(more).replace(/\s+/g, ' ').slice(0, 130)}`); };
const wrap = (proto, name, text) => { const real = proto[name]; proto[name] = function (...a) { const t = performance.now(); try { return real.apply(this, a); } finally { say(name, performance.now() - t, text(this, a)); } }; };
const statement = Object.getPrototypeOf(new Database(':memory:').prepare('select 1'));
for (const n of ['run', 'all', 'get']) wrap(statement, n, (self) => self.source);
for (const n of ['exec', 'pragma', 'close']) wrap(Database.prototype, n, (_, a) => a[0]);
let last = performance.now(); setInterval(() => { const now = performance.now(); say('loop stalled', now - last - 5, ''); last = now; }, 5).unref();
