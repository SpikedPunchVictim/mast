import { writeFileSync, readFileSync, truncateSync, statSync, rmSync, existsSync, chmodSync, renameSync } from 'node:fs'; import { join } from 'node:path';
import { project, withServer, B, put, pause, show, strip, mast } from './lib.mjs';
const names = (r) => r.failed ? 'FAILED ' + r.text.slice(0, 300) : (r.body?.results ?? []).map((x) => `${x.file_path}:${x.symbol_name}`).join(' ') + ' ' + JSON.stringify({ ...r.body, results: undefined, _stats: undefined }) + JSON.stringify(r.notes);
const F = { 'src/a.ts': 'export function alpha() {}\n', 'gen/g.ts': 'export function genfn() {}\n', 'src/py.mts': 'export function mtsfn() {}\n' };
{ console.log('## config change under a running lazy server');
  const repo = project(F);
  await withServer({ build: B, repo }, async ({ ask }) => {
    console.log(names(await ask('mast_search', { query: 'genfn' })));
    put(repo, { 'mast.config.json': JSON.stringify({ exclude_patterns: ['gen/**'], file_extensions: ['.ts', '.mts'] }) }); await pause(500);
    console.log('after excluding gen:', names(await ask('mast_search', { query: 'genfn' }))); console.log('after adding .mts:', names(await ask('mast_search', { query: 'mtsfn' })));
    console.log('reindex', (await ask('mast_reindex', {})).text.slice(0, 300)); console.log('after reindex:', names(await ask('mast_search', { query: 'mtsfn' })));
  });
  await withServer({ build: B, repo }, async ({ ask }) => console.log('new server:', names(await ask('mast_search', { query: 'mtsfn' })), '|', names(await ask('mast_search', { query: 'genfn' }))));
  rmSync(join(repo, 'mast.config.json'));
  await withServer({ build: B, repo }, async ({ ask }) => console.log('config file deleted, new server, genfn (defaults should index gen/):', names(await ask('mast_search', { query: 'genfn' }))));
  console.log('persisted', readFileSync(join(repo, '.mast/config.json'), 'utf8').replace(/\s+/g, ' ').slice(0, 500));
  console.log('defaults: node_modules now?'); put(repo, { 'node_modules/x/i.ts': 'export function nmfn() {}\n' });
  await withServer({ build: B, repo }, async ({ ask }) => console.log('nmfn:', names(await ask('mast_search', { query: 'nmfn' }))));
}
const damage = { 'manifest truncated': (r) => truncateSync(join(r, '.mast/file_manifest.json'), 20), 'manifest empty': (r) => truncateSync(join(r, '.mast/file_manifest.json'), 0), 'index.json truncated': (r) => truncateSync(join(r, '.mast/index.json'), 20), 'config.json truncated': (r) => truncateSync(join(r, '.mast/config.json'), 20), 'graph.db truncated to half': (r) => { rmSync(join(r, '.mast/graph.db-wal'), { force: true }); truncateSync(join(r, '.mast/graph.db'), 4096 * 8); }, 'graph.db garbage': (r) => writeFileSync(join(r, '.mast/graph.db'), 'x'.repeat(9000)), 'graph.db empty': (r) => { rmSync(join(r, '.mast/graph.db-wal'), { force: true }); truncateSync(join(r, '.mast/graph.db'), 0); }, 'graph.db deleted': (r) => rmSync(join(r, '.mast/graph.db')), 'schema json': (r) => writeFileSync(join(r, '.mast/index.json'), '[]'), 'manifest null': (r) => writeFileSync(join(r, '.mast/file_manifest.json'), 'null') };
for (const [what, hurt] of Object.entries(damage).filter(([k]) => !/^manifest (tr|em)|^index/.test(k))) for (const when of ['before start', 'while running']) {
  const repo = project(F); mast(repo, 'init');
  console.log(`\n## ${what}, ${when}`);
  if (when === 'before start') hurt(repo);
  try { await withServer({ build: B, repo }, async ({ ask, log }) => {
    if (when !== 'before start') { await ask('mast_search', { query: 'alpha' }); hurt(repo); }
    put(repo, { 'src/b.ts': 'export function betafn() {}\n' });
    for (const s of [0, 1500]) { await pause(s); console.log(names(await ask('mast_search', { query: 'alpha' })), '||', names(await ask('mast_search', { query: 'betafn' }))); }
    const st = await ask('mast_status', {}); console.log('status', st.text.slice(0, 160)); const ri = await ask('mast_reindex', {}); console.log('reindex', ri.text.slice(0, 200)); console.log('after', names(await ask('mast_search', { query: 'betafn' }))); console.log('log', log().slice(0, 700));
  }); } catch (e) { console.log('SERVER', String(e).slice(0, 300)); console.log(mast(repo, 'serve').slice(0, 600)); console.log('mast index:', mast(repo, 'index').slice(0, 300)); }
}
