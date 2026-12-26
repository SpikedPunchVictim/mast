// An exclude added to mast.config.json while `mast serve` runs; and whether a server records metrics.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const H = process.env.H;
const { withServer, pause } = await import(H + '/repo/eval-suite/workbench.mjs');
const repo = mkdtempSync(join(process.env.TMPDIR, 's6-'));
mkdirSync(join(repo, 'src')); mkdirSync(join(repo, 'gen'));
writeFileSync(join(repo, 'src/a.ts'), 'export function keptThing(){ return 1 }\n');
writeFileSync(join(repo, 'gen/g.ts'), 'export function generatedThing(){ return 1 }\n');
execFileSync(process.execPath, [H + '/build/dist/cli/index.js', 'index', repo]);
const state = join(repo, '.mast');
await withServer({ build: H + '/build', repo, state }, async (s) => {
  const ask = async (label) => {
    const raw = await s.ask('mast_search', { query: 'generatedThing' });
    const st = await s.ask('mast_status', {});
    console.log(label, 'search:', JSON.stringify(raw).slice(0, 330));
    console.log(label, 'status:', JSON.stringify(st).slice(0, 900));
  };
  await ask('before');
  writeFileSync(join(repo, 'mast.config.json'), '{"exclude_patterns":["gen/**"]}\n');
  await pause(1500);
  await ask('after config');
  console.log('reindex:', JSON.stringify(await s.ask('mast_reindex', {})).slice(0, 500));
  await ask('after mast_reindex');
});
console.log('metrics rows from the server:', execFileSync('sqlite3', [join(state, 'graph.db'), 'select count(*) from metrics']).toString().trim());
console.log(execFileSync(process.execPath, [H + '/build/dist/cli/index.js', 'status', repo]).toString());
