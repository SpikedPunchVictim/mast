// s01 query generator. Samples code declarations from a built mast index with a FIXED seed and
// writes a query file BEFORE any arm is run. Reads the index; writes only the file it is given.
//
// usage (from the repo root):
//   node <this> <corpus-name> <state-dir> <n-targets> <seed> <out.json>
//
// Target pool: chunks with chunk_type in {function, method, class_shell, interface, type}, language
// 'typescript', a non-null symbol_name, outside test/fixture paths. `export` and `block` chunks are
// not named declarations and are never targets.
//
// Three query shapes per target (a shape is dropped for a target when it has nothing to draw on):
//   bare  the stored symbol_name, verbatim ("Class.method" for a method)
//   sig   symbol_name + 1 or 2 identifier tokens from the declaration's first signature line
//   nbr   symbol_name + 1 or 2 tokens from neighbours: the parent class name, the file's basename
//         stem, and the names of other declarations in the same file
//
// Optional 6th argument `--lowercase-bare` (ADDED AFTER the first mast and nest arm results were seen,
// so it is post-hoc): the target pool is narrowed to declarations whose last name segment is 4+
// lowercase letters (e.g. `serve`, `run`), and ONE query per target is written: that segment alone.
// Such a token is not eligible for ranker D (no uppercase, `_`, `$`, or letter-digit adjacency), so
// D is silent by construction, which is the stratum the default sets barely contain.
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [corpus, stateDir, nTargetsArg, seedArg, outFile, modeArg] = process.argv.slice(2);
const LOWER = modeArg === '--lowercase-bare';
if (!corpus || !stateDir || !nTargetsArg || !seedArg || !outFile) {
  console.error('usage: gen-queries.mjs <corpus> <state-dir> <n-targets> <seed> <out.json>');
  process.exit(2);
}
const N = Number(nTargetsArg);
const SEED = Number(seedArg);
const { openDatabase } = await import(pathToFileURL(resolve('dist/graph/db.js')).href);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const DECL = ['function', 'method', 'class_shell', 'interface', 'type'];
const NOT_TEST = (p) => !/(^|\/)(__tests__|tests?|fixtures?|__mocks__|e2e)(\/|$)|\.d\.ts$/.test(p);
const STOP = new Set(['export', 'default', 'function', 'async', 'const', 'let', 'return', 'readonly', 'public',
  'private', 'protected', 'static', 'abstract', 'interface', 'type', 'class', 'extends', 'implements', 'Promise',
  'string', 'number', 'boolean', 'void', 'null', 'undefined', 'any', 'unknown', 'never', 'this', 'new', 'get', 'set',
  'declare', 'override', 'the', 'and', 'for']);

const db = openDatabase(stateDir);
const rows = await db.selectFrom('chunks')
  .select(['chunk_id', 'file_path', 'start_line', 'chunk_type', 'symbol_name', 'parent_symbol', 'content', 'language'])
  .execute();

const decls = rows.filter((r) => DECL.includes(r.chunk_type) && r.language === 'typescript'
  && r.symbol_name != null && r.symbol_name !== '' && NOT_TEST(r.file_path)
  && (!LOWER || /^[a-z]{4,}$/.test(r.symbol_name.split('.').pop())));
// Deterministic order before sampling: the DB's row order is not a contract.
decls.sort((a, b) => (a.chunk_id < b.chunk_id ? -1 : 1));

const lastSeg = (s) => s.split('.').pop().toLowerCase();
const nameCount = new Map();
for (const d of rows) {
  if (!DECL.includes(d.chunk_type) || d.symbol_name == null) continue;
  const k = lastSeg(d.symbol_name);
  nameCount.set(k, (nameCount.get(k) ?? 0) + 1);
}
const declsByFile = new Map();
for (const d of decls) {
  if (!declsByFile.has(d.file_path)) declsByFile.set(d.file_path, []);
  declsByFile.get(d.file_path).push(d);
}

// Fisher-Yates with the seeded rng.
const idx = decls.map((_, i) => i);
for (let i = idx.length - 1; i > 0; i--) {
  const j = Math.floor(rng() * (i + 1));
  [idx[i], idx[j]] = [idx[j], idx[i]];
}
const targets = idx.slice(0, N).map((i) => decls[i]);

const idents = (s) => (s.match(/[A-Za-z_$][A-Za-z0-9_$]{2,}/g) ?? []);
const queries = [];
let skipped = { sig: 0, nbr: 0 };
for (const t of targets) {
  const base = {
    corpus, target_chunk_id: t.chunk_id, target_file: t.file_path, target_line: t.start_line,
    target_symbol: t.symbol_name, target_chunk_type: t.chunk_type,
    same_name_declarations: nameCount.get(lastSeg(t.symbol_name)) ?? 1,
  };
  if (LOWER) {
    queries.push({ ...base, shape: 'bare-lc', query: t.symbol_name.split('.').pop() });
    continue;
  }
  queries.push({ ...base, shape: 'bare', query: t.symbol_name });

  const own = new Set(idents(t.symbol_name).map((x) => x.toLowerCase()));
  const sigLine = t.content.split('\n').find((l) => l.trim() !== '' && !/^\s*(\/\/|\/?\*)/.test(l)) ?? '';
  const sigToks = [...new Set(idents(sigLine))].filter((x) => !STOP.has(x) && !own.has(x.toLowerCase()));
  if (sigToks.length > 0) {
    const k = rng() < 0.5 ? 1 : 2;
    const chosen = [];
    const pool = [...sigToks];
    while (chosen.length < Math.min(k, pool.length)) chosen.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
    queries.push({ ...base, shape: 'sig', query: `${t.symbol_name} ${chosen.join(' ')}` });
  } else skipped.sig++;

  const stem = t.file_path.split('/').pop().replace(/\.[^.]+$/, '');
  const sibs = (declsByFile.get(t.file_path) ?? []).filter((d) => d.chunk_id !== t.chunk_id).map((d) => d.symbol_name);
  const nbrPool = [...new Set([...(t.parent_symbol ? [t.parent_symbol] : []), stem, ...sibs])]
    .filter((x) => !own.has(x.toLowerCase()) && idents(x).length > 0);
  if (nbrPool.length > 0) {
    const k = rng() < 0.5 ? 1 : 2;
    const chosen = [];
    const pool = [...nbrPool];
    while (chosen.length < Math.min(k, pool.length)) chosen.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
    queries.push({ ...base, shape: 'nbr', query: `${t.symbol_name} ${chosen.join(' ')}` });
  } else skipped.nbr++;
}

const meta = {
  corpus, mode: LOWER ? 'lowercase-bare (post-hoc)' : 'default', seed: SEED, n_targets: targets.length, n_queries: queries.length, skipped,
  declaration_pool: decls.length,
  generated_by: 'gen-queries.mjs',
  note: 'written before any arm was run; target = the sampled declaration chunk (chunk_id)',
};
writeFileSync(outFile, JSON.stringify({ meta, queries }, null, 1) + '\n');
console.log(JSON.stringify(meta));
