// s01: the in-process ALL arm must equal the shipped CLI path (`mast search --json`, which routes through the
// mast_search handler). Compares top-10 keys for every k-th recorded query. Reads raw jsonl from run-arms.mjs.
// usage (from the repo root): node <this> <raw.jsonl> <project-root> <state-dir> <every-k>
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const [raw, root, state, kArg] = process.argv.slice(2);
const rows = readFileSync(raw, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
let checked = 0, same = 0; const bad = [];
for (let i = 0; i < rows.length; i += Number(kArg)) {
  const r = rows[i];
  const out = execFileSync('node', ['dist/cli/index.js', 'search', r.query, root, '--state-dir', state, '--json', '-n', '10'],
    { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined } });
  const cli = JSON.parse(out).results.map((x) => `${x.file_path}:${x.start_line}`);
  const mine = r.ALL.top10.map((x) => x.key);
  checked++;
  if (cli.join('|') === mine.join('|')) same++; else bad.push(r.query);
}
console.log(JSON.stringify({ checked, identical_top10: same, differing_queries: bad }));
