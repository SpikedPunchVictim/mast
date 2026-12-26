// what the first questions get while the first index is still being made, for each way of serving
import { project, withServer, B, strip, pause } from './lib.mjs'; import { many } from './gen.mjs';
for (const flags of [['--watch'], ['--no-watch', '--no-startup-reindex'], []]) { const repo = project(many(500));
  await withServer({ build: B, repo, flags }, async ({ ask, log }) => { const t0 = Date.now(); console.log('\n##', flags.join(' ') || 'lazy');
    for (let i = 0; i < 9; i++) { const c = await ask('mast_callers', { symbol: 'fn400' }); const s = await ask('mast_search', { query: 'fn400' }); const im = await ask('mast_exports', { file_path: 'src/m0/f400.ts' });
      const lean = (r) => r.failed ? 'FAILED ' + r.text.slice(0, 120) : JSON.stringify({ ...r.body, _stats: undefined, results: r.body.results?.length, verified_callers: r.body.verified_callers?.length, potential_matches: r.body.potential_matches?.length, summary: undefined, exports: r.body.exports?.length }) + (r.notes.length ? ' NOTE' : ' no note');
      console.log(`${Date.now() - t0}ms callers ${lean(c)}\n      search ${lean(s)}\n      exports ${lean(im)}`); await pause(250); } }); }
