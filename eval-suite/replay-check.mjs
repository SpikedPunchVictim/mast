#!/usr/bin/env node
/**
 * Replay check — does a run of real commits, indexed one at a time, leave the graph a
 * full index of the final tree would build?
 *
 * T12 of `adr/proposals/incremental-graph-correctness/PROPOSAL.md`. It is the S2 spike
 * (`spikes/s2-commit-replay/s2-replay.mjs`) reduced to a check: S2 measured how far the
 * replay drifted and guessed why; this says whether it drifted at all.
 *
 * Not part of `pnpm gate`. Run it before a release, from the repository root:
 *
 *   node eval-suite/replay-check.mjs                           # this repository, 100 commits
 *   node eval-suite/replay-check.mjs --commits 40
 *   node eval-suite/replay-check.mjs --repo <git checkout> --name n8n --commits 200
 *   node eval-suite/replay-check.mjs --out <path>.json
 *
 * Writes its result to `--out`, or to `eval-suite/out/replay-check-<name>.json` (ignored
 * by git) without it, replacing the last run's. It refuses a path inside `eval/results/`:
 * that directory holds published results, among them the two T12 runs of this script
 * from when it lived in `eval/`. Exit 0 on a pass, 1 on a fail, 2 on a usage error.
 *
 * The checkout named by `--repo` is only read: the script clones it into a temporary
 * directory, checks commits out there, and keeps both indexes in state directories
 * outside the clone. It uses the built CLI in `dist/`, so build first.
 *
 * What a pass does and does not mean. It means the incremental path and the full path
 * agree on this history. It does not mean either is right: a resolver gap both share
 * (D087, D096) leaves the two graphs equal. The second part of the output is there for
 * that: for the final tree it counts the imported names the resolver could not find, so
 * a gap shows as a number that moves between runs instead of as silence.
 *
 * What it compares is named rather than described: `DUMPED_TABLES` below for the tables it
 * reads a line from, `TABLES_WITHOUT_LINES` for the rest of the schema with the reason, and
 * a run whose schema holds a table in neither list fails instead of passing unexamined.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MAST_BIN } from '../eval/e1-common.mjs';

const SUITE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SUITE_DIR, '..');
const PUBLISHED_DIR = join(REPO_ROOT, 'eval', 'results');
const DEFAULT_COMMITS = 100;

/** Thrown for a command line the script cannot act on. */
export class UsageError extends Error {}

/**
 * Reads the command line. `repo` is `null` for this repository.
 * @throws UsageError on an unknown flag, a bad count, `--out` with no path, or another
 *   repository with no name.
 */
export function parseArgs(argv) {
  const args = { repo: null, commits: DEFAULT_COMMITS, name: null, out: null };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--repo') args.repo = value ?? null;
    else if (flag === '--name') args.name = value ?? null;
    else if (flag === '--out') {
      if (value === undefined) throw new UsageError('--out needs a path');
      args.out = value;
    } else if (flag === '--commits') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1) throw new UsageError(`--commits needs a positive whole number, got ${String(value)}`);
      args.commits = n;
    } else throw new UsageError(`unknown argument ${String(flag)}`);
  }
  // The name becomes the default result file's name. Guessing it from a path would let
  // two checkouts of different repositories overwrite each other's result.
  if (args.repo !== null && args.name === null) throw new UsageError('--repo needs --name for its result file');
  return { ...args, name: args.name ?? 'mast' };
}

/**
 * The file the result is written to: `out` against `cwd`, or the suite's own default.
 * @throws UsageError when that file would be inside `eval/results/`.
 */
export function outPathOf({ out, name, cwd }) {
  const path = out === null ? join(SUITE_DIR, 'out', `replay-check-${basename(name)}.json`) : resolve(cwd, out);
  const fromPublished = relative(PUBLISHED_DIR, path);
  if (fromPublished !== '..' && !fromPublished.startsWith(`..${sep}`)) {
    throw new UsageError(`${path} is inside eval/results, which holds published results; write somewhere else`);
  }
  return path;
}

