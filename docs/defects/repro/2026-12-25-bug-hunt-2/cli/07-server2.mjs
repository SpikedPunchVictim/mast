import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const H = process.env.H;
const { withServer, pause } = await import(H + '/repo/eval-suite/workbench.mjs');
const mast = (...a) => execFileSync(process.execPath, [H + '/build/dist/cli/index.js', ...a], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const make = (config) => {
  const repo = mkdtempSync(join(process.env.TMPDIR, 's7-'));
  mkdirSync(join(repo, 'src')); mkdirSync(join(repo, 'gen'));
  writeFileSync(join(repo, 'src/a.ts'), 'export function keptThing(){ return 1 }\n');
  writeFileSync(join(repo, 'gen/g.ts'), 'export function generatedThing(){ return 1 }\n');
  if (config) writeFileSync(join(repo, 'mast.config.json'), JSON.stringify(config));
  console.log(mast('index', repo));
  return repo;
};
const hits = async (s, q = 'generatedThing') => { const r = await s.ask('mast_search', { query: q }); return `${r.body.results.map((x) => x.file_path).join(',') || 'NONE'} unindexed_files=${r.body.unindexed_files}`; };
const fresh = async (s) => { const b = (await s.ask('mast_status', {})).body; return `index_fresh=${b.index_fresh} indexed=${b.indexed_files} stale=${b.stale_files}`; };

console.log('== exclude REMOVED while serving');
let repo = make({ exclude_patterns: ['gen/**'] });
await withServer({ build: H + '/build', repo, state: join(repo, '.mast') }, async (s) => {
  console.log('before:', await hits(s));
  writeFileSync(join(repo, 'mast.config.json'), '{"exclude_patterns":[]}');
  await pause(500);
  console.log('after:', await hits(s), await fresh(s));
  await s.ask('mast_reindex', {});
  console.log('after mast_reindex:', await hits(s), await fresh(s));
  console.log('mast index in a terminal:', mast('index', '--incremental', repo));
  console.log('terminal search:', mast('search', 'generatedThing', repo).split('\n')[0]);
  console.log('server after it:', await hits(s), await fresh(s));
  await s.ask('mast_reindex', {});
  console.log('server after mast_reindex:', await hits(s));
  console.log('terminal search now:', mast('search', 'generatedThing', repo).split('\n')[0]);
});
console.log('== brace exclude with --watch');
repo = make({ exclude_patterns: ['**/{gen,tmp}/**'] });
await withServer({ build: H + '/build', repo, state: join(repo, '.mast'), flags: ['--watch'] }, async (s) => {
  await pause(1500);
  console.log('before:', await hits(s));
  writeFileSync(join(repo, 'gen/g.ts'), 'export function generatedThing(){ return 2 }\n');
  await pause(4000);
  console.log('after saving the excluded file:', await hits(s), await fresh(s));
});
console.log('== brace file_pattern over MCP');
repo = make();
await withServer({ build: H + '/build', repo, state: join(repo, '.mast') }, async (s) => {
  for (const p of ['src/**/*.{ts,tsx}', 'src/**', './src/**', 'src/']) {
    console.log(p, '| search:', JSON.stringify((await s.ask('mast_search', { query: 'keptThing', file_pattern: p })).body).slice(0, 90), '| skeleton:', (await s.ask('mast_project_skeleton', { file_pattern: p })).text.slice(0, 120));
  }
  for (const q of ['keptThing', 'id']) console.log(q, (await s.ask('mast_search', { query: q })).text.slice(0, 60));
});
