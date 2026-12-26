// D368, D374, D396: a real server through a renamed folder and edits of mast.config.json, with and without --watch.
// usage: BUILD=<mast checkout with dist/> node settings-while-running.mjs
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const cli = join(process.env.BUILD ?? process.cwd(), 'dist/cli/index.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (name, ok) => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', name); };
for (const flags of [[], ['--watch']]) {
  const root = mkdtempSync(join(tmpdir(), 'mast-settings-'));
  mkdirSync(join(root, 'src/old'), { recursive: true });
  writeFileSync(join(root, 'src/a.ts'), 'export function target() { return 1; }\n');
  writeFileSync(join(root, 'src/old/b.ts'), "import { target } from '../a.js';\nexport function callsIt() { return target(); }\n");
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'serve', ...flags], cwd: root, stderr: 'pipe' });
  let err = ''; transport.stderr?.on('data', (d) => { err += d; });
  const client = new Client({ name: 't', version: '1' }); await client.connect(transport);
  const ask = async (tool = 'mast_callers', args = { symbol: 'target' }) => { const r = await client.callTool({ name: tool, arguments: args }); return r.content.map((c) => c.text).join('\n'); };
  const until = async (ok) => { let a; for (let i = 0; i < 60; i++) { a = await ask(); if (ok(a)) return true; await wait(250); } return false; };
  const n = flags.join(' ') || '(default)';
  if (flags.length) { for (let i = 0; i < 80 && !err.includes('watching for changes'); i++) await wait(250); }
  check(`${n} finds the caller`, await until((a) => a.includes('src/old/b.ts')));
  renameSync(join(root, 'src/old'), join(root, 'src/new'));
  check(`${n} follows a renamed folder`, await until((a) => a.includes('src/new/b.ts') && !a.includes('src/old/b.ts')));
  // A typo for longer than three tries of a batch, an edit meanwhile, and the typo undone.
  writeFileSync(join(root, 'mast.config.json'), '{'); await wait(300);
  writeFileSync(join(root, 'src/late.ts'), "import { target } from './a.js';\nexport function late() { return target(); }\n"); await wait(4000);
  rmSync(join(root, 'mast.config.json'));
  check(`${n} finds an edit made while the config was broken`, (await ask()).includes('src/late.ts'));
  writeFileSync(join(root, 'mast.config.json'), JSON.stringify({ exclude_patterns: ['src/new/**'] }));
  check(`${n} leaves out a new exclude at the next question`, !(await ask()).includes('callsIt'));
  writeFileSync(join(root, 'src/c.ts'), "export const x = 1;\n"); await wait(1500);
  check(`${n} still leaves it out after another edit`, !(await ask()).includes('callsIt'));
  check(`${n} mast_status says lazy`, (await ask('mast_status', {})).includes('"watch_mode":"lazy"'));
  rmSync(join(root, 'mast.config.json'));
  check(`${n} takes it back`, (await ask()).includes('callsIt'));
  writeFileSync(join(root, 'mast.config.json'), '{'); const r = await client.callTool({ name: 'mast_callers', arguments: { symbol: 'target' } });
  check(`${n} names a broken config`, r.isError === true && r.content[0].text.includes('mast.config.json is not valid JSON'));
  if (flags.length) check(`${n} says that it stopped watching`, err.includes('the settings changed'));
  const pid = transport.pid; await client.close(); await wait(500);
  let alive = true; try { process.kill(pid, 0); } catch { alive = false; } check(`${n} ends when the client leaves`, !alive);
  rmSync(root, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