/**
 * The lines each dump holds more of than the other, sorted, one entry per surplus copy.
 *
 * Counted, not compared as sets: a row an incremental run left behind twice is a line the
 * replayed dump holds one more of, and two sets cannot see it — nor can a set of either
 * side tell a row that vanished from one that was never written (D228).
 */
export function diffDumps(replayed, full) {
  const countsIn = (rows) => {
    const counts = new Map();
    for (const row of rows) counts.set(row, (counts.get(row) ?? 0) + 1);
    return counts;
  };
  const replayedCounts = countsIn(replayed);
  const fullCounts = countsIn(full);
  const missing = [];
  const extra = [];
  for (const line of new Set([...replayedCounts.keys(), ...fullCounts.keys()])) {
    const surplusInFull = (fullCounts.get(line) ?? 0) - (replayedCounts.get(line) ?? 0);
    for (let copy = 0; copy < surplusInFull; copy++) missing.push(line);
    for (let copy = 0; copy > surplusInFull; copy--) extra.push(line);
  }
  return { missing: missing.sort(), extra: extra.sort() };
}

const lines = (n) => (n === 1 ? '1 line' : `${n} lines`);

/** Pass or fail, with every reason for a fail. */
export function verdictOf({ missing, extra, pendingRepairs, staleFiles, steps, runsThatWroteAFile, unclassifiedTables }) {
  const reasons = [];
  if (steps === 0) reasons.push('no commit was replayed');
  // A replay in which no run wrote a file compared a full index with a full index: the
  // incremental path was never exercised, so an agreement proves nothing. The count was
  // reported and left out of the verdict (D232). Absent, it fails too rather than reading
  // as a pass — for a check, silence is the wrong way to be wrong.
  if (!runsThatWroteAFile) reasons.push('no run of the replay wrote a file, so the incremental path was never exercised');
  // The dump reads a named set of tables, and the schema can grow past it. A table in
  // neither list is rows nothing compared, which is what the dump's old claim of covering
  // "every row of an index a tool reads" concealed (D229). Absent fails, as above.
  if (unclassifiedTables === undefined) reasons.push('nothing said which tables of the schema the dump reads, so what it compared is unknown');
  else if (unclassifiedTables.length > 0) {
    reasons.push(`${unclassifiedTables.length} table(s) of the schema the dump does not classify: ${unclassifiedTables.join(', ')}`);
  }
  if (missing > 0) reasons.push(`${lines(missing)} of the full index ${missing === 1 ? 'is' : 'are'} missing after the replay`);
  if (extra > 0) reasons.push(`${lines(extra)} after the replay ${extra === 1 ? 'is' : 'are'} not in the full index`);
  if (pendingRepairs > 0) reasons.push(`${pendingRepairs} edge repairs were still pending when the graphs were compared`);
  if (staleFiles > 0) reasons.push(`${staleFiles} files were stale after the last incremental run`);
  return { pass: reasons.length === 0, reasons };
}

/**
 * Where an imported name ended up. `importRow` is the file's import row that lists the
 * name, or `null`; `edgeStored` says whether an edge from the file to that name exists.
 */
export function classifyImportedName({ importRow, edgeStored }) {
  if (edgeStored) return 'found';
  if (importRow === null) return 'no_import_row';
  return importRow.resolvedPath === null ? 'package_or_unresolved' : 'not_found';
}

const textHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

/**
 * The tables `dumpGraph` reads a line from. Every table of the schema is either here or in
 * `TABLES_WITHOUT_LINES`; `unclassifiedTables` fails the run over one in neither.
 */
export const DUMPED_TABLES = [
  'files', 'symbols', 'edges', 'imports', 'chunks', 'chunk_fts', 'identifier_fts',
  're_export_files', 'reexport_aliases', 'star_reexport_unresolved',
  'member_types', 'constant_types', 'made_constants', 'bound_constants',
  'module_augmentations', 'chain_reads', 'file_faces',
];

