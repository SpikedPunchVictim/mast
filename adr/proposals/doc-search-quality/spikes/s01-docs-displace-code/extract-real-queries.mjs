// s01: copy the query text of the recorded mast_search calls out of this repo's .mast metrics table.
// READ ONLY: sqlite3 -readonly. The index in that .mast is a stale schema and is not searched; only
// the recorded argument text is used. The call's own limit / file_pattern / chunk_type / language are
// kept in the file for the record but the arms ignore them (both arms run the bare query at limit 10).
//
// usage (from the repo root): node <this> <out.json>
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [outFile] = process.argv.slice(2);
if (!outFile) { console.error('usage: extract-real-queries.mjs <out.json>'); process.exit(2); }
const out = execFileSync('sqlite3', ['-readonly', '-json', '.mast/graph.db',
  "select id, session_id, args_json from metrics where tool_name='mast_search' order by id"], { encoding: 'utf8' });
const rows = JSON.parse(out);
const queries = rows.map((r) => {
  const a = JSON.parse(r.args_json);
  return { corpus: 'mast', shape: 'real', metrics_id: r.id, query: a.query, recorded_args: a,
    target_chunk_id: null, target_file: null, target_line: null, target_symbol: null, same_name_declarations: null };
});
const meta = { corpus: 'mast', n_queries: queries.length, source: '$R/.mast/graph.db metrics, tool_name=mast_search',
  note: 'no ground-truth target; used only for doc share and displacement, not recall' };
writeFileSync(outFile, JSON.stringify({ meta, queries }, null, 1) + '\n');
console.log(JSON.stringify(meta));
