// Throwaway spike (ADR 024, T-17): is a worktree prepared in the background the same graph as a full index of it?
// Pretends that questions keep arriving, so the run pauses and resumes throughout.
// usage: DUMP=<dump.mjs> node prepared-equal.mjs <mast dir> <repo with an index> <base dir> <commits back>
import { execFileSync } from 'node:child_process'; import { join } from 'node:path';
const [, , mast, repo, base, back] = process.argv; const m = (p) => import(join(mast, 'dist', p));
const { resolveConfig } = await m('store/config.js'); const { runIndex } = await m('indexer/index.js');
const { createTurns } = await m('mcp/turns.js'); const { createServedRoots } = await m('mcp/served-roots.js');
const { openServedRoot } = await m('mcp/root-index.js'); const { createWorktreePreparer } = await m('mcp/worktree-preparer.js');
const git = (...a) => execFileSync('git', ['-C', repo, 'worktree', ...a], { stdio: 'ignore' });
const [prepared, full] = ['prepared', 'full'].map((n) => join(base, n));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
try {
  git('add', '-q', '--detach', prepared, `HEAD~${back}`);
  const turns = createTurns(); const others = createServedRoots((c) => openServedRoot(c, turns));
  let asking = true; let asked = 0;
  const questions = (async () => { while (asking) { await turns.awaited(() => sleep(150)); asked++; await sleep(300); } })();
  const t = performance.now();
  await createWorktreePreparer({ homeConfig: resolveConfig({ projectRoot: repo }), others, turns, onWarn: (w) => console.log(w) }).look();
  asking = false; await questions; await others.closeAll();
  console.log(`prepared in ${Math.round(performance.now() - t)} ms, paused for ${asked} questions`);
  git('add', '-q', '--detach', full, `HEAD~${back}`);
  const [a, b] = [prepared, full].map((p) => resolveConfig({ projectRoot: p }));
  await runIndex(b, { incremental: false });
  console.log(execFileSync('node', [process.env.DUMP, mast, a.resolved_state_dir, b.resolved_state_dir], { maxBuffer: 1 << 28 }).toString().slice(0, 3000));
} finally { for (const p of [prepared, full]) try { git('remove', '--force', p); } catch { /* never made */ } }
process.exit(0);
