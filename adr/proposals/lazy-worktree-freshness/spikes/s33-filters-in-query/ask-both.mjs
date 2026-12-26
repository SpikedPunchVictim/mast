// Two builds, one index: the time of each question, and how the answers differ.
// usage: node ask-both.mjs <build a> <build b> <checkout> <state dir>   (index the checkout first; schema must match both)
import { withServer } from '../../../../../eval-suite/workbench.mjs';

const [a, b, repo, state] = process.argv.slice(2);
const QUESTIONS = [
  ['mast_search', { query: 'execute workflow' }],
  ['mast_search', { query: 'resolve user permission role' }],
  ['mast_search', { query: 'create', chunk_type: 'interface' }],
  ['mast_search', { query: 'create', only_exported: true }],
  ['mast_search', { query: 'the function returns a string', chunk_type: 'type', only_exported: true }],
  ['mast_search', { query: 'id' }],
  ['mast_search', { query: 'create', file_pattern: '**/*.ts', chunk_type: 'class_shell' }],
  ['mast_project_skeleton', {}],
  ['mast_signature', { symbol: 'execute' }],
  ['mast_exports', { file_path: 'packages/core/index.ts' }],
];
const RUNS = 5;
const seen = [];
for (const build of [a, b]) {
  await withServer({ build, repo, state, flags: ['--no-startup-reindex'] }, async (s) => {
    const rows = [];
    for (const [tool, args] of QUESTIONS) {
      const times = [];
      let answer;
      for (let i = 0; i < RUNS; i += 1) {
        const start = performance.now();
        answer = await s.ask(tool, args);
        times.push(performance.now() - start);
      }
      times.sort((x, y) => x - y);
      const { _stats, ...body } = answer.body ?? {};
      const found = body.results ?? body.files ?? body.exports ?? [];
      rows.push({ ms: Math.round(times[(RUNS - 1) / 2]), found: found.length, chars: JSON.stringify(body).length, ids: JSON.stringify(found.map((r) => [r.file_path, r.symbol_name ?? r.symbol])) });
    }
    seen.push(rows);
  });
}
QUESTIONS.forEach(([tool, args], i) => {
  const [x, y] = [seen[0][i], seen[1][i]];
  console.log(`${tool} ${JSON.stringify(args)}\n   ${x.ms} -> ${y.ms} ms   found ${x.found} -> ${y.found}   chars ${x.chars} -> ${y.chars}   ${x.ids === y.ids ? 'same results' : 'different results'}`);
});
