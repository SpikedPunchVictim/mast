// usage: first-questions.mjs <build> <repo> <index to copy> <scratch folder> <symbol> <query> <file>
// A new server on a fresh copy of an index: edit <file>, ask at once who calls <symbol>, then search, then edit and ask twice more.
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { join } from 'node:path';
const [build, repo, index, scratch, symbol, query, file] = process.argv.slice(2); const req = createRequire(join(build, 'package.json'));
const { Client } = await import(req.resolve('@modelcontextprotocol/sdk/client/index.js')); const { StdioClientTransport } = await import(req.resolve('@modelcontextprotocol/sdk/client/stdio.js'));
mkdirSync(scratch, { recursive: true }); const state = mkdtempSync(join(scratch, 'state-')); cpSync(index, state, { recursive: true, mode: 2 });
const c = new Client({ name: 'x', version: '1' }); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ask = async (name, args) => { const t = performance.now(); const r = await c.callTool({ name, arguments: args }); const m = /"pending_edge_repairs_naming_symbol": *(\d+)/.exec(r.content[0].text); return `${Math.round(performance.now() - t)}${m && m[1] !== '0' ? '/' + m[1] : ''}${r.isError ? 'E' : ''}${r.content.length > 1 ? 'N' : ''}`; };
let i = 0; const edit = () => { appendFileSync(join(repo, file), `\nexport function Fq${process.pid}n${i++}(): number { return ${i}; }\n`); };
try { await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(build, 'dist/cli/index.js'), 'serve'], cwd: repo, env: { ...process.env, MAST_STATE_DIR: state }, stderr: 'ignore' }));
  edit(); const first = await ask('mast_callers', { symbol }); const search = await ask('mast_search', { query }); await wait(1500); const rest = [];
  for (let k = 0; k < 2; k++) { edit(); rest.push(await ask('mast_callers', { symbol })); await wait(1500); }
  console.log(build.split('/').at(-1).padEnd(6), 'first', first, '| search', search, '| next', rest.join(' '));
} finally { await c.close(); execFileSync('git', ['-C', repo, 'checkout', '-q', '--', file]); rmSync(state, { recursive: true, force: true }); }