/** The tables of the schema no line is written for, and why each is left out. */
export const TABLES_WITHOUT_LINES = {
  // `mast status` reports these, and `verdictOf` fails while any is still waiting, so a
  // pending repair cannot pass unnoticed without a line per row.
  edge_repair_pending: 'the verdict fails while `mast status` reports a repair still pending',
  // Written by a tool call, not by an index run. Nothing here calls a tool.
  metrics: 'tool-call telemetry, which no index run writes',
  metrics_daily: 'tool-call telemetry, which no index run writes',
  // The `--checker` pass's cache. The replay never runs that pass, and `dumpGraph` leaves
  // its edges out of the edge query for the same reason.
  checker_verdicts: 'the `--checker` pass cache, and the replay never runs that pass',
};

/**
 * Of `tables`, those that are in neither list: the schema grew and the dump has not said
 * what it does about the new one. Empty is the only pass (D229).
 */
export function unclassifiedTables(tables, dumped = DUMPED_TABLES, withoutLines = TABLES_WITHOUT_LINES) {
  const known = new Set([...dumped, ...Object.keys(withoutLines)]);
  return [...tables].filter((name) => !known.has(name)).sort();
}

/**
 * The tables of a schema, given the rows of `sqlite_master`. FTS5's five shadow tables under
 * a virtual table are that same storage seen from below and hold no row of their own, so
 * they are left out, as is SQLite's own `sqlite_*`. The virtual table itself stays: it is a
 * table mast declares, and it has to reach `unclassifiedTables` or a new one is invisible to
 * the guard that exists to notice it (D294).
 */
export function realTablesOf(masterRows) {
  const virtual = masterRows.filter((r) => (r.sql ?? '').startsWith('CREATE VIRTUAL TABLE')).map((r) => r.name);
  return masterRows
    .map((r) => r.name)
    .filter((name) => !name.startsWith('sqlite_'))
    .filter((name) => !virtual.some((v) => name.startsWith(`${v}_`)))
    .sort();
}

/**
 * One line per stored row, by name and path, never by id. Every column a tool reads is in
 * its line, so a row that an incremental run left as it was shows as a difference (D134).
 *
 * Left out, because two indexes of one tree measured differently on them (2026-10-15, an
 * index of three files against one that had taken an edit and the revert of it):
 * `files.mtime` and the four `files` FTS bounds, which the block allocator hands out and
 * which therefore record the history rather than the tree. `chunk_fts` and
 * `identifier_fts` are keyed by `chunk_id` and not by FTS5's rowid for the same reason —
 * that rowid is a block of the allocator's, and it moves.
 */
