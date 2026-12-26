import Sqlite from 'better-sqlite3';
import { join } from 'node:path';
import { Kysely, SqliteDialect, sql } from 'kysely';
import { UserError } from '../user-error.js';
import { withCachedStatements } from './statement-cache.js';
import type { ColumnType, Generated } from 'kysely';

// ---------------------------------------------------------------------------
// Table schema types
// ---------------------------------------------------------------------------

/**
 * SQLite stores booleans as INTEGER (0 | 1).
 * `BoolCol` makes this explicit at the type level so callers know to coerce.
 */
type BoolCol = ColumnType<number, 0 | 1, 0 | 1>;

/**
 * One end of the rowid block a file's rows occupy in an FTS5 virtual table
 * (see {@link FilesTable.ident_fts_lo}). Nullable, and optional on insert, so
 * that a row written before this column existed reads back as SQL NULL. A file
 * that produced no rows is not NULL: it records the empty range `lo 0, hi -1`,
 * because a delete that finds NULL scans the whole table (D082).
 */
type FtsRowidCol = ColumnType<number | null, number | null | undefined, number | null>;

interface FilesTable {
  readonly id: Generated<number>;
  readonly path: string;
  readonly language: string;
  readonly mtime: number;
  /** Null when it was too recent to trust: the next check compares the content. */
  readonly ctime: ColumnType<number | null, number | null | undefined, number | null>;
  readonly size: ColumnType<number | null, number | null | undefined, number | null>;
  /** Git blob id of the bytes this row was made from. */
  readonly content_hash: ColumnType<string | null, string | null | undefined, string | null>;
  /** 1 when the parser could not read part of the file, and declarations may be missing (D381). */
  readonly partly_read: ColumnType<number | null, number | null | undefined, number | null>;
  /**
   * Inclusive bounds of the contiguous `identifier_fts` rowid block this file
   * owns: `0` and `-1` when the file has no rows there (markdown never has),
   * NULL when the row was written before Stage 4.6 added the column (or before
   * D082's fix, for a file with no rows).
   *
   * This exists because FTS5 cannot answer `WHERE file_path = ?` with anything
   * but a full table scan — `xBestIndex` refuses equality constraints on
   * ordinary columns, so the delete on re-index cost O(corpus) per changed
   * file (measured: 3.0 ms at T1 rising to 151.6 ms at T9, exponent 1.32).
   * A rowid is the one column FTS5 *will* seek on, so recording the block
   * turns that delete into O(rows-in-this-file). See `populate.ts`
   * `deleteIdentifierBlock` for why the deletes are issued one rowid at a time
   * rather than as a single `BETWEEN` range.
   */
  readonly ident_fts_lo: FtsRowidCol;
  /** Upper bound of the `identifier_fts` block — see {@link FilesTable.ident_fts_lo}. */
  readonly ident_fts_hi: FtsRowidCol;
  /**
   * The schema version of the mast that wrote this row, NULL when that mast
   * did not know the column. `index.json` is one value for the whole index; a
   * running server of another version rewrites one file at a time and leaves
   * the stamp alone (D142). A row whose mark is not this version's is treated
   * as changed by the index run and by the freshness measure.
   */
  readonly written_by: string | null;
}

interface SymbolsTable {
  readonly id: Generated<number>;
  readonly name: string;
  /** `function | class | interface | type | const | method` */
  readonly kind: string;
  readonly file_id: number;
  readonly line: number;
  readonly is_exported: BoolCol;
  /** sha256 of signature text only (excludes body). Null until first index. */
  readonly declaration_hash: string | null;
  /** sha256 of body text; for class_shell, over sorted member signatures. */
  readonly body_hash: string | null;
  /**
   * On a class row: the names it declares as fields, as JSON
   * `{"instance":[...],"static":[...]}`. NULL when it has none, and on every
   * other row. A field has no row of its own (D115).
   */
  readonly fields: string | null;
  /**
   * 1 on a method declared `static`, 0 on any other row. NULL on a row an
   * earlier build of this schema wrote, which is read as 0 (D118).
   */
  readonly is_static: ColumnType<number | null, 0 | 1 | undefined, 0 | 1>;
  /**
   * 1 on a declaration that is its file's default export, 0 on any other row.
   * NULL on a row an earlier build of this schema wrote, read as 0 (D148).
   */
  readonly is_default_export: ColumnType<number | null, 0 | 1 | undefined, 0 | 1>;
}

/**
 * Edge types:
 * - `POTENTIAL_CALL` — name-resolved call site
 * - `IMPLEMENTS` — class implements interface
 * - `EXTENDS` — class/interface extends another
 * - `MADE_OF` — a type alias to a type it names: `type A = B & C` is made of `B` and `C`
 * - `ONE_OF` — a type alias to a member of the union it is: `type A = B | C` is one of `B`, `C`
 * - `UNPLACED_PARENT` — a row to itself, where a parent it names has no row
 * - `RE_EXPORTS` — symbol-to-symbol re-export
 * - `PARENT_OF` — class → method (class body decomposition)
 */
interface EdgesTable {
  readonly from_id: number;
  readonly to_id: number;
  readonly edge_type: string;
  /** Resolution rule for POTENTIAL_CALL edges (§10.3.1); `NAMESPACE_PARENT` for a parent written through a namespace import; null for others. */
  readonly resolution: string | null;
  /** 1-indexed source line of the call site; null for non-call edges. */
  readonly call_line: number | null;
  /** Trimmed source text of the call-site line; null for non-call edges. */
  readonly context: string | null;
  /**
   * On a call edge from a receiver declared with a union whose members lead to
   * several declarations of the method: how many. The call runs one of them,
   * and which is not known. Null on every other edge.
   */
  readonly one_of: number | null;
}

/** File-level re-export: `export * from '...'` */
interface ReExportFilesTable {
  readonly from_file_id: number;
  readonly to_file_id: number;
}

/**
 * What a member of a class or an interface is declared to be: the row of the
 * one type its annotation names. A member with no row here has no annotation,
 * or one that names no single indexed type.
 */
