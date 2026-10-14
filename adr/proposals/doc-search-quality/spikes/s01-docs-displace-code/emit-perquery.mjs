// s01: one TSV row per query from a raw jsonl (run-arms.mjs output): the compact per-query record kept
// in the repo in place of the raw top-10 lists, which stay in $T/doc-spike/.
// usage (from the repo root): node <this> <raw.jsonl>   -> stdout
import { readFileSync } from 'node:fs';
const [raw] = process.argv.slice(2);
const rows = readFileSync(raw, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const rk = (r, arm) => {
  const tk = `${r.target_file}:${r.target_line}`;
  const i = r[arm].top10.findIndex((x) => x.key === tk);
  if (i >= 0) return String(i + 1);
  return r[arm].target_rank_50 !== null ? String(Math.max(11, r[arm].target_rank_50)) : '>50';
};
console.log(['shape', 'query', 'target', 'same_name_decls', 'rank_ALL', 'rank_CODE', 'docs_in_ALL_top10', 'ALL_n', 'CODE_n', 'D_fired'].join('\t'));
for (const r of rows) {
  const tgt = r.target_file ? `${r.target_file}:${r.target_line} ${r.target_symbol}` : '-';
  console.log([r.shape, r.query, tgt, r.same_name_declarations ?? '-', r.target_file ? rk(r, 'ALL') : '-', r.target_file ? rk(r, 'CODE') : '-',
    r.ALL.top10.filter((x) => x.chunk_type === 'doc').length, r.ALL.top10.length, r.CODE.top10.length, r.ALL.d_fired ? 1 : 0].join('\t'));
}