export function linesOf({
  files, symbols, edges, imports, chunks, chunkFts, identifierFts,
  stars, reexportAliases, unresolvedStars,
  memberTypes, constantTypes, madeConstants, boundConstants, moduleAugmentations, chainReads, fileFaces,
}) {
  return [
    ...files.map((f) => `file|${f.p}|${f.l}|${f.w}`),
    ...symbols.map((s) => `symbol|${s.k}|${s.p}:${s.n}@${s.l}|${s.x}|${s.d ?? ''}|${s.b ?? ''}|${s.fd ?? ''}|${s.st ?? ''}|${s.dx ?? ''}`),
    ...edges.map((e) => `edge|${e.t}|${e.r}|${e.fp}:${e.fn}@${e.fl}|${e.tp}:${e.tn}@${e.tl}|${e.cl ?? ''}|${e.cx ?? ''}|${e.oo ?? ''}`),
    ...imports.map((i) => `import|${i.f}|${i.m}|${i.s}|${i.x}|${i.p}|${i.a ?? ''}|${i.ea ?? ''}`),
    ...chunks.map((c) => `chunk|${c.f}:${c.sl}-${c.el}|${c.id}|${c.t}|${c.n ?? ''}|${c.pn ?? ''}|${c.x}|${c.lg}|${textHash(c.c)}`),
    ...chunkFts.map((r) => `chunk_fts|${r.f}|${r.c}|${r.n ?? ''}|${textHash(r.t)}`),
    ...identifierFts.map((r) => `identifier_fts|${r.f}|${r.c}|${r.i}`),
    ...stars.map((s) => `star|${s.f}|${s.t}`),
    ...reexportAliases.map((a) => `reexport_alias|${a.f}|${a.e}|${a.s}`),
    ...unresolvedStars.map((u) => `unresolved_star|${u.f}|${u.m}`),
    ...memberTypes.map((m) => `member_type|${m.f}:${m.o}|${m.m}|${m.st}|${m.c}|${m.aw}|${m.se}|${m.tf}:${m.tn}@${m.tl}|${m.arg ?? ''}|${m.ta ?? ''}|${m.p}`),
    ...constantTypes.map((c) => `constant_type|${c.f}:${c.n}|${c.ty}`),
    ...madeConstants.map((c) => `made_constant|${c.f}:${c.n}|${c.x}|${c.mf}:${c.mn}@${c.ml}|${c.tf}:${c.tn}@${c.tl}`),
    ...boundConstants.map((c) => `bound_constant|${c.f}:${c.n}|${c.x}|${c.m}|${c.tf}:${c.tn}@${c.tl}`),
    ...moduleAugmentations.map((a) => `module_augmentation|${a.f}|${a.m}|${a.n}`),
    ...chainReads.map((r) => `chain_read|${r.f}|${r.tf}:${r.tn}@${r.tl}`),
    ...fileFaces.map((r) => `file_face|${r.f}|${r.x}`),
  ];
}

export async function loadMast() {
  const dist = dirname(dirname(MAST_BIN));
  const mod = (path) => import(pathToFileURL(join(dist, path)).href);
  const { resolveConfig } = await mod('store/config.js');
  const { openDatabase, sql } = await mod('graph/db.js');
  const { extractFile } = await mod('ast/extract.js');
  const { walkProject } = await mod('indexer/walker.js');
  return { resolveConfig, openDatabase, sql, extractFile, walkProject };
}

/**
 * Every row of the index that an index run writes, as `linesOf` writes it, and the tables
 * of the schema that are in neither `DUMPED_TABLES` nor `TABLES_WITHOUT_LINES`.
 */