interface MemberTypesTable {
  readonly owner_id: number;
  readonly member: string;
  readonly is_static: number;
  /** 1 when `type_id` is what calling the member returns, 0 when it is what reading it gives. */
  readonly is_call: number;
  /** 1 when the type is written inside `Promise<…>`. */
  readonly awaited: number;
  /**
   * 1 when the type is written `this`: the row the member was read on. `type_id` is then the owner.
   * With `argument` set and no `type_argument`, 1 when the call returns the value given there as it is.
   */
  readonly is_self: number;
  readonly type_id: number;
  /**
   * Set when the type is what the class written as this argument of the call
   * constructs, counted from 0: the caller's file says which class, and
   * `type_id` is then the owner.
   */
  readonly argument: number | null;
  /**
   * Set when `type_id` is a generic type written with the declaration's own
   * type parameter as this one of its type arguments, counted from 0. With no
   * `argument`: what the function returns, carrying the type argument a call
   * of it writes. With `argument`: the type of the parameter at that
   * position, and the call returns what the value given there carries.
   */
  readonly type_argument: number | null;
  /**
   * Which part of an intersection `type_id` is, counted from 0 in the order
   * written. 0 for a type that is no intersection. The parts stored end
   * before the first that is not one type with a row.
   */
  readonly part: number;
}

/**
 * A constant declared at the top level of a file and set to a call of a
 * function with one type argument written (`const ref = make<X>(…)`):
 * `maker_id` is the function's row and `type_id` the row of `X`.
 */
interface MadeConstantsTable {
  readonly file_id: number;
  readonly name: string;
  /** 1 when the constant is declared in an `export` statement. */
  readonly is_exported: number;
  readonly maker_id: number;
  readonly type_id: number;
}

/**
 * A constant at the top level of a file set to a method bound to the value it
 * was read from (`const run = tool.run.bind(tool)`): calling it calls the
 * method `member` of the type `tool` is declared with, or of a type above it.
 */
interface BoundConstantsTable {
  readonly file_id: number;
  readonly name: string;
  /** 1 when the constant is declared in an `export` statement. */
  readonly is_exported: number;
  readonly type_id: number;
  readonly member: string;
}

/**
 * A name a file exports that has no symbol row, so the key is its file and
 * name: a constant, a variable, a namespace, a local exported in a list. For
 * a constant that says the one type it is, `type_id` is the row of the type
 * its annotation names, or of the class it is constructed from.
 */
interface ConstantTypesTable {
  readonly file_id: number;
  readonly name: string;
  /** Null for a name the file exports that says no one type. */
  readonly type_id: number | null;
}

/**
 * A name that a `declare module '<specifier>' { … }` block in `file_id`
 * declares, with the file the specifier resolves to. The names are those of
 * the classes, interfaces and functions it adds members or overloads to, which
 * the module's own file does not list. A specifier that leads to no file has an
 * empty `module_path`: the run that adds the file finds the block by its row (D354).
 */
interface ModuleAugmentationsTable {
  readonly file_id: number;
  /** As written. Empty in an index older than schema 1.7.0. */
  readonly module: string;
  readonly module_path: string;
  readonly name: string;
}

/** A row that a chained call in the file was placed by reading, whether or not it got an edge. */
interface ChainReadsTable {
  readonly from_file_id: number;
  readonly to_id: number;
}

/**
 * Files whose edges are waiting to be resolved again: a run found them
 * affected by another file's change and stopped before reaching them
 * (`graph/importer-repair.ts`). Keyed by file id so that re-writing or deleting
 * the file, either of which makes the entry moot, removes it by cascade.
 */
interface EdgeRepairPendingTable {
  readonly file_id: number;
  /** 1 for a file that was written before the files importing it were looked for (D327). */
  readonly unannounced: ColumnType<number, 0 | 1 | undefined, 0 | 1>;
}

/**
 * One row per `export * from '<module>'` in a file whose relative `module`
 * matched no indexed file when the file's star rows were written.
 *
 * `re_export_files` holds only the stars that resolved, so without this a
 * barrel written before the file it names leaves nothing to find it by when
 * that file appears, and stays without the star row until a full index
 * (D090). Rows go by cascade with the file, and one is deleted when its star
 * resolves.
 */
interface StarReexportUnresolvedTable {
  readonly file_id: number;
  readonly module: string;
}

/**
 * One `export { source_name as exported_name }` of a file, with or without
 * `from`. The marker symbol holds `exported_name` only, and its `RE_EXPORTS`
 * edge exists only while the source resolves; this row is what ties the two
 * names together when it does not (D112).
 */
interface ReexportAliasesTable {
  readonly file_id: number;
  readonly exported_name: string;
  readonly source_name: string;
}

interface ImportsTable {
  readonly file_id: number;
  readonly module: string;
  /** JSON-serialised string[]. Stored as TEXT; parse on read. */
  readonly symbols: string;
  /** JSON object, local name to exported name, for `{ a as b }`; null when none is renamed. */
  readonly aliases: string | null;
  /** JSON string[]: the names under which the file exports all of the module; null when none. */
  readonly exported_as: string | null;
  readonly is_external: BoolCol;
  /** Null for external modules; resolved real path for monorepo imports. */
  readonly resolved_path: string | null;
}

