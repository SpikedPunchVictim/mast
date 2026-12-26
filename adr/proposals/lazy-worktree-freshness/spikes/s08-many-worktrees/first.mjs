// seeds a new worktree and times the first run only. usage: first.mjs <dist> <repo> <wt> <back> [keep state here]
import { execFileSync } from 'node:child_process'; import { join } from 'node:path'; import { cpSync, constants } from 'node:fs';
const [, , dist, repo, wt, back, keep] = process.argv; const m = (p) => import(join(dist, p));
execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', wt, `HEAD~${back}`]);
try {
  const { resolveConfig } = await m('store/config.js'); const { seedFromMainCheckout } = await m('store/seed.js'); const { runIndex } = await m('indexer/index.js');
  const c = resolveConfig({ projectRoot: wt }); let a = performance.now(); await seedFromMainCheckout(c); const s = performance.now() - a;
  if (process.env.WARM) { const b = performance.now(); execFileSync('sh', ['-c', `cat ${wt}/.mast/graph.db > /dev/null`]); console.log('read whole db', Math.round(performance.now() - b)); }
  if (process.env.PRAGMA) { const { createRequire } = await import('node:module'); const D = createRequire(dist + '/x.js')('better-sqlite3'); const ex = D.prototype.pragma; const P = process.env.PRAGMA.split(';'); D.prototype.pragma = function (q, ...r) { const v = ex.call(this, q, ...r); if (/journal_mode/i.test(q)) for (const x of P) ex.call(this, x); return v; }; }
  a = performance.now(); const u0 = process.cpuUsage(); const r = await runIndex(c, { incremental: true, edgeRepairBudgetMs: 0 }); const u = process.cpuUsage(u0);
  console.log(JSON.stringify({ seedMs: Math.round(s), runMs: Math.round(performance.now() - a), userMs: Math.round(u.user / 1e3), sysMs: Math.round(u.system / 1e3), indexed: r.filesIndexed, pending: r.edgeRepairsPending, phase: r.phaseMs }));
  if (keep) cpSync(join(wt, '.mast'), keep, { recursive: true, mode: constants.COPYFILE_FICLONE });
} finally { execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', wt]); }
