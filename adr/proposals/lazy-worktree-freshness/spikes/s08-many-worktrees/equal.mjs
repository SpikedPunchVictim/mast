// Is a worktree seeded and caught up in full the same graph as a full index of it? usage: equal.mjs <mast dir> <repo> <base dir> <back>
import { execFileSync } from 'node:child_process'; import { join } from 'node:path';
const [, , mast, repo, base, back] = process.argv; const m = (p) => import(join(mast, 'dist', p));
const { resolveConfig } = await m('store/config.js'); const { seedFromMainCheckout } = await m('store/seed.js'); const { runIndex } = await m('indexer/index.js');
const trees = ['seeded', 'full'].map((n) => join(base, n));
for (const t of trees) execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', t, `HEAD~${back}`]);
const [seeded, full] = trees.map((t) => resolveConfig({ projectRoot: t }));
seedFromMainCheckout(seeded);
for (const [c, o] of [[seeded, { incremental: true }], [full, { incremental: false }]]) { const a = performance.now(); const r = await runIndex(c, o); console.log(c.resolved_project_root.split('/').pop(), Math.round(performance.now() - a), 'ms indexed', r.filesIndexed, 'pending', r.edgeRepairsPending, 'errors', r.parseErrors, r.writeErrors); }
console.log(execFileSync('node', [process.env.DUMP, mast, seeded.resolved_state_dir, full.resolved_state_dir], { maxBuffer: 1 << 28 }).toString().slice(0, 3000));
