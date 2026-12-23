// CPU one `mast serve --no-watch` uses while nobody asks, with N recently used worktrees. usage: idle.mjs <dist> <repo> <dir for worktrees> <N>
import { execFileSync, spawn } from 'node:child_process'; import { join } from 'node:path';
const [, , dist, repo, base, n] = process.argv; const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: ['ignore', 'pipe', 'ignore'] });
const trees = Array.from({ length: Number(n) }, (_, i) => join(base, `idle${i}`)); for (const t of trees) git('worktree', 'add', '-q', '--detach', t, 'HEAD~10');
const s = spawn('node', [join(dist, 'cli/index.js'), 'serve', '--no-watch'], { cwd: repo, stdio: ['pipe', 'ignore', 'ignore'] }); const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
s.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'spike', version: '0' } } })}\n`);
const cpu = () => { const [m, x] = execFileSync('ps', ['-o', 'time=', '-p', String(s.pid)]).toString().trim().split(':'); return Number(m) * 60 + Number(x); };
try { const t0 = Date.now(); let last = cpu(); const row = []; while (Date.now() - t0 < 210_000) { await sleep(10_000); const c = cpu(); row.push((c - last).toFixed(2)); last = c; } console.log('CPU seconds in each 10 s:', row.join(' ')); }
finally { s.stdin.end(); await Promise.race([new Promise((r) => { s.on('exit', r); }), sleep(20_000)]); for (const t of trees) git('worktree', 'remove', '--force', t); process.exit(0); }
