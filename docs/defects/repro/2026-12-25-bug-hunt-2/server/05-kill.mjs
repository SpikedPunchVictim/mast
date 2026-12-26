// kill `mast serve` during its first index and after edits, by several signals; then see that nothing is left and a new server is right.
import { spawn } from 'node:child_process'; import { join } from 'node:path'; import { readdirSync, existsSync } from 'node:fs';
import { project, withServer, B, put, pause, mast, withServer as w } from './lib.mjs'; import { many } from './gen.mjs';
const l = await import(`${process.env.H}/repo/docs/defects/repro/2026-12-25-bug-hunt/lib.mjs`);
const N = 300; const CLI = join(B, 'dist/cli/index.js');
const count = async (repo) => l.withDb(l.cfg(repo), async (db) => { const c = async (t) => Number((await db.selectFrom(t).select((e) => e.fn.countAll().as('n')).executeTakeFirst()).n); return [await c('files'), await c('chunks'), await c('symbols'), await c('edges')].join('/'); });
const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }) + '\n' + JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mast_search', arguments: { query: 'fn1' } } }) + '\n';
const ref = project(many(N)); mast(ref, 'index'); console.log('reference files/chunks/symbols/edges', await count(ref));
for (const flags of [[], ['--watch']]) for (const how of ['SIGKILL', 'SIGTERM', 'SIGHUP', 'SIGINT', 'stdin', 'pipes']) for (const at of [600, 1000, 1600]) {
  const repo = project(many(N));
  const p = spawn(process.execPath, [CLI, 'serve', ...flags], { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'] }); let err = ''; p.stderr.on('data', (d) => { err += d; }); p.stdout.resume(); p.stdin.on('error', () => {});
  const done = new Promise((r) => p.on('exit', (c, s) => r(`${c ?? s}`))); p.stdin.write(init); await pause(at); const t = Date.now();
  if (how === 'stdin') p.stdin.end(); else if (how === 'pipes') { p.stdout.destroy(); p.stderr.destroy(); p.stdin.destroy(); } else p.kill(how);
  const code = await Promise.race([done, pause(20000).then(() => 'STILL RUNNING after 20 s')]); const ms = Date.now() - t; if (alive(p.pid)) p.kill('SIGKILL');
  const left = (existsSync(join(repo, '.mast')) ? readdirSync(join(repo, '.mast')) : ['NO STATE']).filter((x) => !/^(graph.db|config.json|index.json|file_manifest.json|import-settings.json|\.gitignore)$/.test(x));
  let first = ''; await withServer({ build: B, repo }, async ({ ask, log }) => { const s = Date.now(); const r = await ask('mast_search', { query: 'fn299' }); first = `${Date.now() - s}ms ${r.failed ? r.text : r.body.results[0]?.symbol_name + ' ' + r.notes.length}`; const e = await ask('mast_reindex', {}); if (e.failed) first += ' REINDEX ' + e.text.slice(0, 200); });
  console.log(flags.join() || 'lazy', how, at, 'exit', code, ms + 'ms', 'left', left.join(), '| next server', first, await count(repo), err.includes('Error') ? 'ERR ' + err.slice(0, 200) : '');
}
