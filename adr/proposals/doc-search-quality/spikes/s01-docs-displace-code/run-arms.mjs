// s01 arm runner. Calls the SHIPPED search path in-process from dist/ (fusedSearch, as the
// mast_search handler does at src/mcp/tools/search.ts) once per (query, arm, limit).
//
//   ALL   {query, limit}                          every chunk: the shipped default
//   CODE  {query, limit, language: 'typescript'}  docs removed by the language PRE-filter
//                                                 (scope.ts: applied inside both rankers' pools)
//
// Config is exactly what the handler passes: { rrf_k, declaration_exact_ranker } from resolveConfig
// for this project root + state dir. The script ASSERTS the ranker is on, and asserts that D fired
// on at least one probe query, so a silent BM25-only measurement cannot pass.
//
// Each query is run at limit 10 (the shipped default window) and at limit 50 (tool maximum) to read
// the target's rank beyond the window. Ranks <= 10 are compared across the two limits and any
// disagreement is counted in the output header.
//
// usage (from the repo root):
//   node <this> <corpus> <project-root> <state-dir> <queries.json> <raw-out.jsonl>
import { pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [corpus, projectRoot, stateDir, queriesFile, rawOut] = process.argv.slice(2);
if (!rawOut) { console.error('usage: run-arms.mjs <corpus> <root> <state-dir> <queries.json> <raw-out.jsonl>'); process.exit(2); }
const imp = (p) => import(pathToFileURL(resolve(p)).href);
const { resolveConfig } = await imp('dist/store/config.js');
const { openDatabase } = await imp('dist/graph/db.js');
const { SqliteChunkStore } = await imp('dist/store/sqliteChunkStore.js');
const { fusedSearch } = await imp('dist/search/fused.js');
const { assertIndexOfThisVersion } = await imp('dist/store/index-stamp.js');

const config = resolveConfig({ projectRoot, stateDirOverride: stateDir });
if (config.declaration_exact_ranker !== true) {
  throw new Error(`declaration_exact_ranker is ${String(config.declaration_exact_ranker)} for ${corpus}; the product default is true. Refusing to measure BM25 alone.`);
}
if (config.resolved_state_dir !== resolve(stateDir)) throw new Error(`state dir mismatch: ${config.resolved_state_dir} vs ${resolve(stateDir)}`);
assertIndexOfThisVersion(config.resolved_state_dir);
const fusedCfg = { rrf_k: config.rrf_k, declaration_exact_ranker: config.declaration_exact_ranker };
const db = openDatabase(config.resolved_state_dir);
const store = new SqliteChunkStore(db);

const { queries } = JSON.parse(readFileSync(queriesFile, 'utf8'));
const key = (r) => `${r.file_path}:${r.start_line}`;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function arm(q, language, limit) {
  const input = { query: q.query, limit, ...(language ? { language } : {}) };
  const { results, declex } = await fusedSearch(db, input, fusedCfg, store);
  return { results, declexFired: declex !== undefined };
}

// Probe: a camelCase symbol that exists must make D fire. Uses the first generated target.
const probe = queries.find((q) => q.target_symbol && /[A-Z]/.test(q.target_symbol));
if (probe) {
  const { declexFired } = await arm({ query: probe.target_symbol }, null, 10);
  if (!declexFired) throw new Error(`probe "${probe.target_symbol}" did not fire ranker D: the ranker is not on in this path`);
}

const lines = [];
let rankDisagree = 0;
for (const q of queries) {
  const name = q.target_symbol ? q.target_symbol.split('.').pop() : null;
  const mentionRx = name ? new RegExp(`(^|[^A-Za-z0-9_$])${esc(name)}([^A-Za-z0-9_$]|$)`) : null;
  const rec = { corpus, shape: q.shape, query: q.query, target_file: q.target_file, target_line: q.target_line,
    target_symbol: q.target_symbol, target_chunk_type: q.target_chunk_type ?? null,
    same_name_declarations: q.same_name_declarations, metrics_id: q.metrics_id ?? null };
  const tkey = q.target_file ? `${q.target_file}:${q.target_line}` : null;
  for (const [armName, language] of [['ALL', null], ['CODE', 'typescript']]) {
    const a10 = await arm(q, language, 10);
    const a50 = await arm(q, language, 50);
    const k10 = a10.results.map(key);
    const k50 = a50.results.map(key);
    for (let i = 0; i < Math.min(10, k50.length); i++) if (k10[i] !== k50[i]) { rankDisagree++; break; }
    const tr = tkey ? k50.indexOf(tkey) : -1;
    rec[armName] = {
      d_fired: a10.declexFired,
      top10: a10.results.map((r) => ({
        rank: r.rank, key: key(r), chunk_type: r.chunk_type, symbol_name: r.symbol_name, file_path: r.file_path,
        mentions_name: mentionRx ? mentionRx.test(r.content) : null,
      })),
      n50: k50.length,
      target_rank_50: tr >= 0 ? tr + 1 : null,
    };
  }
  lines.push(JSON.stringify(rec));
}
writeFileSync(rawOut, lines.join('\n') + '\n');
console.log(JSON.stringify({ corpus, queries: queries.length, declaration_exact_ranker: fusedCfg.declaration_exact_ranker, rrf_k: fusedCfg.rrf_k, rank_disagreements_limit10_vs_50: rankDisagree }));