export async function dumpGraph(mast, stateDir) {
  const { openDatabase, sql } = mast;
  const db = openDatabase(stateDir);
  try {
    const unclassified = unclassifiedTables(realTablesOf(
      (await sql`SELECT name, sql FROM sqlite_master WHERE type = 'table'`.execute(db)).rows,
    ));
    const files = await sql`
      SELECT path AS p, language AS l, COALESCE(written_by, '') AS w FROM files`.execute(db);
    const edges = await sql`
      SELECT e.edge_type AS t, COALESCE(e.resolution, '') AS r,
             ff.path AS fp, fs.name AS fn, fs.line AS fl, tf.path AS tp, ts.name AS tn, ts.line AS tl,
             e.call_line AS cl, e.context AS cx, e.one_of AS oo
      FROM edges e
      JOIN symbols fs ON fs.id = e.from_id JOIN files ff ON ff.id = fs.file_id
      JOIN symbols ts ON ts.id = e.to_id   JOIN files tf ON tf.id = ts.file_id
      WHERE COALESCE(e.resolution, '') != 'checker'`.execute(db);
    const stars = await sql`
      SELECT a.path AS f, b.path AS t FROM re_export_files x
      JOIN files a ON a.id = x.from_file_id JOIN files b ON b.id = x.to_file_id`.execute(db);
    const imports = await sql`
      SELECT f.path AS f, i.module AS m, i.symbols AS s, i.is_external AS x, COALESCE(i.resolved_path, '') AS p,
             i.aliases AS a, i.exported_as AS ea
      FROM imports i JOIN files f ON f.id = i.file_id`.execute(db);
    const symbols = await sql`
      SELECT s.kind AS k, f.path AS p, s.name AS n, s.line AS l, s.is_exported AS x,
             s.declaration_hash AS d, s.body_hash AS b, s.fields AS fd, s.is_static AS st,
             s.is_default_export AS dx
      FROM symbols s JOIN files f ON f.id = s.file_id`.execute(db);
    const reexportAliases = await sql`
      SELECT f.path AS f, a.exported_name AS e, a.source_name AS s
      FROM reexport_aliases a JOIN files f ON f.id = a.file_id`.execute(db);
    const unresolvedStars = await sql`
      SELECT f.path AS f, u.module AS m FROM star_reexport_unresolved u JOIN files f ON f.id = u.file_id`.execute(db);
    const chunks = await sql`
      SELECT file_path AS f, chunk_id AS id, start_line AS sl, end_line AS el, chunk_type AS t,
             symbol_name AS n, parent_symbol AS pn, is_exported AS x, language AS lg, content AS c
      FROM chunks`.execute(db);
    const chunkFts = await sql`
      SELECT file_path AS f, chunk_id AS c, symbol_name AS n, content AS t FROM chunk_fts`.execute(db);
    const identifierFts = await sql`
      SELECT file_path AS f, chunk_id AS c, identifiers AS i FROM identifier_fts`.execute(db);
    const memberTypes = await sql`
      SELECT of.path AS f, o.name AS o, m.member AS m, m.is_static AS st, m.is_call AS c, m.awaited AS aw,
             m.is_self AS se, tf.path AS tf, t.name AS tn, t.line AS tl, m.argument AS arg,
             m.type_argument AS ta, m.part AS p
      FROM member_types m
      JOIN symbols o ON o.id = m.owner_id JOIN files of ON of.id = o.file_id
      JOIN symbols t ON t.id = m.type_id  JOIN files tf ON tf.id = t.file_id`.execute(db);
    // `constant_types.type_id` is nullable (`ON DELETE SET NULL`), so the two ends are
    // joined with a LEFT JOIN: a row whose type has gone is a row this check must still
    // see, and it says so rather than reading as a type at the empty path.
    const constantTypes = await sql`
      SELECT f.path AS f, c.name AS n,
             COALESCE(tf.path || ':' || t.name || '@' || t.line, '(a type that is gone)') AS ty
      FROM constant_types c JOIN files f ON f.id = c.file_id
      LEFT JOIN symbols t ON t.id = c.type_id LEFT JOIN files tf ON tf.id = t.file_id`.execute(db);
    const madeConstants = await sql`
      SELECT f.path AS f, c.name AS n, c.is_exported AS x, mf.path AS mf, ms.name AS mn, ms.line AS ml,
             tf.path AS tf, t.name AS tn, t.line AS tl
      FROM made_constants c JOIN files f ON f.id = c.file_id
      JOIN symbols ms ON ms.id = c.maker_id JOIN files mf ON mf.id = ms.file_id
      JOIN symbols t ON t.id = c.type_id JOIN files tf ON tf.id = t.file_id`.execute(db);
    const boundConstants = await sql`
      SELECT f.path AS f, c.name AS n, c.is_exported AS x, c.member AS m, tf.path AS tf, t.name AS tn,
             t.line AS tl
      FROM bound_constants c JOIN files f ON f.id = c.file_id
      JOIN symbols t ON t.id = c.type_id JOIN files tf ON tf.id = t.file_id`.execute(db);
    const moduleAugmentations = await sql`
      SELECT f.path AS f, a.module || ' in ' || a.module_path AS m, a.name AS n
      FROM module_augmentations a JOIN files f ON f.id = a.file_id`.execute(db);
    const chainReads = await sql`
      SELECT f.path AS f, tf.path AS tf, t.name AS tn, t.line AS tl
      FROM chain_reads r JOIN files f ON f.id = r.from_file_id
      JOIN symbols t ON t.id = r.to_id JOIN files tf ON tf.id = t.file_id`.execute(db);
    const fileFaces = await sql`
      SELECT f.path AS f, a.face AS x FROM file_faces a JOIN files f ON f.id = a.file_id`.execute(db);
    return {
      lines: linesOf({
        files: files.rows, edges: edges.rows, stars: stars.rows, imports: imports.rows,
        symbols: symbols.rows, reexportAliases: reexportAliases.rows, unresolvedStars: unresolvedStars.rows,
        chunks: chunks.rows, chunkFts: chunkFts.rows, identifierFts: identifierFts.rows,
        memberTypes: memberTypes.rows, constantTypes: constantTypes.rows, madeConstants: madeConstants.rows,
        boundConstants: boundConstants.rows, moduleAugmentations: moduleAugmentations.rows,
        chainReads: chainReads.rows, fileFaces: fileFaces.rows,
      }),
      unclassifiedTables: unclassified,
    };
  } finally {
    await db.destroy();
  }
}

