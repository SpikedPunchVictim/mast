// usage: TOOL=mast_callers ask-tool.mjs <mast> <repo> <state> <file> <symbol...>: prints what the tool answers, lists cut to two
import { join } from 'node:path'; import { createRequire } from 'node:module';
const [mast, repo, state, file, ...symbols] = process.argv.slice(2);
const load = (p) => import(createRequire(join(mast, 'package.json')).resolve(p));
const { Client } = await load('@modelcontextprotocol/sdk/client/index.js'); const { StdioClientTransport } = await load('@modelcontextprotocol/sdk/client/stdio.js');
const c = new Client({ name: 'x', version: '1' });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(mast, 'dist/cli/index.js'), 'serve'], cwd: repo, env: { ...process.env, MAST_STATE_DIR: state }, stderr: 'ignore' }));
for (const symbol of symbols) { const r = await c.callTool({ name: process.env.TOOL, arguments: { symbol, file_path: file } }, undefined, { timeout: 120000 });
  const b = JSON.parse(r.content[0].text); for (const k of Object.keys(b)) if (Array.isArray(b[k])) b[k] = { count: b[k].length, first: b[k].slice(0, 2) }; console.log('##', symbol, JSON.stringify(b, null, 1).slice(0, 1800)); }
await c.close();
