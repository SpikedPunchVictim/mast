// usage: rounds.mjs <mast> <repo> <state> <n> <file>: n times edit <file>, then at once ask who calls something
import { appendFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { join } from 'node:path';
const [mast, repo, state, n, file] = process.argv.slice(2); const req = createRequire(join(mast, 'package.json'));
const { Client } = await import(req.resolve('@modelcontextprotocol/sdk/client/index.js')); const { StdioClientTransport } = await import(req.resolve('@modelcontextprotocol/sdk/client/stdio.js'));
const c = new Client({ name: 'x', version: '1' }); await c.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', new URL('./profmain.mjs', import.meta.url).pathname, join(mast, 'dist/cli/index.js'), 'serve'], cwd: repo, env: { ...process.env, MAST_STATE_DIR: state }, stderr: 'inherit' }));
const ask = async (name, args) => { const t = performance.now(); const r = await c.callTool({ name, arguments: args }); const m = /"pending_edge_repairs_naming_symbol": *(\d+)/.exec(r.content[0].text); return Math.round(performance.now() - t) + (m ? '/' + m[1] : '/0') + (r.content.length > 1 ? 'N' : ''); };
await ask('mast_search', { query: 'createDecorator' }); const out = [];
for (let i = 0; i < Number(n); i++) { appendFileSync(join(repo, file), `\nexport function Rnd${process.pid}n${i}(): number { return ${i}; }\n`); process.kill(c.transport.pid, 'SIGUSR2'); await new Promise((r) => setTimeout(r, 50)); console.error('=== EDIT ' + i); const got = await ask('mast_callers', { symbol: 'ExtUri.basename' }); process.kill(c.transport.pid, 'SIGUSR2'); await new Promise((r) => setTimeout(r, 50)); console.error('=== answered ' + got); out.push(got); await new Promise((r) => setTimeout(r, 1500)); }
await new Promise((r) => setTimeout(r, 3000));
console.log(file.split('/').at(-1), 'callers after each edit, ms:', out.join(' '), '| MB', Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(c.transport.pid)]).toString()) / 1024));
await c.close(); execFileSync('git', ['-C', repo, 'checkout', '-q', '--', file]);
