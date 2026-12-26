// usage: ask-change.mjs <mast> <repo> <state> <file> <from> <to> <symbol...>
// Asks a running server who calls each symbol, straight after one signature in <file> changed, and again after it was put back.
import { readFileSync, writeFileSync } from 'node:fs'; import { join } from 'node:path'; import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
const [mast, repo, state, file, from, to, ...symbols] = process.argv.slice(2);
const load = (p) => import(createRequire(join(mast, 'package.json')).resolve(p));
const { Client } = await load('@modelcontextprotocol/sdk/client/index.js'); const { StdioClientTransport } = await load('@modelcontextprotocol/sdk/client/stdio.js');
const at = join(repo, file); const before = readFileSync(at, 'utf8'); if (before.split(from).length !== 2) throw new Error(`"${from}" is not there exactly once`);
const c = new Client({ name: 'x', version: '1' });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(mast, 'dist/cli/index.js'), 'serve'], cwd: repo, env: { ...process.env, MAST_STATE_DIR: state }, stderr: 'ignore' }));
const ask = async (when, symbol) => { const t = performance.now(); const r = await c.callTool({ name: 'mast_callers', arguments: { symbol, file_path: file } }, undefined, { timeout: 120_000 }); const b = JSON.parse(r.content[0].text);
  console.log(when.padEnd(8), String(Math.round(performance.now() - t)).padStart(6), 'ms', symbol, JSON.stringify({ verified: b.summary?.verified_count, waiting: b.pending_edge_repairs, naming: b.pending_edge_repairs_naming_symbol })); };
try {
  for (const s of symbols) await ask('warm', s);
  for (const [when, text] of [['changed', before.replace(from, to)], ['undone', before]]) { writeFileSync(at, text); for (const s of symbols) await ask(when, s); await new Promise((r) => setTimeout(r, 6000)); }
  console.log('server memory MB', Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(c.transport.pid)])) / 1024));
} finally { writeFileSync(at, before); await c.close(); }
