// Throwaway spike (ADR 024, T-17): what preparing N worktrees costs when nobody asks anything.
// Prints, every 5 s: server CPU, and per worktree its state and how many files still wait for their links.
// usage: node timeline.mjs <mast dist dir> <repo with an index> <dir for worktrees> <N> <commits back> <seconds>
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const [, , dist, repo, base, n, back, seconds] = process.argv;
const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
const trees = Array.from({ length: Number(n) }, (_, i) => join(base, `t${i}`));
for (const t of trees) git('worktree', 'add', '-q', '--detach', t, `HEAD~${back}`);
const server = spawn('node', [join(dist, 'cli/index.js'), 'serve', '--no-watch'], { cwd: repo, stdio: ['pipe', 'ignore', 'pipe'] });
let log = ''; server.stderr.on('data', (d) => { log += d; });
const cpu = () => execFileSync('ps', ['-o', 'time=', '-p', String(server.pid)]).toString().trim();
const pending = (d) => { try { return execFileSync('sqlite3', ['-readonly', join(d, '.mast/graph.db'), 'select count(*) from edge_repair_pending'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return '-'; } };
const state = (d) => { try { const s = JSON.parse(readFileSync(join(d, '.mast/index.json'), 'utf8')); return s.awaiting_first_run !== undefined ? 'copied' : s.awaiting_links !== undefined ? 'files' : 'linked'; } catch { return 'none'; } };
const t0 = Date.now(); let calm = 0;
while (Date.now() - t0 < Number(seconds) * 1000 && calm < 2) {
  await new Promise((r) => { setTimeout(r, 5_000); });
  const each = trees.map((t) => `${state(t)}/${pending(t)}`);
  console.log(`${Math.round((Date.now() - t0) / 1000)}s cpu ${cpu()} home pending ${pending(repo)} | ${each.join(' | ')}`);
  calm = each.every((e) => e === 'linked/0' || e === 'linked/-') ? calm + 1 : 0;
}
server.stdin.end(); await new Promise((r) => { server.once('exit', r); setTimeout(r, 30_000); }); server.kill();
for (const t of trees) git('worktree', 'remove', '--force', t);
rmSync(base, { recursive: true, force: true });
console.log(log.split('\n').slice(0, 8).join('\n'));
