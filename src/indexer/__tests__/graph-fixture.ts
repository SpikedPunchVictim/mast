import { createHash } from 'node:crypto';
import { FILE_TOP_LEVEL } from '../../ast/types.js';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sql } from 'kysely';
import { expect } from 'vitest';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { openDatabase } from '../../graph/db.js';
import { checkChunkSearchIndex } from '../../graph/__tests__/chunk-search-check.js';
import { runIndex } from '../index.js';

// ---------------------------------------------------------------------------
// Shared fixture for graph-correctness tests
// (adr/proposals/incremental-graph-correctness, T1 and T14).
//
// Two comparisons, and they catch different defects:
//
//   expectGraphEqualsFullIndex — the stored graph against a fresh full index
//   of the same tree. Catches an incremental run that loses or keeps an edge
//   (D080, D081, D084), or leaves any other stored row as it was (D132, D133).
//   It cannot see an edge the full index itself gets wrong.
//
//   expectEdges — a full index against edges written out by hand. Catches what
//   the first cannot (D083, D085, D086), because the expected side does not
//   come from mast.
//
// Edges are compared by name, never by id: ids change on every re-write.
// ---------------------------------------------------------------------------

/** Edge types a hand-written list covers unless the caller narrows it. */
export const RESOLVED_EDGE_TYPES = ['POTENTIAL_CALL', 'EXTENDS', 'IMPLEMENTS'] as const;

export interface GraphDump {
  /** `TYPE [resolution] from-file:from-symbol -> to-file:to-symbol`, sorted. */
  readonly edges: readonly string[];
  /** `from-file => to-file` for each star re-export row, sorted. */
  readonly stars: readonly string[];
  /** `file <- module {symbols} -> resolved-path|external|unresolved`, sorted. */
  readonly imports: readonly string[];
}

/** Creates an empty scratch project directory. The caller removes it. */
export function makeProject(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `mast-${prefix}-`));
}

