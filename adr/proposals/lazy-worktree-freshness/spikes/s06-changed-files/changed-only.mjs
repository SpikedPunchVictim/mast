// Usage: <mast> <repo at the other commit> <state: fresh copy of the index> . Index the changed files, repair nothing.
import { join } from 'node:path';
const [m, repo, st] = process.argv.slice(2); const imp = (p) => import(join(m, 'dist', p));
const { runIndex } = await imp('indexer/index.js'); const { resolveConfig } = await imp('store/config.js');
const r = await runIndex(resolveConfig({ projectRoot: repo, stateDirOverride: st }), { incremental: true, edgeRepairBudgetMs: 0 });
if (r.filesSkipped === 0) throw new Error('indexed everything: not a catch-up');
console.log(`${r.durationMs} ms, ${r.filesIndexed} indexed, ${r.filesReResolved} resolved again, ${r.edgeRepairsPending} waiting, phases ${JSON.stringify(r.phaseMs)}`);