interface MetricsTable {
  readonly id: Generated<number>;
  readonly tool_name: string;
  readonly call_timestamp: number;  // unix epoch seconds (REAL in SQLite)
  readonly tokens_returned: number;
  readonly tokens_full_file_upper_bound: number;
  readonly duration_ms: number;
  // Pre-Stage-7 rows (IMPLEMENTATION_PLAN.md "Stage 7: Vector-store
  // deletion") carry 'hybrid' | 'lexical'; every row written at or after
  // Stage 7.2 is NULL — no code produces a search mode any more.
  readonly mode: string | null;
  readonly session_id: string;
  readonly status: string;          // 'ok' | 'stale_returned' | 'error'
  /**
   * JSON of the salient tool arguments (query + filters for search; symbol
   * and/or file_path for signature/exports/callers/etc.), capped at 1,000
   * chars — the linked-chain measurability the capsule instrumentation
   * decision needs (IMPLEMENTATION_PLAN_VEXP.md §P, 2026-07-15). Null for
   * tools that do not yet record argument identity and for pre-migration rows.
   */
  readonly args_json: string | null;
  /**
   * JSON array of `{file_path, symbol_name}` identity pairs the tool
   * returned, in rank order, capped at 20 entries. Null for tools that do
   * not yet record result identity and for pre-migration rows.
   */
  readonly results_json: string | null;
  /**
   * JSON of ranker D's (declaration-exact, `../search/declex.ts`) fire
   * diagnostics and window effects on this `mast_search` call — the input
   * signal for the F18 kill-switch and re-entry criteria (M2 decision memo
   * condition 3). Null when D did not fire, or when the
   * `declaration_exact_ranker` flag was off, and for pre-migration rows.
   */
  readonly declex_json: string | null;
}

/**
 * Checker-pass classifications (`mast index --checker`, Stage 1.2). Additive —
 * a brand-new table needs no `CURRENT_SCHEMA_VERSION` bump, per the
 * `openDatabase` additive-migration precedent (§7.4).
 *
 * A verdict is keyed to the exact potential-match candidate it was computed
 * for: `queried_symbol_id` (the symbol collectPotentialMatchCandidates was
 * searching for) + `call_site_file_id`/`call_site_line` (the SAME chunk
 * identity `collectPotentialMatches` dedupes on, §9 mast_callers). This is
 * what lets a future call filter the exact same candidate out without
 * recomputing anything.
 *
 * Staleness: `call_site_file_id REFERENCES files(id) ON DELETE CASCADE` ties a
 * verdict's lifetime to the file row it was computed against — `populateFile`
 * deletes-and-replaces a file's `files` row on every content change (Phase 1
 * and JIT re-parse both go through it), which cascades away every verdict for
 * that file automatically, exactly like `symbols`/`edges`/`imports` already
 * do. `call_site_mtime` is a second, explicit guard checked at read time
 * (`queryCheckerVerdicts`) — defense in depth against any future write path
 * that touches `files.mtime` without a full delete/cascade. A stale verdict
 * silently suppressing a real new call site is this feature's severity-zero
 * failure mode (IMPLEMENTATION_PLAN_VEXP.md Stage 1.2 brief); the CASCADE and
 * the mtime check are two independent ways to close it.
 */
interface CheckerVerdictsTable {
  readonly queried_symbol_id: number;
  readonly call_site_file_id: number;
  readonly call_site_line: number;
  /** 'resolves_to_queried' | 'resolves_to_different' | 'non_call_site' — 'unresolved' is never persisted (leaves the candidate as a genuine potential match, no state to track). */
  readonly verdict: string;
  readonly call_site_mtime: number;
}

interface MetricsDailyTable {
  readonly day: string;             // ISO date e.g. '2026-05-13'
  readonly tool_name: string;
  readonly calls: number;
  readonly tokens_returned_total: number;
  readonly tokens_full_file_total: number;
  readonly avg_duration_ms: number;
}

/**
 * Chunk bodies (M1, `eval/GITNEXUS_COMPARISON.md` §15.1). Lives in `graph.db`
 * — NOT a separate `chunks.db` — so a chunk write joins the same per-file
 * `db.transaction()` as `symbols`/`edges`/`imports`/`chunk_fts`
 * (`graph/populate.ts`'s `populateFile`), closing the two-store consistency
 * seam the spike deliberately left open (`store/sqliteChunkStore.ts`'s
 * original SPIKE comment). Column set mirrors `LanceStore`'s chunk schema
 * (`store/lance.ts`, since deleted) so every consumer's `ChunkRecord` shape is
 * unchanged by the store swap.
 */
interface ChunksTable {
  /** What `chunk_fts` finds the row by. Declared, so that nothing renumbers it. */
  readonly id: Generated<number>;
  readonly chunk_id: string;
  readonly file_path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly content: string;
  readonly chunk_type: string;
  readonly symbol_name: string | null;
  readonly parent_symbol: string | null;
  readonly is_exported: BoolCol;
  readonly language: string;
  readonly file_mtime: number;
}

/**
 * FTS5 virtual table for BM25 full-text search over chunk content.
 *
 * `content` is the full-text indexed column (trigram tokeniser). Every column is
 * read from the `chunks` row whose `id` is this row's `rowid`; the index holds
 * no copy. Never written to by name: `CHUNK_SEARCH_TRIGGERS` does it.
 */
interface ChunkFtsTable {
  readonly rowid: ColumnType<number, number | undefined, number>;
  readonly content: string;
  readonly symbol_name: string | null;
  readonly chunk_id: string;
  readonly file_path: string;
}

/**
 * FTS5 virtual table for exact-identifier lookup.
 *
 * `identifiers` is the full-text indexed column (unicode61 with identifier
 * boundary separators). `chunk_id` and `file_path` are UNINDEXED.
 */
interface IdentifierFtsTable {
  /** FTS5's implicit rowid — see {@link ChunkFtsTable.rowid}. */
  readonly rowid: ColumnType<number, number | undefined, number>;
  readonly identifiers: string;
  readonly chunk_id: string;
  readonly file_path: string;
}

/** What other files can see of each file (see `graph/file-face.ts`). No row for a file an older mast indexed. */
export interface FileFacesTable {
  readonly file_id: number;
  readonly face: string;
}

// ---------------------------------------------------------------------------
// Database interface — maps table names to their row types
// ---------------------------------------------------------------------------