/** Writes `files` (relative path to content) under `projectDir`. */
export function writeFiles(projectDir: string, files: Readonly<Record<string, string>>): void {
  for (const [relativePath, content] of Object.entries(files)) {
    const absolute = join(projectDir, relativePath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
}

/**
 * Rewrites one file and moves its mtime forward by two whole seconds. mast
 * stamps files in seconds, so an edit inside the same second as the last index
 * run is invisible to an incremental run; a real editor never lands there, a
 * test always does.
 */
export function editFile(projectDir: string, relativePath: string, content: string): void {
  const absolute = join(projectDir, relativePath);
  mkdirSync(dirname(absolute), { recursive: true });
  let previousSeconds = Math.floor(Date.now() / 1000);
  try {
    previousSeconds = Math.max(previousSeconds, Math.floor(statSync(absolute).mtimeMs / 1000));
  } catch {
    // A file being created has no previous stamp; the clock reading stands.
  }
  writeFileSync(absolute, content);
  const next = previousSeconds + 2;
  utimesSync(absolute, next, next);
}

export function configFor(projectDir: string, stateDir?: string): ResolvedConfig {
  return resolveConfig({
    projectRoot: projectDir,
    ...(stateDir !== undefined ? { stateDirOverride: stateDir } : {}),
  });
}

export async function indexFull(projectDir: string, stateDir?: string): Promise<void> {
  await runIndex(configFor(projectDir, stateDir), { incremental: false });
}

export async function indexIncremental(projectDir: string): Promise<void> {
  await runIndex(configFor(projectDir), { incremental: true });
}

/**
 * The graph as names. `withResolution` is on for index-against-index
 * comparisons, where the label must match too, and off for hand-written lists,
 * where it would make every expected line restate an implementation detail.
 */
export async function dumpGraph(
  config: ResolvedConfig,
  options: { readonly withResolution: boolean; readonly edgeTypes?: readonly string[] },
): Promise<GraphDump> {
  const db = openDatabase(config.resolved_state_dir);
  try {
    const edgeRows = (
      await sql<{ t: string; r: string; n: number | null; fp: string; fn: string; tp: string; tn: string }>`
        SELECT e.edge_type AS t, COALESCE(e.resolution, '') AS r, e.one_of AS n,
               ff.path AS fp, fs.name AS fn, tf.path AS tp, ts.name AS tn
        FROM edges e
        JOIN symbols fs ON fs.id = e.from_id JOIN files ff ON ff.id = fs.file_id
        JOIN symbols ts ON ts.id = e.to_id   JOIN files tf ON tf.id = ts.file_id
        WHERE COALESCE(e.resolution, '') != 'checker'`.execute(db)
    ).rows;
    const starRows = (
      await sql<{ f: string; t: string }>`
        SELECT a.path AS f, b.path AS t FROM re_export_files x
        JOIN files a ON a.id = x.from_file_id JOIN files b ON b.id = x.to_file_id`.execute(db)
    ).rows;
    const importRows = (
      await sql<{ f: string; m: string; s: string; a: string | null; x: number; p: string | null }>`
        SELECT f.path AS f, i.module AS m, i.symbols AS s, i.exported_as AS a, i.is_external AS x,
               i.resolved_path AS p
        FROM imports i JOIN files f ON f.id = i.file_id`.execute(db)
    ).rows;

    const wanted = options.edgeTypes === undefined ? null : new Set(options.edgeTypes);
    const edges = edgeRows
      .filter((e) => wanted === null || wanted.has(e.t))
      .map((e) => {
        const label = options.withResolution && e.r !== '' ? `${e.t} [${e.r}]` : e.t;
        // One of several declarations a call on a union may run, and how many.
        const several = e.n === null ? '' : ` (one of ${String(e.n)})`;
        return `${label}${several} ${e.fp}:${e.fn} -> ${e.tp}:${e.tn}`;
      });
    return {
      // A set first: two call sites in one function are two rows and one fact.
      edges: [...new Set(edges)].sort(),
      stars: starRows.map((s) => `${s.f} => ${s.t}`).sort(),
      imports: importRows
        .map((i) => `${i.f} <- ${i.m} ${i.s}${i.a === null ? '' : ` as ${i.a}`} -> ${i.p ?? (i.x === 1 ? 'external' : 'unresolved')}`)
        .sort(),
    };
  } finally {
    await db.destroy();
  }
}

/**
 * The symbols of the stored graph of `projectDir`, as `kind file:name`, with
 * `exported ` before the kind of an exported one. Sorted; a name declared
 * twice in a file is listed twice.
 */
export async function dumpSymbols(projectDir: string): Promise<readonly string[]> {
  const db = openDatabase(configFor(projectDir).resolved_state_dir);
  try {
    const rows = (
      await sql<{ k: string; p: string; n: string; x: number }>`
        SELECT s.kind AS k, f.path AS p, s.name AS n, s.is_exported AS x
        FROM symbols s JOIN files f ON f.id = s.file_id`.execute(db)
    ).rows;
    return rows.map((r) => `${r.x === 1 ? 'exported ' : ''}${r.k} ${r.p}:${r.n}`).sort();
  } finally {
    await db.destroy();
  }
}

/**
 * T14. Runs a full index of `projectDir` and requires its edges of the given
 * types to equal `expected`, in both directions: a missing edge and an extra
 * one both fail.
 */
export async function expectEdges(
  projectDir: string,
  expected: readonly string[],
  edgeTypes: readonly string[] = RESOLVED_EDGE_TYPES,
): Promise<void> {
  await indexFull(projectDir);
  await expectStoredEdges(projectDir, expected, edgeTypes);
}

/** As `expectEdges`, against the graph as it stands, with no index run first. */
export async function expectStoredEdges(
  projectDir: string,
  expected: readonly string[],
  edgeTypes: readonly string[] = RESOLVED_EDGE_TYPES,
): Promise<void> {
  const dump = await dumpGraph(configFor(projectDir), { withResolution: false, edgeTypes });
  expect(comparedEdges(dump.edges, expected)).toEqual([...expected].sort());
}

/**
 * `stored` without the calls made from a file's top-level code, unless
 * `expected` lists one. A fixture's `export const a = new A()` is a call of
 * its own (R-15), and is there to give `a` a type: what those tests are about
 * is who calls through it.
 */
export function comparedEdges(stored: readonly string[], expected: readonly string[]): readonly string[] {
  const isTopLevel = (edge: string): boolean => edge.includes(`:${FILE_TOP_LEVEL} -> `);
  return expected.some(isTopLevel) ? stored : stored.filter((edge) => !isTopLevel(edge));
}

/**
 * The stored edges of the given types with each end as `file:name@line`, after
 * a full index. `expectEdges` names an end by file and name, which two
 * declarations of one name in a file share (D121); the line says which row.
 */
export async function expectEdgeRows(
  projectDir: string,
  expected: readonly string[],
  edgeTypes: readonly string[] = RESOLVED_EDGE_TYPES,
): Promise<void> {
  await indexFull(projectDir);
  const db = openDatabase(configFor(projectDir).resolved_state_dir);
  try {
    const rows = (
      await sql<{ t: string; line: string }>`
        SELECT e.edge_type AS t,
               e.edge_type || ' ' || ff.path || ':' || fs.name || '@' || fs.line ||
               ' -> ' || tf.path || ':' || ts.name || '@' || ts.line AS line
        FROM edges e
        JOIN symbols fs ON fs.id = e.from_id JOIN files ff ON ff.id = fs.file_id
        JOIN symbols ts ON ts.id = e.to_id   JOIN files tf ON tf.id = ts.file_id`.execute(db)
    ).rows;
    const wanted = new Set(edgeTypes);
    expect([...new Set(rows.filter((r) => wanted.has(r.t)).map((r) => r.line))].sort()).toEqual([...expected].sort());
  } finally {
    await db.destroy();
  }
}

/**
 * One line per `member_types` row: `[static ]file:Owner.member[()] is [a promise of ](file:Type|itself|what argument N constructs|argument N itself)`,
 * and `file:function() is …` for what a function returns. A generic type of the declaration's own type parameter is
 * `file:Type, carrying its type argument at N` for what is returned, and `what argument N carries, as file:Type at N`
 * for a parameter the call returns the type argument of.
 */
const MEMBER_TYPE_LINES = sql<{ line: string }>`
  SELECT CASE WHEN m.is_static = 1 THEN 'static ' ELSE '' END || of.path || ':' || o.name ||
         CASE WHEN m.member = '' THEN '' ELSE '.' || m.member END ||
         CASE WHEN m.is_call = 1 THEN '()' ELSE '' END || ' is ' ||
         CASE WHEN m.awaited = 1 THEN 'a promise of ' ELSE '' END ||
         CASE WHEN m.argument IS NOT NULL AND m.type_argument IS NOT NULL THEN 'what argument ' || m.argument || ' carries, as ' || tf.path || ':' || t.name || ' at ' || m.type_argument
              WHEN m.argument IS NOT NULL AND m.is_self = 1 THEN 'argument ' || m.argument || ' itself'
              WHEN m.argument IS NOT NULL THEN 'what argument ' || m.argument || ' constructs'
              WHEN m.is_self = 1 THEN 'itself'
              WHEN m.type_argument IS NOT NULL THEN tf.path || ':' || t.name || ', carrying its type argument at ' || m.type_argument
              ELSE tf.path || ':' || t.name END ||
         CASE WHEN m.part > 0 THEN ', part ' || m.part ELSE '' END AS line
  FROM member_types m
  JOIN symbols o ON o.id = m.owner_id JOIN files of ON of.id = o.file_id
  JOIN symbols t ON t.id = m.type_id  JOIN files tf ON tf.id = t.file_id`;

/** Runs a full index of `projectDir` and requires its stored member types to equal `expected`. */
export async function expectMemberTypes(projectDir: string, expected: readonly string[]): Promise<void> {
  await indexFull(projectDir);
  const db = openDatabase(configFor(projectDir).resolved_state_dir);
  try {
    const rows = (await MEMBER_TYPE_LINES.execute(db)).rows.map((r) => r.line).sort();
    expect(rows).toEqual([...expected].sort());
  } finally {
    await db.destroy();
  }
}

/** Everything `dumpGraph` leaves out, for index-against-index comparison only. */
export interface StoredRowsDump {
  /** One line per symbol row: kind, place, line, export flag, both hashes, a class's field names. */
  readonly symbols: readonly string[];
  /** One line per import row that has local names. */
  readonly importAliases: readonly string[];
  readonly reexportAliases: readonly string[];
  readonly unresolvedStars: readonly string[];
  /** One line per chunk: place, type, names, export flag, a hash of its text. */
  readonly chunks: readonly string[];
  /**
   * One line per chunk's FTS rows, what search reads: the chunk they index and a hash of
   * the text. Keyed by the chunk and not by FTS5's rowid, which is a block the allocator
   * hands out and moves between two indexes of one tree (measured 2026-10-15).
   */
  readonly chunkFts: readonly string[];
  /** One line per chunk's identifier index row, what a potential match reads. */
  readonly identifierFts: readonly string[];
  /**
   * One line per edge row, with its call line and context, and the line of the row at each
   * end: two declarations of one name in a file are two rows (D121). Not a set: two calls are
   * two lines.
   */
  readonly edgeRows: readonly string[];
  /** One line per file row: the schema version that wrote it (D142). */
  readonly fileMarks: readonly string[];
  /** One line per stored member type: the owner, the member, and the row of its type. */
  readonly faces: readonly string[];
  readonly memberTypes: readonly string[];
  /** One line per row a file's chain walks read. */
  readonly chainReads: readonly string[];
  /** One line per constant a file exports with a stored type. */
  readonly constantTypes: readonly string[];
  /** One line per constant set to a call that writes one type argument. */
  readonly madeConstants: readonly string[];
  /** One line per constant set to a method bound to the value it was read from. */
  readonly boundConstants: readonly string[];
  /** One line per module a file augments, and the name it adds there (D186). */
  readonly moduleAugmentations: readonly string[];
}

/**
 * The tables `dumpGraph` and `dumpStoredRows` between them read a line from. Every table of
 * the schema is here or in `TABLES_WITHOUT_ROWS`.
 */
export const DUMPED_TABLES: readonly string[] = [
  'files', 'symbols', 'edges', 're_export_files', 'imports',
  'file_faces',
  'reexport_aliases', 'star_reexport_unresolved', 'chunks', 'chunk_fts', 'identifier_fts',
  'member_types', 'constant_types', 'made_constants', 'bound_constants',
  'module_augmentations', 'chain_reads',
];

/** The tables of the schema neither dump reads a row from, and why each is left out. */
export const TABLES_WITHOUT_ROWS: Readonly<Record<string, string>> = {
  // `indexIncremental` leaves these for the repair pass, and `mast status` reports them.
  // The T14 tests assert on the repair itself, so a row here is not a silent omission.
  edge_repair_pending: 'read by the repair pass, which the T14 tests assert on',
  // A tool call writes these, never an index run.
  metrics: 'tool-call telemetry, which no index run writes',
  metrics_daily: 'tool-call telemetry, which no index run writes',
  // The `--checker` pass caches these, and the pass is off unless it is asked for.
  checker_verdicts: 'the `--checker` pass cache, which no ordinary index run writes',
};

/**
 * The rows `dumpGraph` does not list (D134). Kept apart from it because its
 * other callers compare with lists written by hand, where a hash or a line
 * number would make every expected line restate an implementation detail.
 * `chunks.file_mtime` and every id are left out: they differ between two
 * indexes of one tree.
 */
export async function dumpStoredRows(config: ResolvedConfig): Promise<StoredRowsDump> {
  const db = openDatabase(config.resolved_state_dir);
  try {
    const lines = async (query: ReturnType<typeof sql<{ line: string }>>): Promise<readonly string[]> =>
      (await query.execute(db)).rows.map((r) => r.line).sort();
    const chunkRows = (
      await sql<{ place: string; content: string }>`
        SELECT file_path || ':' || start_line || '-' || end_line || ' ' || chunk_type || ' ' ||
               COALESCE(symbol_name, '') || ' in ' || COALESCE(parent_symbol, '') ||
               ' exported ' || is_exported || ' ' || language AS place, content
        FROM chunks`.execute(db)
    ).rows;
    return {
      symbols: await lines(sql<{ line: string }>`
        SELECT s.kind || ' ' || f.path || ':' || s.name || ' line ' || s.line || ' exported ' ||
               s.is_exported || ' decl ' || COALESCE(s.declaration_hash, '') || ' body ' ||
               COALESCE(s.body_hash, '') || ' fields ' || COALESCE(s.fields, '') ||
               ' static ' || COALESCE(s.is_static, '') AS line
        FROM symbols s JOIN files f ON f.id = s.file_id`),
      importAliases: await lines(sql<{ line: string }>`
        SELECT f.path || ' <- ' || i.module || ' ' || i.aliases AS line
        FROM imports i JOIN files f ON f.id = i.file_id WHERE i.aliases IS NOT NULL`),
      reexportAliases: await lines(sql<{ line: string }>`
        SELECT f.path || ': ' || a.exported_name || ' is ' || a.source_name AS line
        FROM reexport_aliases a JOIN files f ON f.id = a.file_id`),
      unresolvedStars: await lines(sql<{ line: string }>`
        SELECT f.path || ' * ' || u.module AS line
        FROM star_reexport_unresolved u JOIN files f ON f.id = u.file_id`),
      chunks: chunkRows
        .map((c) => `${c.place} ${createHash('sha256').update(c.content).digest('hex').slice(0, 12)}`)
        .sort(),
      chunkFts: await lines(sql<{ line: string }>`
        SELECT file_path || ':' || chunk_id || ' ' || COALESCE(symbol_name, '') || ' ' || content AS line
        FROM chunk_fts`),
      identifierFts: await lines(sql<{ line: string }>`
        SELECT file_path || ':' || chunk_id || ' ' || identifiers AS line FROM identifier_fts`),
      edgeRows: await lines(sql<{ line: string }>`
        SELECT e.edge_type || ' ' || ff.path || ':' || fs.name || '@' || fs.line ||
               ' -> ' || tf.path || ':' || ts.name || '@' || ts.line ||
               ' line ' || COALESCE(e.call_line, '') || ' ' || COALESCE(e.context, '') ||
               COALESCE(' one of ' || e.one_of, '') AS line
        FROM edges e
        JOIN symbols fs ON fs.id = e.from_id JOIN files ff ON ff.id = fs.file_id
        JOIN symbols ts ON ts.id = e.to_id   JOIN files tf ON tf.id = ts.file_id
        WHERE COALESCE(e.resolution, '') != 'checker'`),
      fileMarks: await lines(sql<{ line: string }>`
        SELECT path || ' written by ' || COALESCE(written_by, 'another version') AS line FROM files`),
      faces: await lines(sql<{ line: string }>`
        SELECT f.path || ' shows ' || a.face AS line FROM file_faces a JOIN files f ON f.id = a.file_id`),
      memberTypes: await lines(MEMBER_TYPE_LINES),
      chainReads: await lines(sql<{ line: string }>`
        SELECT f.path || ' read ' || tf.path || ':' || ts.name || '@' || ts.line AS line
        FROM chain_reads r JOIN files f ON f.id = r.from_file_id
        JOIN symbols ts ON ts.id = r.to_id JOIN files tf ON tf.id = ts.file_id`),
      constantTypes: await lines(sql<{ line: string }>`
        SELECT f.path || ':' || c.name || ' is ' || tf.path || ':' || ts.name || '@' || ts.line AS line
        FROM constant_types c JOIN files f ON f.id = c.file_id
        JOIN symbols ts ON ts.id = c.type_id JOIN files tf ON tf.id = ts.file_id`),
      madeConstants: await lines(sql<{ line: string }>`
        SELECT CASE WHEN c.is_exported = 1 THEN 'exported ' ELSE '' END || f.path || ':' || c.name || ' is made by ' ||
               mf.path || ':' || ms.name || '@' || ms.line || ' for ' || tf.path || ':' || ts.name || '@' || ts.line AS line
        FROM made_constants c JOIN files f ON f.id = c.file_id
        JOIN symbols ms ON ms.id = c.maker_id JOIN files mf ON mf.id = ms.file_id
        JOIN symbols ts ON ts.id = c.type_id JOIN files tf ON tf.id = ts.file_id`),
      boundConstants: await lines(sql<{ line: string }>`
        SELECT CASE WHEN c.is_exported = 1 THEN 'exported ' ELSE '' END || f.path || ':' || c.name || ' is ' || c.member ||
               ' of ' || tf.path || ':' || ts.name || '@' || ts.line AS line
        FROM bound_constants c JOIN files f ON f.id = c.file_id
        JOIN symbols ts ON ts.id = c.type_id JOIN files tf ON tf.id = ts.file_id`),
      moduleAugmentations: await lines(sql<{ line: string }>`
        SELECT f.path || ' augments ' || a.module || ' in ' || a.module_path || ' with ' || a.name AS line
        FROM module_augmentations a JOIN files f ON f.id = a.file_id`),
    };
  } finally {
    await db.destroy();
  }
}

/**
 * The rows of `chunk_fts` read back from `chunks`, so the dump above cannot see
 * one whose words are missing or left behind. FTS5's own comparison can.
 */
async function expectChunkSearchInStep(config: ResolvedConfig): Promise<void> {
  const db = openDatabase(config.resolved_state_dir);
  try {
    await checkChunkSearchIndex(db);
  } finally {
    await db.destroy();
  }
}

/**
 * T1. Requires the stored graph of `projectDir` to equal a fresh full index of
 * the same tree, built into a state directory of its own so the stored graph
 * is not disturbed. `withChunks: false` is for a test whose own chunk store is
 * a fake that keeps nothing.
 */
export async function expectGraphEqualsFullIndex(
  projectDir: string,
  options: { readonly withChunks: boolean } = { withChunks: true },
): Promise<void> {
  const freshStateDir = mkdtempSync(join(tmpdir(), 'mast-fresh-state-'));
  try {
    await indexFull(projectDir, freshStateDir);
    const stored = await dumpGraph(configFor(projectDir), { withResolution: true });
    const fresh = await dumpGraph(configFor(projectDir, freshStateDir), { withResolution: true });
    expect(stored).toEqual(fresh);
    const storedRows = await dumpStoredRows(configFor(projectDir));
    await expectChunkSearchInStep(configFor(projectDir));
    const freshRows = await dumpStoredRows(configFor(projectDir, freshStateDir));
    const withoutChunks = (rows: StoredRowsDump): StoredRowsDump => ({ ...rows, chunks: [], chunkFts: [], identifierFts: [] });
    expect(options.withChunks ? storedRows : withoutChunks(storedRows)).toEqual(
      options.withChunks ? freshRows : withoutChunks(freshRows),
    );
  } finally {
    rmSync(freshStateDir, { recursive: true, force: true });
  }
}
