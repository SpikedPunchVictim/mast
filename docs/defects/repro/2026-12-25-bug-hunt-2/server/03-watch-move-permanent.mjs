// A folder moved while `mast serve --watch` runs is never followed.
import { renameSync } from 'node:fs'; import { join } from 'node:path';
import { project, withServer, B, put, pause, show, strip } from './lib.mjs';
const repo = project({ 'src/lib/util.ts': 'export function helper() { return 1; }\n', 'src/app/use.ts': "import { helper } from '../lib/util.js';\nexport function run() { return helper(); }\n" });
const names = (r) => (r.body?.results ?? []).map((x) => `${x.file_path}:${x.symbol_name}${x.stale ? ' STALE' : ''}`);
await withServer({ build: B, repo, flags: ['--watch'] }, async ({ ask, log }) => {
  await pause(4000);
  renameSync(join(repo, 'src/app'), join(repo, 'src/feature')); put(repo, {});
  for (const s of [3, 20, 45]) { await pause(s * 1000);
    const c = await ask('mast_callers', { symbol: 'helper' });
    console.log(`+${s}s search run:`, names(await ask('mast_search', { query: 'run' })), JSON.stringify(strip(await ask('mast_search', { query: 'run' })).body).slice(-120), '\n callers:', JSON.stringify(c.body.verified_callers), 'unindexed_files', c.body.unindexed_files, 'notes', c.notes);
    console.log(' exports of the new path:', JSON.stringify(strip(await ask('mast_exports', { file_path: 'src/feature/use.ts' }))));
    console.log(' implementors/skeleton:', JSON.stringify(strip(await ask('mast_project_skeleton', {})))); }
  // an unrelated edit does not bring it in
  put(repo, { 'src/lib/util.ts': 'export function helper() { return 2; }\n' }); await pause(4000);
  console.log('after unrelated edit:', JSON.stringify((await ask('mast_callers', { symbol: 'helper' })).body.verified_callers));
  show('status', strip(await ask('mast_status', {})).body.stale_paths); show('log', log());
});
