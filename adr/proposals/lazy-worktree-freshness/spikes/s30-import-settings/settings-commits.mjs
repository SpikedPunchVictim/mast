// Real commits that touch tsconfig.json, package.json or pnpm-workspace.yaml, indexed one at a time;
// then the graph is compared with a full index of the last one.
// usage: node settings-commits.mjs <build> <checkout it may change> <commits> <empty folder> <dumpcmp.py>
import { execFileSync, spawnSync } from 'node:child_process';
const [build, repo, count, out, compare] = process.argv.slice(2);
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
const index = (state, ...a) => {
  const from = performance.now();
  const run = spawnSync(process.execPath, [`${build}/dist/cli/index.js`, 'index', repo, '--state-dir', `${out}/${state}`, ...a], { encoding: 'utf8', env: { ...process.env, MAST_SETTINGS_LOG: '1' } });
  if (run.status !== 0) throw new Error(run.stderr.slice(-1500));
  return { ms: Math.round(performance.now() - from), marked: (run.stderr + run.stdout).split('\n').filter((l) => /settings/i.test(l)).join(' ').slice(0, 160) };
};
const head = git('rev-parse', 'HEAD');
const commits = git('log', '--first-parent', '--format=%H', `-${count}`, '--', '*tsconfig*.json', '*package.json', 'pnpm-workspace.yaml').split('\n').reverse();
try {
  git('checkout', '-q', '--detach', `${commits[0]}^1`);
  index('replayed');
  for (const c of commits) {
    git('checkout', '-q', '--detach', `${c}^1`); index('replayed', '--incremental');
    git('checkout', '-q', '--detach', c); const { ms, marked } = index('replayed', '--incremental');
    if (marked) console.log(c.slice(0, 9), `${ms} ms`, marked);
  }
  index('full');
  const r = spawnSync('python3', ['-I', compare, `${out}/replayed/graph.db`, `${out}/full/graph.db`], { encoding: 'utf8' });
  console.log(`${commits.length} commits:`, (r.stdout + r.stderr).trim().slice(0, 1500));
} finally { git('checkout', '-q', '--detach', head); }