/**
 * For the final tree: of the records the extractor emits that name something a file
 * imports, how many have a stored edge. One call record per file and name, one
 * structural record per class, kind and name.
 */
async function countUnresolvedNames(mast, clone, stateDir) {
  const { resolveConfig, openDatabase, sql, extractFile, walkProject } = mast;
  const config = resolveConfig({ projectRoot: clone });
  const db = openDatabase(stateDir);
  try {
    const importRows = new Map();
    for (const row of (await sql`
      SELECT f.path AS f, i.symbols AS s, i.resolved_path AS p FROM imports i JOIN files f ON f.id = i.file_id`.execute(db)).rows) {
      for (const name of JSON.parse(row.s)) importRows.set(`${row.f}\n${name}`, { resolvedPath: row.p });
    }
    const stored = new Set((await sql`
      SELECT e.edge_type AS t, ff.path AS fp, ts.name AS tn FROM edges e
      JOIN symbols fs ON fs.id = e.from_id JOIN files ff ON ff.id = fs.file_id
      JOIN symbols ts ON ts.id = e.to_id`.execute(db)).rows.map((e) => `${e.t}\n${e.fp}\n${e.tn}`));

    const empty = () => ({ records: 0, found: 0, not_found: 0, package_or_unresolved: 0, no_import_row: 0 });
    const counts = { import_calls: empty(), structural: empty() };
    const notFound = [];
    let extractFailures = 0;
    for (const entry of await walkProject(config)) {
      let result;
      try {
        result = extractFile(join(clone, entry.relativePath), config.resolved_project_root, config.context_lines,
          config.chunk_split_threshold, config.markdown_heading_depth);
      } catch {
        extractFailures++;
        continue;
      }
      const seen = new Set();
      for (const edge of result.edges) {
        const isImportCall = edge.edgeType === 'POTENTIAL_CALL' && edge.resolution === 'import';
        const isStructural = edge.edgeType === 'IMPLEMENTS' || edge.edgeType === 'EXTENDS';
        if (!isImportCall && !isStructural) continue;
        const key = isImportCall ? `call\n${edge.toName}` : `${edge.edgeType}\n${edge.fromName}\n${edge.toName}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const where = classifyImportedName({
          importRow: importRows.get(`${entry.relativePath}\n${edge.toName}`) ?? null,
          edgeStored: stored.has(`${edge.edgeType}\n${entry.relativePath}\n${edge.toName}`),
        });
        const bucket = isImportCall ? counts.import_calls : counts.structural;
        bucket.records++;
        bucket[where]++;
        if (where === 'not_found') notFound.push(`${edge.edgeType}|${entry.relativePath}|${edge.toName}`);
      }
    }
    return { ...counts, extract_failures: extractFailures, not_found: notFound.sort() };
  } finally {
    await db.destroy();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outPath = outPathOf({ out: args.out, name: args.name, cwd: process.cwd() });
  const source = resolve(args.repo ?? REPO_ROOT);
  const mast = await loadMast();
  const scratch = mkdtempSync(join(tmpdir(), 'mast-replay-'));
  const clone = join(scratch, 'clone');
  const replayState = join(scratch, 'state-replay');
  const fullState = join(scratch, 'state-full');
  const git = (...a) => execFileSync('git', ['-C', clone, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const cli = (...a) => execFileSync('node', [MAST_BIN, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });

  try {
    execFileSync('git', ['clone', '-q', '--no-hardlinks', source, clone]);
    const sourceHead = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    git('checkout', '-q', '--detach', sourceHead);
    const commits = git('rev-list', '--first-parent', '-n', String(args.commits + 1), 'HEAD').trim().split('\n').reverse();

    git('checkout', '-q', '--detach', commits[0]);
    cli('index', '--state-dir', replayState, clone);
    const filesWritten = [];
    const filesSkipped = [];
    for (let i = 1; i < commits.length; i++) {
      git('checkout', '-q', '--detach', commits[i]);
      const out = cli('index', '--incremental', '--state-dir', replayState, clone);
      const match = /files: (\d+) indexed, (\d+) skipped/.exec(out);
      filesWritten.push(match === null ? null : Number(match[1]));
      filesSkipped.push(match === null ? null : Number(match[2]));
      if (i % 20 === 0) process.stderr.write(`replayed ${i} of ${commits.length - 1}\n`);
    }
    const status = JSON.parse(cli('status', '--json', '--state-dir', replayState, clone));

    cli('index', '--state-dir', fullState, clone);
    const replayed = await dumpGraph(mast, replayState);
    const full = await dumpGraph(mast, fullState);
    const diff = diffDumps(replayed.lines, full.lines);
    const written = filesWritten.filter((n) => n !== null).sort((a, b) => a - b);
    const unclassified = [...new Set([...replayed.unclassifiedTables, ...full.unclassifiedTables])].sort();
    const verdict = verdictOf({
      missing: diff.missing.length,
      extra: diff.extra.length,
      pendingRepairs: status.pending_edge_repairs ?? 0,
      staleFiles: status.stale_files ?? 0,
      steps: commits.length - 1,
      runsThatWroteAFile: written.filter((n) => n > 0).length,
      unclassifiedTables: unclassified,
    });

    const result = {
      instrument: 'eval-suite/replay-check.mjs',
      name: args.name,
      ran_at: new Date().toISOString(),
      mast_commit: execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      mast_tree_dirty: execFileSync('git', ['-C', REPO_ROOT, 'status', '--porcelain', '--', 'src'], { encoding: 'utf8' }).trim() !== '',
      replayed: { base: commits[0], final: commits[commits.length - 1], commits: commits.length - 1, commits_asked_for: args.commits },
      runs_that_wrote_a_file: written.filter((n) => n > 0).length,
      files_written_per_run: { max: written[written.length - 1] ?? null, total: written.reduce((a, b) => a + b, 0), unparsed_runs: filesWritten.length - written.length },
      files_skipped_per_run: { min: Math.min(...filesSkipped.filter((n) => n !== null)), max: Math.max(...filesSkipped.filter((n) => n !== null)) },
      status_after_replay: { stale_files: status.stale_files, pending_edge_repairs: status.pending_edge_repairs, index_fresh: status.index_fresh },
      // Rows, not distinct lines: two dumps whose rows are the same but counted
      // differently are the drift this check exists to catch (D228).
      rows: { after_replay: replayed.lines.length, full_index: full.lines.length },
      tables_dumped: DUMPED_TABLES,
      tables_without_lines: TABLES_WITHOUT_LINES,
      tables_unclassified: unclassified,
      missing_after_replay: diff.missing,
      extra_after_replay: diff.extra,
      verdict,
      imported_names_on_the_final_tree: await countUnresolvedNames(mast, clone, fullState),
    };
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ ...result, missing_after_replay: diff.missing.length, extra_after_replay: diff.extra.length,
      imported_names_on_the_final_tree: { ...result.imported_names_on_the_final_tree, not_found: result.imported_names_on_the_final_tree.not_found.length } }, null, 2));
    console.log(`${verdict.pass ? 'PASS' : 'FAIL'}  ${outPath}`);
    for (const reason of verdict.reasons) console.log(`  ${reason}`);
    return verdict.pass ? 0 : 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(err.message);
    process.exitCode = 2;
  }
}
