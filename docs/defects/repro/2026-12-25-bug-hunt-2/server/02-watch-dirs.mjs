import { renameSync, rmSync, mkdirSync, writeFileSync, cpSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { project, withServer, B, show, strip, put, pause, ROOT, git } from './lib.mjs';
const names = (r) => (r.body?.results ?? []).map((x) => `${x.file_path}:${x.symbol_name}${x.stale ? ' STALE' : ''}`);
const base = { 'src/keep.ts': 'export function keepme() {}\n', 'src/old/one.ts': 'export function onefn() {}\n', 'src/old/deep/two.ts': 'export function twofn() {}\n', 'src/gone/three.ts': 'export function threefn() {}\n' };
for (const flags of [['--watch'], []]) {
  const repo = project(base); const outside = project({ 'mod/new.ts': 'export function brandnew() {}\n' });
  await withServer({ build: B, repo, flags }, async ({ ask, log }) => {
    await pause(4000);
    show(`${flags} start`, JSON.stringify(names(await ask('mast_search', { query: 'onefn' }))));
    const after = async (what, q) => { await pause(5000); const r = await ask('mast_search', { query: q }); console.log(flags.join(), '|', what, '|', q, '->', JSON.stringify(names(r)), 'unindexed', r.body?.unindexed_files, 'notes', JSON.stringify(r.notes)); };
    renameSync(join(repo, 'src/old'), join(repo, 'src/renamed'));
    await after('rename dir', 'onefn'); await after('rename dir', 'twofn');
    rmSync(join(repo, 'src/gone'), { recursive: true }); await after('rm -rf dir', 'threefn');
    renameSync(join(outside, 'mod'), join(repo, 'src/mod')); await after('move in from outside', 'brandnew');
    renameSync(join(repo, 'src/renamed'), join(outside, 'away')); await after('move out', 'onefn');
    mkdirSync(join(repo, 'src/fresh/a/b'), { recursive: true }); writeFileSync(join(repo, 'src/fresh/a/b/f.ts'), 'export function freshfn() {}\n'); await after('new nested', 'freshfn');
    renameSync(join(repo, 'src/keep.ts'), join(repo, 'src/Keep.ts')); await after('case rename', 'keepme');
    git(repo, 'stash', '-u'); await after('git stash -u', 'onefn'); await after('git stash -u', 'brandnew');
    show('status', JSON.stringify(strip(await ask('mast_status', {})).body)); show('log', log().slice(-1500));
  });
}
