// Throwaway spike (ADR 024, T-9): where the time after one edited file goes, on an index with nothing left waiting.
// usage: node one-edit.mjs <mast dir> <repo with an index> <worktree path> [file...]
import { execFileSync } from 'node:child_process'; import { appendFileSync } from 'node:fs'; import { join } from 'node:path';
const [, , mast, repo, tree, ...files] = process.argv; const m = (p) => import(join(mast, 'dist', p));
const { resolveConfig } = await m('store/config.js'); const { runIndex } = await m('indexer/index.js');
const { createTurns } = await m('mcp/turns.js'); const { openServedRoot } = await m('mcp/root-index.js');
const { measureFreshness } = await m('indexer/freshness.js'); const { openDatabase } = await m('graph/db.js');
const git = (...a) => execFileSync('git', ['-C', repo, ...a]).toString();
const timed = async (label, work) => { const c = process.cpuUsage(); const t = performance.now(); const r = await work(); const u = process.cpuUsage(c); console.log(`  ${label}: ${Math.round(performance.now() - t)} ms, cpu ${Math.round((u.user + u.system) / 1000)}`); return r; };
git('worktree', 'add', '-q', '--detach', tree, 'HEAD');
try {
  const config = resolveConfig({ projectRoot: tree }); const root = await openServedRoot(config, createTurns());
  await timed('prepare', () => root.prepare());
  const db = openDatabase(config.resolved_state_dir);
  const search = (q) => root.tools.get('mast_search').handler({ query: q }, {});
  for (let i = 0; i < 2; i++) await timed('walk and compare, nothing changed', () => measureFreshness(config, db));
  for (let i = 0; i < 2; i++) await timed('search itself', () => search('config'));
  for (const [i, f] of files.entries()) {
    console.log(f);
    appendFileSync(join(tree, f), `\nexport function spikeA${i}(): number { return 1; }\n`);
    const r = await timed('index run', () => runIndex(config, { incremental: true, edgeRepairBudgetMs: 0, onFilesWritten: () => { files_ = performance.now(); } }));
    console.log('   phases', JSON.stringify(Object.fromEntries(Object.entries(r.phaseMs).map(([k, v]) => [k, Math.round(v)]))), 'total', Math.round(r.durationMs), 'left waiting', r.edgeRepairsPending);
    appendFileSync(join(tree, f), `\nexport function spikeB${i}(): number { return 1; }\n`);
    await timed('beforeQuery, for a search', () => root.beforeQuery('files'));
    const a = await timed('search itself', () => search(`spikeB${i}`)); console.log('   found', JSON.stringify(a).includes(`spikeB${i}`));
    await timed('beforeQuery again (what linking left)', () => root.beforeQuery());
  }
  await root.close(); await db.destroy();
} finally { git('worktree', 'remove', '--force', tree); }
process.exit(0);
var files_;
