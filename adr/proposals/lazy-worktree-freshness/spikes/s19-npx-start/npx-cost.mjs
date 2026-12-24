// usage: npx-cost.mjs <mast checkout, for the MCP client> <npm cache holding the package> <version> <indexed repo> [rounds]
// The same published mast started directly and through npx, in turns: start, first question, 150 questions, memory, and whether anything is left running.
import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { readdirSync, existsSync } from 'node:fs'; import { join } from 'node:path';
const [mast, cache, version, repo, rounds = '2'] = process.argv.slice(2); const req = createRequire(join(mast, 'package.json'));
const { Client } = await import(req.resolve('@modelcontextprotocol/sdk/client/index.js')); const { StdioClientTransport } = await import(req.resolve('@modelcontextprotocol/sdk/client/stdio.js'));
const spec = `@spikedpunch/mast@${version}`;
const cli = readdirSync(join(cache, '_npx')).map((d) => join(cache, '_npx', d, 'node_modules/@spikedpunch/mast/dist/cli/index.js')).find(existsSync);
const arms = { direct: [process.execPath, [cli, 'serve']], npx: ['npx', ['-y', spec, 'serve']], 'npx --offline': ['npx', ['-y', '--offline', spec, 'serve']] };
const asks = [['mast_search', { query: 'NestFactory' }], ['mast_callers', { symbol: 'isUndefined' }], ['mast_signature', { symbol: 'NestFactoryStatic.create' }], ['mast_exports', { file_path: 'packages/core/index.ts' }], ['mast_search', { query: 'inject provider scope', limit: 5 }]];
const at = (s, q) => s[Math.min(s.length - 1, Math.floor(q * s.length))]; const f = (n) => n.toFixed(1).padStart(7);
const processes = () => execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command=']).toString().split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length > 3);
const tree = (root) => { const all = processes(); const ids = new Set([String(root)]); for (let grew = true; grew;) { grew = false; for (const p of all) if (ids.has(p[1]) && !ids.has(p[0])) { ids.add(p[0]); grew = true; } } return all.filter((p) => ids.has(p[0])); };
async function run(name) {
  const [command, args] = arms[name]; const c = new Client({ name: 'x', version: '1' }); const t = new StdioClientTransport({ command, args, cwd: repo, env: { ...process.env, npm_config_cache: cache}, stderr: 'ignore' });
  const a = performance.now(); await c.connect(t); const connect = performance.now() - a; const b = performance.now(); await c.callTool({ name: 'mast_search', arguments: { query: 'NestFactory' } }); const first = performance.now() - b;
  const times = []; let errors = 0, bytes = 0; for (let i = 0; i < 150; i++) { const [tool, arg] = asks[i % asks.length]; const s = performance.now(); const r = await c.callTool({ name: tool, arguments: arg }); times.push(performance.now() - s); bytes += r.content[0].text.length; if (r.isError || /index_empty/.test(r.content[0].text)) { errors++; if (errors === 1) console.log(tool, r.content[0].text.slice(0, 200)); } }
  const family = tree(t.pid); const mb = family.reduce((n, p) => n + Number(p[2]), 0) / 1024; await c.close(); await new Promise((r) => setTimeout(r, 1500)); const alive = new Set(processes().map((p) => p[0])); const left = family.filter((p) => alive.has(p[0])).length;
  times.sort((x, y) => x - y); console.log(name.padEnd(14), 'ready', f(connect), 'ms | first question', f(first), '| 150 questions: median', f(at(times, 0.5)), 'p95', f(at(times, 0.95)), 'max', f(times.at(-1)), '| processes', family.length, Math.round(mb) + ' MB', '| left after close', left, '| errors', errors, '| answers', Math.round(bytes / 1024) + ' KB');
}
const names = Object.keys(arms); for (let r = 0; r < Number(rounds); r++) for (const n of r % 2 ? [...names].reverse() : names) await run(n);
