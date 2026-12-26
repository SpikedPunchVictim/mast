// usage: relink.mjs <build> <repo> <state> <n> <file>: SQL cost of each "who calls this?" after an edit, by statement
import { appendFileSync, openSync, readFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { dirname, join } from 'node:path'; import { fileURLToPath } from 'node:url';
const [mast, repo, state, n, file] = process.argv.slice(2); const req = createRequire(join(mast, 'package.json')); const here = dirname(fileURLToPath(import.meta.url));
const { Client } = await import(req.resolve('@modelcontextprotocol/sdk/client/index.js')); const { StdioClientTransport } = await import(req.resolve('@modelcontextprotocol/sdk/client/stdio.js'));
const log = join(state, 'relink.err'); const fd = openSync(log, 'w');
const t = new StdioClientTransport({ command: process.execPath, args: ['--import', join(here, '../s14-after-an-edit/sqlwin.mjs'), join(mast, 'dist/cli/index.js'), 'serve'], cwd: repo, env: { ...process.env, MAST_STATE_DIR: state }, stderr: fd });
const c = new Client({ name: 'x', version: '1' }); await c.connect(t); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const mark = async () => { const was = readFileSync(log, 'utf8').length; process.kill(t.pid, 'SIGUSR2'); await wait(300); return readFileSync(log, 'utf8').slice(was); };
await c.callTool({ name: 'mast_search', arguments: { query: 'createDecorator' } }); await wait(2000);
try { for (let i = 0; i < Number(n); i++) { await mark(); appendFileSync(join(repo, file), `\nexport function Rlk${process.pid}n${i}(): number { return ${i}; }\n`); const a = performance.now();
  const r = await c.callTool({ name: 'mast_callers', arguments: { symbol: 'ExtUri.basename' } }); const ms = performance.now() - a; const m = /"pending_edge_repairs_naming_symbol": *(\d+)/.exec(r.content[0].text);
  console.log(`=== question ${i}: ${Math.round(ms)} ms, unlinked ${m ? m[1] : 0}`); console.log((await mark()).split('\n').filter((l) => /^---|edges|EXEC|commit|begin/i.test(l)).slice(0, 14).map((l) => l.slice(0, 210)).join('\n')); await wait(6000); } }
finally { await c.close(); execFileSync('git', ['-C', repo, 'checkout', '-q', '--', file]); }
