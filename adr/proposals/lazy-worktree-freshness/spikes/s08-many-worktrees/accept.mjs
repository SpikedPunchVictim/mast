// Throwaway spike (ADR 024, T-11): one real `mast serve` over stdio, N worktrees asked through `root`.
// usage: node accept.mjs <mast dist dir> <repo with an index> <dir for worktrees> <N> <commits back>
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [, , dist, repo, base, nArg, backArg] = process.argv;
const n = Number(nArg);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }).toString().trim();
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
const trees = [];
try {
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'spike', version: '0' } });
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  console.log('home status', (await ask('mast_status', {})).ms, 'ms', JSON.stringify(usage()));
  for (let i = 0; i < n; i++) { const t = join(base, `t${i}`); git(repo, 'worktree', 'add', '-q', '--detach', t, `HEAD~${backArg}`); trees.push(t); }
  const file = git(trees[0], 'ls-files', '*.ts').split('\n').find((f) => !f.endsWith('.d.ts') && !/test|fixture/.test(f));
  const each = []; const first = []; const warm = []; const edited = []; let wrong = 0; let warned = 0; let refused = 0; let behind = 0; let errors = 0;
  for (const [i, t] of trees.entries()) { const c = cpuSeconds(); const a = await ask('mast_search', { query: 'config', root: t }); first.push(a.ms); each.push(`${(a.ms / 1000).toFixed(1)}s/${(cpuSeconds() - c).toFixed(1)}cpu`); if (a.behind) behind++; if (a.error) { errors++; console.log('error', i, a.text.slice(0, 200)); } }
  console.log(`first question in each of ${n} worktrees ${backArg} commits back: ${stats(first)}; ${behind} said the index was behind; ${errors} errors`);
  console.log('each, in order, elapsed and server CPU:', each.join(' '));
  await new Promise((r) => { setTimeout(r, 3_000); });
  for (const t of trees) warm.push((await ask('mast_search', { query: 'config', root: t })).ms);
  console.log(`same question again, nothing changed: ${stats(warm)}`);
  for (const [i, t] of trees.entries()) writeFileSync(join(t, file), `${readFileSync(join(t, file), 'utf8')}\nexport function spikeOnly${i}(): number { return ${i}; }\n`);
  for (const [i, t] of trees.entries()) {
    const own = await ask('mast_search', { query: `spikeOnly${i}`, root: t }); edited.push(own.ms);
    const other = await ask('mast_search', { query: `spikeOnly${i}`, root: trees[(i + 1) % n] });
    if (!own.text.includes(`spikeOnly${i}(`)) { if (own.error) refused++; else if (own.behind) warned++; else wrong++; console.log(own.error ? 'REFUSED' : own.behind ? 'MISSING, WARNED' : 'MISSING, SILENT', i, own.ms, 'ms', own.text.slice(-260)); }
    if (n > 1 && other.text.includes(`spikeOnly${i}(`)) { wrong++; console.log('BLEED', i); }
  }
  console.log(`after one edited file: ${stats(edited)}; silently wrong: ${wrong}, wrong but warned: ${warned}, refused: ${refused}, of ${2 * n}`);
  const together = performance.now(); const all = await Promise.all(trees.map((t) => ask('mast_callers', { symbol: 'config', root: t })));
  console.log(`all ${n} at once: ${Math.round(performance.now() - together)} ms, errors ${all.filter((a) => a.error).length}`);
  await new Promise((r) => { setTimeout(r, 4_000); });
  const before = usage(); await new Promise((r) => { setTimeout(r, 10_000); });
  console.log('idle, 10 s apart', JSON.stringify(before), JSON.stringify(usage()));
  console.log('foreign root:', (await ask('mast_status', { root: '/usr' })).text.slice(0, 120));
  console.log('SQLITE_BUSY in the log:', /SQLITE_BUSY/.test(log), '| worktrees listed:', trees.filter((t) => existsSync(join(t, '.mast', 'index.json'))).length);
} finally {
  server.stdin.end(); await new Promise((r) => { server.once('exit', r); setTimeout(r, 5_000); }); server.kill();
  for (const t of trees) git(repo, 'worktree', 'remove', '--force', t);
  rmSync(base, { recursive: true, force: true });
  const lines = log.split('\n').filter((l) => /could not|fail|error/i.test(l)); if (lines.length) console.log('server log:', lines.slice(0, 5).join('\n'));
}