/** Full Kysely database schema for MAST's SQLite store. */
export interface MastDatabase {
  readonly files: FilesTable;
  readonly symbols: SymbolsTable;
  readonly edges: EdgesTable;
  readonly re_export_files: ReExportFilesTable;
  readonly member_types: MemberTypesTable;
  readonly constant_types: ConstantTypesTable;
  readonly made_constants: MadeConstantsTable;
  readonly bound_constants: BoundConstantsTable;
  readonly module_augmentations: ModuleAugmentationsTable;
  readonly chain_reads: ChainReadsTable;
  readonly file_faces: FileFacesTable;
  readonly edge_repair_pending: EdgeRepairPendingTable;
  readonly star_reexport_unresolved: StarReexportUnresolvedTable;
  readonly reexport_aliases: ReexportAliasesTable;
  readonly imports: ImportsTable;
  readonly metrics: MetricsTable;
  readonly metrics_daily: MetricsDailyTable;
  readonly checker_verdicts: CheckerVerdictsTable;
  readonly chunks: ChunksTable;
  readonly chunk_fts: ChunkFtsTable;
  readonly identifier_fts: IdentifierFtsTable;
}

export type Db = Kysely<MastDatabase>;

// ---------------------------------------------------------------------------
// Schema initialisation SQL
// ---------------------------------------------------------------------------

/**
 * Raw DDL for tables Kysely's schema builder cannot express:
 * FTS5 virtual tables and composite primary keys without a surrogate PK.
 */
const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS files (
  id           INTEGER PRIMARY KEY,
  path         TEXT NOT NULL UNIQUE,
  language     TEXT NOT NULL,
  mtime        REAL NOT NULL,
  ident_fts_lo INTEGER,
  ident_fts_hi INTEGER,
  written_by   TEXT,
  ctime        REAL,
  size         INTEGER,
  content_hash TEXT,
  partly_read  INTEGER
);

CREATE TABLE IF NOT EXISTS symbols (
  id               INTEGER PRIMARY KEY,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,
  file_id          INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  line             INTEGER NOT NULL,
  is_exported      INTEGER NOT NULL DEFAULT 0,
  declaration_hash TEXT,
  body_hash        TEXT,
  fields           TEXT,
  is_static        INTEGER,
  is_default_export INTEGER
);

CREATE TABLE IF NOT EXISTS edges (
  from_id    INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  to_id      INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  edge_type  TEXT NOT NULL,
  resolution TEXT,
  call_line  INTEGER,
  context    TEXT,
  one_of     INTEGER,
  PRIMARY KEY (from_id, to_id, edge_type)
);

CREATE TABLE IF NOT EXISTS re_export_files (
  from_file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  to_file_id    INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  PRIMARY KEY (from_file_id, to_file_id)
);

CREATE TABLE IF NOT EXISTS member_types (
  owner_id   INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  member     TEXT NOT NULL,
  is_static  INTEGER NOT NULL,
  is_call    INTEGER NOT NULL,
  awaited    INTEGER NOT NULL,
  is_self    INTEGER NOT NULL,
  type_id    INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  argument   INTEGER,
  type_argument INTEGER,
  part       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, member, is_static, is_call, part)
);
CREATE INDEX IF NOT EXISTS idx_member_types_type ON member_types(type_id);

CREATE TABLE IF NOT EXISTS constant_types (
  file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  type_id  INTEGER REFERENCES symbols(id) ON DELETE SET NULL,
  PRIMARY KEY (file_id, name)
);
CREATE INDEX IF NOT EXISTS idx_constant_types_type ON constant_types(type_id);
CREATE INDEX IF NOT EXISTS idx_constant_types_name ON constant_types(name);

CREATE TABLE IF NOT EXISTS made_constants (
  file_id      INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  is_exported  INTEGER NOT NULL,
  maker_id     INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  type_id      INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  PRIMARY KEY (file_id, name)
);
CREATE INDEX IF NOT EXISTS idx_made_constants_maker ON made_constants(maker_id);
CREATE INDEX IF NOT EXISTS idx_made_constants_type ON made_constants(type_id);
CREATE INDEX IF NOT EXISTS idx_made_constants_name ON made_constants(name);

CREATE TABLE IF NOT EXISTS bound_constants (
  file_id      INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  is_exported  INTEGER NOT NULL,
  type_id      INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  member       TEXT NOT NULL,
  PRIMARY KEY (file_id, name)
);
CREATE INDEX IF NOT EXISTS idx_bound_constants_type ON bound_constants(type_id);
CREATE INDEX IF NOT EXISTS idx_bound_constants_name ON bound_constants(name);

CREATE TABLE IF NOT EXISTS module_augmentations (
  file_id      INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  module       TEXT NOT NULL,
  module_path  TEXT NOT NULL,
  name         TEXT NOT NULL,
  PRIMARY KEY (file_id, module, name)
);
CREATE INDEX IF NOT EXISTS idx_module_augmentations_module ON module_augmentations(module_path, name);

