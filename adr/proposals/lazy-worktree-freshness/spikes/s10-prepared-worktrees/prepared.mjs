// Throwaway spike (ADR 024, T-17): N worktrees exist, `mast serve --no-watch` starts, prepares them, and is then asked.
// usage: node prepared.mjs <mast dist dir> <repo with an index> <dir for worktrees> <N> <commits back>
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
  // While it prepares: a question about the main checkout every 2 s.
  const during = []; const done = new Map(); let peak = 0;
  const deadline = performance.now() + 280_000;
  while (done.size < n && performance.now() < deadline) {
    const a = await ask('mast_search', { query: 'config' }); during.push(a.ms); if (a.error) console.log('home error', a.text.slice(0, 200));
    peak = Math.max(peak, usage().rssMb);
    for (const [i, t] of trees.entries()) if (!done.has(i) && isLinked(t)) { done.set(i, at()); console.log(`worktree ${i} indexed at ${at()} s, server CPU ${cpuSeconds().toFixed(1)} s`); }
    await sleep(2_000);
  }
  console.log(`prepared ${done.size} of ${n}; main checkout asked ${during.length} times meanwhile: ${stats(during)}; peak ${peak} MB`);
  const first = []; let refused = 0; let warned = 0;
  for (const t of trees) { const a = await ask('mast_search', { query: 'config', root: t }); first.push(a.ms); if (a.error) refused++; else if (a.behind) warned++; }
  console.log(`first question in each: ${first.join(' ')} ms; refused ${refused}, warned ${warned}`);
  const callers = []; for (const t of trees) callers.push((await ask('mast_callers', { symbol: 'config', root: t })).ms);
  console.log(`then "who calls": ${callers.join(' ')} ms`);
  const file = git(trees[0], 'ls-files', '*.ts').split('\n').find((f) => !f.endsWith('.d.ts') && !/test|fixture/.test(f));
  const edited = []; let silent = 0; let flagged = 0;
  for (const [i, t] of trees.entries()) {
    writeFileSync(join(t, file), `${readFileSync(join(t, file), 'utf8')}\nexport function spikeOnly${i}(): number { return ${i}; }\n`);
    const own = await ask('mast_search', { query: `spikeOnly${i}`, root: t }); edited.push(own.ms);
    if (!own.text.includes(`spikeOnly${i}(`)) { if (own.error || own.behind) flagged++; else silent++; }
  }
  console.log(`after one edited file: ${edited.join(' ')} ms; silently wrong ${silent}, refused or warned ${flagged}`);
  const c = cpuSeconds(); await sleep(10_000); console.log('CPU over 10 idle s:', (cpuSeconds() - c).toFixed(2), JSON.stringify(usage()));
} finally {
  server.stdin.end(); await new Promise((r) => { server.once('exit', r); setTimeout(r, 15_000); }); server.kill();
  for (const t of trees) git(repo, 'worktree', 'remove', '--force', t);
  rmSync(base, { recursive: true, force: true });
  const lines = log.split('\n').filter((l) => /could not|fail|error/i.test(l)); if (lines.length) console.log('server log:', lines.slice(0, 5).join('\n'));
}
