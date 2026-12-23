// Throwaway spike (ADR 024, T-17): N worktrees exist, `mast serve --no-watch` starts, prepares them, and is then asked.
// usage: node server-edits.mjs <mast dist dir> <repo with an index> <dir for worktrees> <N> <commits back>
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [, , dist, repo, base, nArg, backArg] = process.argv;
const n = Number(nArg);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }).toString().trim();
const trees = [];
for (let i = 0; i < n; i++) { const t = join(base, `t${i}`); git(repo, 'worktree', 'add', '-q', '--detach', t, `HEAD~${backArg}`); trees.push(t); }
const server = spawn('node', [join(dist, 'cli/index.js'), 'serve', '--no-watch'], { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'] });
let buffer = ''; let id = 0; const waiting = new Map(); let log = '';
server.stderr.on('data', (d) => { log += d; });
server.stdout.on('data', (d) => {
  buffer += d;
  for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) {
    const m = JSON.parse(buffer.slice(0, i)); waiting.get(m.id)?.(m); waiting.delete(m.id);
  }
});
const rpc = (method, params) => new Promise((resolve) => { const me = ++id; waiting.set(me, resolve); server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: me, method, params })}\n`); });
const ask = async (name, args) => {
  const t = performance.now(); const r = await rpc('tools/call', { name, arguments: args });
  return { ms: Math.round(performance.now() - t), text: (r.result?.content ?? []).map((c) => c.text).join('\n') || JSON.stringify(r.error), error: r.result?.isError === true || r.error !== undefined, behind: /may miss recent changes/.test(JSON.stringify(r)) };
};
const usage = () => {
  const [rss, time] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(server.pid)]).toString().trim().split(/\s+/);
  const files = execFileSync('/usr/sbin/lsof', ['-p', String(server.pid)]).toString().split('\n');
  return { rssMb: Math.round(Number(rss) / 1024), cpu: time, openFiles: files.length - 2, sqlite: files.filter((l) => /graph\.db/.test(l)).length, fsevents: files.filter((l) => /fsevents/i.test(l)).length, kqueues: files.filter((l) => /KQUEUE/.test(l)).length };
};
const cpuSeconds = () => { const p = execFileSync('ps', ['-o', 'time=', '-p', String(server.pid)]).toString().trim().split(':').map(Number); return p.reduce((t, x) => t * 60 + x, 0); };
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); return `median ${s[s.length >> 1]} ms, max ${s.at(-1)} ms`; };
const stamp = (t) => { try { return JSON.parse(readFileSync(join(t, '.mast', 'index.json'), 'utf8')); } catch { return null; } };
const isFilesDone = (t) => { const s = stamp(t); return s !== null && s.awaiting_first_run === undefined; };
const isLinked = (t) => isFilesDone(t) && stamp(t).awaiting_links === undefined;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
try {
  const t0 = performance.now(); const at = () => ((performance.now() - t0) / 1000).toFixed(1);
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'spike', version: '0' } });
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const pending = (t) => { try { return Number(execFileSync('sqlite3', [join(t, '.mast/graph.db'), 'select count(*) from edge_repair_pending'], { stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return -1; } };
  const deadline = performance.now() + 280_000;
  while (performance.now() < deadline && !trees.every((t) => isLinked(t) && pending(t) === 0)) await sleep(3_000);
  console.log(`prepared, and nothing left waiting, after ${at()} s: ${trees.map((t) => `${isLinked(t)}/${pending(t)}`).join(' ')}`);
  for (const t of trees) for (const name of ['mast_search', 'mast_callers']) { const a = await ask(name, name === 'mast_search' ? { query: 'config', root: t } : { symbol: 'config', root: t }); console.log(`first ${name}: ${a.ms} ms`); }
  const files = git(trees[0], 'ls-files', 'packages/cli/src/*.ts').split('\n').filter((f) => !/test|\.d\.ts/.test(f)).filter((_, i) => i % 60 === 30).slice(0, 10);
  const times = { mast_search: [], mast_callers: [] }; let silent = 0; let flagged = 0;
  for (const [i, f] of files.entries()) for (const name of ['mast_search', 'mast_callers']) {
    const t = trees[i % n]; const fn = `spike${name === 'mast_search' ? 'S' : 'C'}${i}`;
    writeFileSync(join(t, f), `${readFileSync(join(t, f), 'utf8')}\nexport function ${fn}(): number { return 1; }\nexport function ${fn}User(): number { return ${fn}(); }\n`);
    const a = await ask(name, name === 'mast_search' ? { query: fn, root: t } : { symbol: fn, root: t }); times[name].push(a.ms);
    if (!a.text.includes(name === 'mast_search' ? `${fn}(` : `${fn}User`)) { if (a.error || a.behind) flagged++; else { silent++; console.log('MISSING, SILENT', name, a.text.slice(0, 300)); } }
  }
  for (const [name, xs] of Object.entries(times)) console.log(`${name} after one edit: ${xs.join(' ')} ms; ${stats(xs)}`);
  console.log(`silently wrong ${silent}, refused or warned ${flagged}, of ${2 * files.length}`);
} finally {
  server.stdin.end(); await new Promise((r) => { server.once('exit', r); setTimeout(r, 15_000); }); server.kill();
  for (const t of trees) git(repo, 'worktree', 'remove', '--force', t);
  rmSync(base, { recursive: true, force: true });
  const lines = log.split('\n').filter((l) => /could not|fail|error/i.test(l)); if (lines.length) console.log('server log:', lines.slice(0, 5).join('\n'));
}