CREATE TABLE IF NOT EXISTS file_faces (
  file_id  INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  face     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chain_reads (
  from_file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  to_id         INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  PRIMARY KEY (from_file_id, to_id)
);
CREATE INDEX IF NOT EXISTS idx_chain_reads_to ON chain_reads(to_id);

CREATE TABLE IF NOT EXISTS edge_repair_pending (
  file_id      INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  unannounced  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS star_reexport_unresolved (
  file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  module   TEXT NOT NULL,
  PRIMARY KEY (file_id, module)
);

CREATE TABLE IF NOT EXISTS reexport_aliases (
  file_id        INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  exported_name  TEXT NOT NULL,
  source_name    TEXT NOT NULL,
  PRIMARY KEY (file_id, exported_name)
);

CREATE TABLE IF NOT EXISTS imports (
  file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  module        TEXT NOT NULL,
  symbols       TEXT NOT NULL,
  is_external   INTEGER NOT NULL DEFAULT 0,
  resolved_path TEXT,
  aliases       TEXT,
  exported_as   TEXT
);

CREATE TABLE IF NOT EXISTS chunks (
  id            INTEGER PRIMARY KEY,
  chunk_id      TEXT NOT NULL UNIQUE,
  file_path     TEXT NOT NULL,
  start_line    INTEGER NOT NULL,
  end_line      INTEGER NOT NULL,
  content       TEXT NOT NULL,
  chunk_type    TEXT NOT NULL,
  symbol_name   TEXT,
  parent_symbol TEXT,
  is_exported   INTEGER NOT NULL DEFAULT 0,
  language      TEXT NOT NULL,
  file_mtime    REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chunks_file_path ON chunks(file_path);
CREATE INDEX IF NOT EXISTS idx_chunks_symbol_name ON chunks(symbol_name);

CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(
  content,
  symbol_name UNINDEXED,
  chunk_id    UNINDEXED,
  file_path   UNINDEXED,
  content       = 'chunks',
  content_rowid = 'id',
  tokenize    = 'trigram'
);

CREATE VIRTUAL TABLE IF NOT EXISTS identifier_fts USING fts5(
  identifiers,
  chunk_id  UNINDEXED,
  file_path UNINDEXED,
  tokenize = "unicode61 separators '.-_/()[]{}<>:;,=+*&|!?'"
);

CREATE INDEX IF NOT EXISTS idx_symbols_lookup   ON symbols(name, file_id, line, kind);
CREATE INDEX IF NOT EXISTS idx_symbols_file     ON symbols(file_id);
CREATE INDEX IF NOT EXISTS idx_edges_from       ON edges(from_id);
CREATE INDEX IF NOT EXISTS idx_edges_to         ON edges(to_id);
CREATE INDEX IF NOT EXISTS idx_imports_file     ON imports(file_id);
CREATE INDEX IF NOT EXISTS idx_imports_resolved ON imports(resolved_path);

CREATE TABLE IF NOT EXISTS metrics (
  id                           INTEGER PRIMARY KEY,
  tool_name                    TEXT NOT NULL,
  call_timestamp               REAL NOT NULL,
  tokens_returned              INTEGER NOT NULL,
  tokens_full_file_upper_bound INTEGER NOT NULL,
  duration_ms                  INTEGER NOT NULL,
  mode                         TEXT,  -- pre-Stage-7 rows only; see MetricsTable.mode
  session_id                   TEXT NOT NULL,
  status                       TEXT NOT NULL,
  args_json                    TEXT,
  results_json                 TEXT,
  declex_json                  TEXT
);

CREATE INDEX IF NOT EXISTS idx_metrics_timestamp ON metrics(call_timestamp);
CREATE INDEX IF NOT EXISTS idx_metrics_tool      ON metrics(tool_name);
CREATE INDEX IF NOT EXISTS idx_metrics_session   ON metrics(session_id);

CREATE TABLE IF NOT EXISTS metrics_daily (
  day                        TEXT NOT NULL,
  tool_name                  TEXT NOT NULL,
  calls                      INTEGER NOT NULL,
  tokens_returned_total      INTEGER NOT NULL,
  tokens_full_file_total     INTEGER NOT NULL,
  avg_duration_ms            REAL NOT NULL,
  PRIMARY KEY (day, tool_name)
);

CREATE TABLE IF NOT EXISTS checker_verdicts (
  queried_symbol_id INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  call_site_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  call_site_line    INTEGER NOT NULL,
  verdict           TEXT NOT NULL,
  call_site_mtime   REAL NOT NULL,
  PRIMARY KEY (queried_symbol_id, call_site_file_id, call_site_line)
);

CREATE INDEX IF NOT EXISTS idx_checker_verdicts_file ON checker_verdicts(call_site_file_id);
`;

// ---------------------------------------------------------------------------
// Public factory
// ---------------------------------------------------------------------------

/**
 * Optional per-connection SQLite tuning for {@link openDatabase}.
 *
 * Exists for the E1-PHASE mechanism A/B: E1 measured a super-linear index cost
 * (`b = 1.75`) and E1-PHASE localised the exponent to the write phase
 * (`b_write = 1.97`, 94% of the clock at the top rung) without identifying the
 * mechanism. A page-cache cliff is one of several indistinguishable candidates,
 * and it cannot be probed at all while these pragmas are unreachable.
 *
 * **Both options are omitted by default and nothing in product code sets them.**
 * That is deliberate and load-bearing: the A/B's control arm is defined as the
 * un-pragma'd binary, so an absent option must leave SQLite's own defaults
 * standing (pinned by a test in `graph/__tests__/storage.test.ts`). No pragma
 * ships on the strength of the probe — a shipped default would have to be
 * justified by re-running E1's full 9-rung ladder.
 *
 * Injected as a parameter rather than read from the environment or from
 * `MastConfig`: an env read inside `openDatabase` would be a hidden global, and
 * a config field would collide with the eval harness's Gate 1
 * (`assertConfigPinned`, `eval/e1-common.mjs`), which fails any run whose
 * resolved config deviates from defaults precisely so config cannot act as a
 * free lever over a measurement.
 */
export interface OpenDatabaseOptions {
  /**
   * Page-cache budget in **KiB**, applied as `PRAGMA cache_size = -<kib>`.
   *
   * Denominated in KiB rather than raw pragma units because SQLite overloads
   * the value's sign — positive means pages (whose size varies with
   * `page_size`), negative means KiB. Callers should not have to carry that.
   */
  readonly cacheSizeKib?: number;
  /** Memory-map budget in **bytes**, applied as `PRAGMA mmap_size = <bytes>`. SQLite may clamp it to its compile-time maximum. */
  readonly mmapSizeBytes?: number;
}

/**
 * Open (or create) the MAST graph database.
 *
 * - WAL mode is set on the underlying better-sqlite3 connection before
 *   handing it to Kysely; WAL cannot be set via Kysely's query API.
 * - The schema is initialised synchronously on open (DDL is idempotent).
 * - Returns a typed `Kysely<MastDatabase>` instance. Callers must call
 *   `await db.destroy()` on shutdown.
 *
 * @param options optional per-connection tuning; see {@link OpenDatabaseOptions}.
 *   Omitting it leaves every tunable pragma at SQLite's own default.
 */
/**
 * Read one value out of a `PRAGMA` result set, refusing to invent one.
 *
 * The E1-AB registration's Gate A treats these values as evidence of which
 * experimental arm produced a timing — the lever-level analogue of Gate 0's
 * `dist` content hash. The first version coalesced a missing row to `0`, which
 * is the *expected* value of `mmap_size` on three of that experiment's four
 * arms: a failed evidence read would have been indistinguishable from a
 * passing one. A gate that cannot fail is not a gate.
 *
 * @param pragma the pragma name, which is also the result column's name
 * @param rows the `PRAGMA` result rows, as returned by the query layer
 * @throws Error naming the pragma, if there is no row or the value is not a
 *   number.
 */
export function readPragmaValue(
  pragma: string,
  rows: readonly Readonly<Record<string, unknown>>[],
): number {
  const value = rows[0]?.[pragma];
  if (typeof value !== 'number') {
    throw new Error(
      `PRAGMA ${pragma} read-back returned no usable value (got ${JSON.stringify(value)}). ` +
      `This value is measurement evidence identifying which configuration produced a run, ` +
      `and must never be defaulted.`,
    );
  }
  return value;
}

/**
 * Keeps `chunk_fts` in step with `chunks`, whose text it reads and does not
 * copy. Triggers, because every way of writing a chunk then does it, and
 * because FTS5 must be handed the old text of a row that goes: with any other
 * text it removes the wrong words and reports nothing.
 */
const CHUNK_SEARCH_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS chunks_after_insert AFTER INSERT ON chunks BEGIN
  INSERT INTO chunk_fts (rowid, content, symbol_name, chunk_id, file_path)
  VALUES (new.id, new.content, new.symbol_name, new.chunk_id, new.file_path);
END;
CREATE TRIGGER IF NOT EXISTS chunks_after_delete AFTER DELETE ON chunks BEGIN
  INSERT INTO chunk_fts (chunk_fts, rowid, content, symbol_name, chunk_id, file_path)
  VALUES ('delete', old.id, old.content, old.symbol_name, old.chunk_id, old.file_path);
END;
CREATE TRIGGER IF NOT EXISTS chunks_after_update AFTER UPDATE OF id, content ON chunks BEGIN
  INSERT INTO chunk_fts (chunk_fts, rowid, content, symbol_name, chunk_id, file_path)
  VALUES ('delete', old.id, old.content, old.symbol_name, old.chunk_id, old.file_path);
  INSERT INTO chunk_fts (rowid, content, symbol_name, chunk_id, file_path)
  VALUES (new.id, new.content, new.symbol_name, new.chunk_id, new.file_path);
END;
`;

/**
 * The same for an index older than schema 1.6.0, whose `chunk_fts` has its own
 * copy of the text and its own rowids. Such an index is rebuilt by the first
 * index run or server start, but a CLI read can refresh one file before that.
 * Temporary, so that an older mast using the same index, which writes both
 * tables itself, does not write every row twice.
 */
const OLD_CHUNK_SEARCH_TRIGGERS = `
CREATE TEMP TRIGGER old_chunks_after_insert AFTER INSERT ON main.chunks BEGIN
  INSERT INTO chunk_fts (content, symbol_name, chunk_id, file_path)
  VALUES (new.content, new.symbol_name, new.chunk_id, new.file_path);
END;
CREATE TEMP TRIGGER old_chunks_after_delete AFTER DELETE ON main.chunks BEGIN
  DELETE FROM chunk_fts WHERE chunk_id = old.chunk_id;
END;
`;

const WAL_SWITCH_LIMIT_MS = 5_000;

/**
 * Switches a new database to WAL, and does nothing to one that is in it already.
 *
 * Tried again while another process has the file locked: SQLite does not apply the busy
 * timeout to this switch, so of several servers that started at once on a new index, one
 * could end with `database is locked` (D357). Blocks the thread, as SQLite's own wait does.
 */
function switchToWal(sqlite: Sqlite.Database): void {
  const giveUpAt = Date.now() + WAL_SWITCH_LIMIT_MS;
  for (;;) {
    try {
      sqlite.pragma('journal_mode = WAL');
      return;
    } catch (err) {
      const isLocked = err instanceof Sqlite.SqliteError && err.code.startsWith('SQLITE_BUSY');
      if (!isLocked || Date.now() >= giveUpAt) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/**
 * Statements one connection keeps compiled. An index run on a large repository
 * uses about 150 shapes of query, and several hundred texts once each length of
 * an `IN (…)` list is counted.
 */
const STATEMENTS_KEPT = 256;

export function openDatabase(stateDir: string, options: OpenDatabaseOptions = {}): Db {
  const path = join(stateDir, 'graph.db');
  const sqlite = new Sqlite(path);
  try {
    return connect(sqlite, options);
  } catch (error) {
    sqlite.close();
    const isDamaged = error instanceof Sqlite.SqliteError && /^SQLITE_(NOTADB|CORRUPT)/.test(error.code);
    if (!isDamaged) throw error;
    // Not deleted here: another process may have it open, and this is a read for most callers.
    throw new UserError(`${path} is damaged (${error.message}). Delete it, then run \`mast index\`: it is built from your files`);
  }
}

function connect(sqlite: Sqlite.Database, options: OpenDatabaseOptions): Db {
  // WAL + FK must be set on the raw connection before Kysely wraps it.
  switchToWal(sqlite);
  sqlite.pragma('foreign_keys = ON');
  // busy_timeout was never set (found during E7, eval/GITNEXUS_COMPARISON.md
  // Stage 1 F11 notes): without it, a statement that hits SQLITE_BUSY (e.g. a
  // WAL-mode writer colliding with a checkpoint, or — now that chunks live
  // here too, §15.1 — a second process opening graph.db mid-write) fails
  // IMMEDIATELY instead of waiting, silently making `structure.lock`
  // responsible for contention SQLite itself is equipped to absorb. 5000ms
  // matches the total retry budget of `runIndex`'s own lock options
  // (maxRetries: 5 x retryIntervalMs: 1000 = 5000ms, index.ts's `lockOptions`)
  // and is the conventional WAL default for moderate-concurrency apps (e.g.
  // Prisma's and Rails' SQLite adapters both default busy_timeout to 5000ms).
  // This does not replace `structure.lock` (F11 is a separate, not-yet-done
  // redesign of that mechanism) — it only stops SQLite's own driver from
  // being more impatient than the advisory lock wrapped around it.
  sqlite.pragma('busy_timeout = 5000');

  // Set BEFORE the schema DDL below, so the cache/mmap configuration is already
  // in force for the DDL's own page reads — an arm that only took effect after
  // open would measure a mixture of both arms.
  if (options.cacheSizeKib !== undefined) {
    sqlite.pragma(`cache_size = -${options.cacheSizeKib}`);
  }
  if (options.mmapSizeBytes !== undefined) {
    sqlite.pragma(`mmap_size = ${options.mmapSizeBytes}`);
  }

  // Apply schema DDL synchronously — safe at startup, idempotent.
  sqlite.exec(SCHEMA_DDL);

  const chunksHaveKey = sqlite.prepare('PRAGMA table_info(chunks)').all().some((c) => (c as { name: string }).name === 'id');
  sqlite.exec(chunksHaveKey ? CHUNK_SEARCH_TRIGGERS : OLD_CHUNK_SEARCH_TRIGGERS);

  // Backward-compatible column additions for the edges table. `CREATE TABLE IF
  // NOT EXISTS` will not add columns to a pre-existing table, so migrate them
  // in explicitly. ADD COLUMN is cheap (no table rewrite) and idempotent here
  // because it is guarded by the current column set.
  const edgeColumns = new Set(
    sqlite.prepare('PRAGMA table_info(edges)').all().map((c) => (c as { name: string }).name),
  );
  for (const [name, ddl] of [
    ['resolution', 'ALTER TABLE edges ADD COLUMN resolution TEXT'],
    ['call_line', 'ALTER TABLE edges ADD COLUMN call_line INTEGER'],
    ['context', 'ALTER TABLE edges ADD COLUMN context TEXT'],
    ['one_of', 'ALTER TABLE edges ADD COLUMN one_of INTEGER'],
  ] as const) {
    if (!edgeColumns.has(name)) sqlite.exec(ddl);
  }
  // Every write of a file removes the checker pass's edges (`removeCheckerResults`).
  // Partial, so the delete costs nothing in an index the pass never ran on and
  // an ordinary edge insert never touches it. After the ALTERs above because
  // it names a column they may have just added.
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_edges_checker ON edges(resolution) WHERE resolution = 'checker'`);

  // `imports.aliases` (schema 1.4.0). An index of an older version is rebuilt by
  // the first index run or server start, but `mast search` and `mast status`
  // open it before either, and a query naming the column must not throw there.
  const importColumns = new Set(
    sqlite.prepare('PRAGMA table_info(imports)').all().map((c) => (c as { name: string }).name),
  );
  if (!importColumns.has('aliases')) sqlite.exec('ALTER TABLE imports ADD COLUMN aliases TEXT');
  // `imports.exported_as` (schema 1.4.0), for the same reason. An index that an
  // earlier build of 1.4.0 wrote (none was released) gets the column empty and
  // is not rebuilt: its files are filled in as they are next extracted.
  if (!importColumns.has('exported_as')) sqlite.exec('ALTER TABLE imports ADD COLUMN exported_as TEXT');

  // Each edit reads every exported namespace, a few rows of a large table that
  // takes long to read whole when it is not in memory. Partial, so that no other
  // query can be led to it and an ordinary insert does not pay.
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_imports_exported ON imports(file_id) WHERE exported_as IS NOT NULL');

  // `module_augmentations.module` (schema 1.7.0, D354), for the same reason: a
  // refresh of one file writes the column.
  const augmentationColumns = new Set(
    sqlite.prepare('PRAGMA table_info(module_augmentations)').all().map((c) => (c as { name: string }).name),
  );
  if (!augmentationColumns.has('module')) sqlite.exec("ALTER TABLE module_augmentations ADD COLUMN module TEXT NOT NULL DEFAULT ''");

  // `symbols.fields` (schema 1.4.0, D115), for the same reason.
  const symbolColumns = new Set(
    sqlite.prepare('PRAGMA table_info(symbols)').all().map((c) => (c as { name: string }).name),
  );
  if (!symbolColumns.has('fields')) sqlite.exec('ALTER TABLE symbols ADD COLUMN fields TEXT');
  // `symbols.is_static` (schema 1.4.0, D118).
  if (!symbolColumns.has('is_static')) sqlite.exec('ALTER TABLE symbols ADD COLUMN is_static INTEGER');
  // `symbols.is_default_export` (schema 1.4.0, D148).
  if (!symbolColumns.has('is_default_export')) sqlite.exec('ALTER TABLE symbols ADD COLUMN is_default_export INTEGER');

  // `edge_repair_pending.unannounced` (D327): a list written without it says
  // nothing about importers, which is what 0 means.
  const pendingColumns = new Set(
    sqlite.prepare('PRAGMA table_info(edge_repair_pending)').all().map((c) => (c as { name: string }).name),
  );
  if (!pendingColumns.has('unannounced')) sqlite.exec('ALTER TABLE edge_repair_pending ADD COLUMN unannounced INTEGER NOT NULL DEFAULT 0');

  // Same additive-migration precedent for the files table's FTS rowid blocks
  // (Stage 4.6). Databases indexed before these columns existed keep working:
  // the columns read back NULL, and `populate.ts` falls back to the old
  // file_path scan for exactly those rows until the file is next re-indexed.
  const fileColumns = new Set(
    sqlite.prepare('PRAGMA table_info(files)').all().map((c) => (c as { name: string }).name),
  );
  for (const [name, ddl] of [
    ['ident_fts_lo', 'ALTER TABLE files ADD COLUMN ident_fts_lo INTEGER'],
    ['ident_fts_hi', 'ALTER TABLE files ADD COLUMN ident_fts_hi INTEGER'],
    // The schema version that wrote the row (D142). No default: a row from
    // before the column, or from a mast that does not know it, stays NULL.
    ['written_by', 'ALTER TABLE files ADD COLUMN written_by TEXT'],
    // What the file was when it was read (schema 1.5.0, `store/file-stamp.ts`).
    ['ctime', 'ALTER TABLE files ADD COLUMN ctime REAL'],
    ['size', 'ALTER TABLE files ADD COLUMN size INTEGER'],
    ['content_hash', 'ALTER TABLE files ADD COLUMN content_hash TEXT'],
    ['partly_read', 'ALTER TABLE files ADD COLUMN partly_read INTEGER'],
  ] as const) {
    if (!fileColumns.has(name)) sqlite.exec(ddl);
  }

  // Same additive-migration precedent for the metrics table's argument/result
  // identity columns (§14.3) — added after some databases already had a
  // `metrics` table, so `CREATE TABLE IF NOT EXISTS` alone would not add them.
  const metricsColumns = new Set(
    sqlite.prepare('PRAGMA table_info(metrics)').all().map((c) => (c as { name: string }).name),
  );
  for (const [name, ddl] of [
    ['args_json', 'ALTER TABLE metrics ADD COLUMN args_json TEXT'],
    ['results_json', 'ALTER TABLE metrics ADD COLUMN results_json TEXT'],
    // Stage 6.3 — D-fire telemetry (§ MetricsTable.declex_json above).
    ['declex_json', 'ALTER TABLE metrics ADD COLUMN declex_json TEXT'],
  ] as const) {
    if (!metricsColumns.has(name)) sqlite.exec(ddl);
  }

  return new Kysely<MastDatabase>({
    dialect: new SqliteDialect({ database: withCachedStatements(sqlite, STATEMENTS_KEPT) }),
  });
}

/** The two tables an index run does not write and a rebuild must not lose (D126). */
const TABLES_KEPT_BY_A_REBUILD: ReadonlySet<string> = new Set(['metrics', 'metrics_daily']);

/**
 * Empty the index inside `graph.db`: drop every table an index run writes and
 * create it again from the current schema, in one transaction. The metrics
 * tables are left as they are.
 *
 * The file is not deleted, because a process that has it open goes on reading
 * the deleted file and never sees the rebuild (D125). A handle opened before
 * this call sees the empty tables after it, and a table an older version made
 * with other columns comes back in the current shape.
 *
 * The caller holds the structure lock. That lock is advisory and a read-time
 * refresh does not take it, so another connection may still be writing: this
 * waits `busyTimeoutMs` for it and then throws, having removed nothing.
 *
 * @throws SqliteError `SQLITE_BUSY` when another connection is still writing
 *   after `busyTimeoutMs`.
 */
export function clearDerivedTables(
  stateDir: string,
  options: { readonly busyTimeoutMs: number } = { busyTimeoutMs: 5000 },
): void {
  const sqlite = new Sqlite(join(stateDir, 'graph.db'));
  try {
    sqlite.pragma(`busy_timeout = ${options.busyTimeoutMs}`);
    // With foreign keys on, DROP TABLE deletes row by row and checks every
    // reference. Every referencing table is dropped here too, so there is
    // nothing to check. The pragma cannot change inside a transaction.
    sqlite.pragma('foreign_keys = OFF');
    const tables = sqlite
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => row as { name: string; sql: string | null });
    const virtualTables = tables.filter((t) => /^CREATE VIRTUAL TABLE/i.test(t.sql ?? '')).map((t) => t.name);
    // An FTS5 table keeps its data in tables named after it; dropping the
    // virtual table drops those.
    const isShadowTable = (name: string): boolean =>
      virtualTables.some((virtual) => name !== virtual && name.startsWith(`${virtual}_`));

    sqlite.exec('BEGIN IMMEDIATE');
    try {
      for (const { name } of tables) {
        if (TABLES_KEPT_BY_A_REBUILD.has(name) || isShadowTable(name)) continue;
        sqlite.exec(`DROP TABLE IF EXISTS "${name.replaceAll('"', '""')}"`);
      }
      sqlite.exec(SCHEMA_DDL);
      sqlite.exec(CHUNK_SEARCH_TRIGGERS);
      sqlite.exec('COMMIT');
    } catch (err) {
      if (sqlite.inTransaction) sqlite.exec('ROLLBACK');
      throw err;
    }
  } finally {
    sqlite.close();
  }
}

// ---------------------------------------------------------------------------
// Domain constants
// ---------------------------------------------------------------------------

export const EdgeType = {
  POTENTIAL_CALL: 'POTENTIAL_CALL',
  IMPLEMENTS:     'IMPLEMENTS',
  EXTENDS:        'EXTENDS',
  MADE_OF:        'MADE_OF',
  ONE_OF:         'ONE_OF',
  UNPLACED_PARENT: 'UNPLACED_PARENT',
  RE_EXPORTS:     'RE_EXPORTS',
  PARENT_OF:      'PARENT_OF',
} as const;

export type EdgeType = (typeof EdgeType)[keyof typeof EdgeType];

/**
 * The edges a member is looked for along when the receiver's own row does not
 * declare it: to the class or interface above, and to what a type alias names.
 */
/**
 * The `resolution` of an `EXTENDS` or `IMPLEMENTS` edge whose parent the file
 * writes through a namespace import (`extends ns.X`). No other structural edge
 * has a resolution.
 */
export const NAMESPACE_PARENT = 'namespace';

export const PARENT_EDGE_TYPES: readonly string[] = [EdgeType.EXTENDS, EdgeType.MADE_OF, EdgeType.ONE_OF];

export const SymbolKind = {
  FUNCTION:  'function',
  CLASS:     'class',
  INTERFACE: 'interface',
  TYPE:      'type',
  CONST:     'const',
  METHOD:    'method',
  /** A file's top-level code: the caller of what it calls, and never a name to look up (R-15). */
  MODULE:    'module',
} as const;

export type SymbolKind = (typeof SymbolKind)[keyof typeof SymbolKind];

// Re-export `sql` so callers (e.g. search/fts.ts) can import it from one place.
export { sql };
