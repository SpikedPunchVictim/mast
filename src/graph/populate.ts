import { EdgeType, NAMESPACE_PARENT, PARENT_EDGE_TYPES, sql, type Db } from './db.js';
import { once, onceParentsAreIn, remembering } from './pass-memory.js';
import type { ChainStep, Chunk, Language, StepArgument, SymbolRecord, ImportRecord, EdgeRecord, CallerResolution, EventSignature, ObjectProperty } from '../ast/types.js';
import { RETURNED, TYPED_AS, UNLISTED_MEMBERS, UNNAMED_MEMBERS, UNTYPED } from '../ast/types.js';
import type { IdentifierRow, StarReExportRecord } from '../ast/extractor.js';
import { chunkRowsForSqlite, chunkValuesForSqlite } from './sqliteBatch.js';
import { pathPrefixUpperBound } from './path-range.js';
import { markEdgeRepairsPending, markUnannounced } from './importer-repair.js';
import { readStoredTypePointers, restoreStoredTypePointers } from './stored-type-pointers.js';
import { namesExportedAs } from './exported-as.js';
import { CURRENT_SCHEMA_VERSION } from '../store/config.js';
import { fieldNamesOf } from './class-fields.js';
import type { StillRight } from './file-face.js';
import { eventsOf, paramsOf, propertiesOf } from './symbol-params.js';
import type { ParamSignature } from '../ast/types.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

// SymbolRecord, ImportRecord, and EdgeRecord are defined in ast/types.ts so that
// ast/extract.ts can return them without creating a circular import chain.
export type { SymbolRecord, ImportRecord, EdgeRecord };

export interface FileIndexData {
  readonly filePath: string;
  readonly language: Language;
  readonly mtime: number;
  /** Null when it was too recent to trust as a stamp (`ctimeToStore`). */
  readonly ctime?: number | null;
  readonly size?: number;
  /** Git blob id of the bytes the rest was read from. */
  readonly contentHash?: string;
  readonly partlyRead?: boolean;
  readonly chunks: readonly Chunk[];
  readonly imports: readonly ImportRecord[];
  readonly symbols: readonly SymbolRecord[];
  /**
   * Pre-extracted identifier tokens per chunk, produced by the language
   * extractor — what counts as an "identifier" is a language-level judgment
   * (markdown contributes none). This layer only persists them.
   */
  readonly identifierRows: readonly IdentifierRow[];
  /** Populated on the second pass after all symbols are inserted. */
  readonly edges: readonly EdgeRecord[];
}

/**
 * Result of {@link populateFile}: the new `files` row id, plus how many
 * previously-stored chunks were replaced (for `IndexResult.chunksRemoved`
 * accounting — mirrors the removed-count `SqliteChunkStore.replaceChunksForFile`
 * used to report directly before chunks moved into this transaction).
 */
export interface PopulateFileResult {
  readonly fileId: number;
  readonly chunksRemoved: number;
  /**
   * False when the monotonic write-guard (F12, see {@link populateFile}'s
   * doc) refused this write because the stored row's mtime already exceeds
   * `data.mtime` — this call lost a race against a fresher write. The row is
   * left completely unchanged: `fileId` is the EXISTING row's id and
   * `chunksRemoved` is 0. Callers must surface this (count it, log it) rather
   * than treat it as an ordinary successful write — a skipped write must
   * never be indistinguishable from a completed one (the `writeErrors`
   * precedent this mirrors).
   */
  readonly written: boolean;
  /** What `mast index --checker` had stored and this write removed; see {@link removeCheckerResults}. */
  readonly checkerResultsRemoved: CheckerResultCounts;
}

/** Rows of the two kinds `mast index --checker` writes. */
export interface CheckerResultCounts {
  readonly edges: number;
  readonly verdicts: number;
}

/**
 * Deletes every edge and verdict `mast index --checker` wrote, and returns how
 * many there were.
 *
 * Called by every write that changes a file's rows. The compiler resolved each
 * call against the whole program, so what a call resolves to can change when a
 * file that is neither end of the edge changes: a re-exporting index file, a
 * type a receiver is declared with. The cascade from an edge's two ends does
 * not see that, and an edge left behind is a verified caller of something the
 * code no longer calls (D150). The pass's results are therefore a snapshot of
 * one tree, removed whole at the first write after it and computed again by
 * the next `--checker` run.
 */
export async function removeCheckerResults(db: Db): Promise<CheckerResultCounts> {
  const edges = await db.deleteFrom('edges').where('resolution', '=', 'checker').executeTakeFirst();
  const verdicts = await db.deleteFrom('checker_verdicts').executeTakeFirst();
  return { edges: Number(edges.numDeletedRows), verdicts: Number(verdicts.numDeletedRows) };
}

/**
 * Test-only injection point (§4.4 DI): when provided, `populateFile` calls
 * this instead of writing the `chunks` table inline. Lets write-failure tests
 * (`indexer/__tests__/write-failures.test.ts`) inject a chunk-store failure
 * with an in-memory fake — since the call happens INSIDE this function's own
 * `BEGIN IMMEDIATE` transaction, a rejection here still rolls back everything
 * else the transaction already wrote (symbols/imports/chunks/identifier_fts),
 * proving the same atomicity the production (no-override) path gets from
 * writing straight to the shared `chunks` table. Structurally compatible with
 * `ChunkStore.replaceChunksForFile` (store/sqliteChunkStore.js) without this
 * module importing that type — graph/ stays independent of store/'s DI seam,
 * only its method shape.
 */
export type ChunkWriter = (filePath: string, chunks: readonly Chunk[]) => Promise<number>;

/**
 * Cumulative wall-clock, in ms, for the four regions that tile a file's write.
 *
 * Eval instrument (E1-FTS, IMPLEMENTATION_PLAN.md § E1-FTS PRE-REGISTRATION,
 * 2026-08-14). E1-PHASE localised the super-linear growth exponent to the
 * `write` phase (`b_write = 1.9685`, 94.01% of T9's run) but no further; these
 * four decompose that phase.
 *
 * Mutable by design — it is an accumulator summed across every `populateFile`
 * call in a run, in the same shape and for the same reason as `runIndex`'s own
 * `phase` record. Data, not behaviour (§4.2), so it is a record and not a class.
 *
 * **Every region is timed by its own start and end. None is computed by
 * subtraction.** A `rest` derived as `write − fts` would silently absorb any
 * cost the other timers missed, which is precisely how this experiment's first
 * draft would have produced a false null: FTS5 flushes its segments at COMMIT
 * (`fts5SyncMethod`, `sqlite3.c:262278`; `xCommit` is a no-op at `:262302`),
 * not inside the INSERT, so a naive `fts_ms` around the inserts misses them.
 * Because the regions are timed independently they need not tile exactly, and
 * the shortfall is the point: unattributed work shows up as a tiling gap the
 * harness's ≥ 0.95 gate can see, instead of being absorbed in silence.
 */
export interface WriteSpansMs {
  /** The two `DELETE FROM *_fts WHERE file_path = ?` statements. */
  fts_del: number;
  /** The two batched `INSERT INTO *_fts` loops. */
  fts_ins: number;
  /** The per-file `COMMIT`, where FTS5's segment flush actually happens. */
  commit: number;
  /** The monotonic guard, the `files` row, and the chunks/symbols/imports writes. */
  rest: number;
  /**
   * Per-file transaction machinery: connection checkout, the two `busy_timeout`
   * pragmas, and `BEGIN IMMEDIATE`.
   *
   * AMENDMENT 1 to the registration (2026-08-14, pre-run, no data collected).
   * The four registered spans left this unattributed, and it is a per-FILE
   * constant — measured at 0.72 ms/file, which is ~33% of T1's write phase and
   * ~2% of T9's. Two consequences, both bad, both caught by running the
   * instrument before the experiment: the registered tiling gate would have
   * voided the cheapest rung, the one that anchors the exponent, while passing
   * the rung where the answer is least in doubt; and folding it into `rest`
   * instead would have contaminated `b_rest` — the PARTIAL condition — with a
   * per-file constant that pulls any exponent toward 1.0, biasing PARTIAL
   * toward not firing.
   */
  txn: number;
  /**
   * `structure.lock` acquisition and release, once per 16-file write batch.
   *
   * The only span not accumulated by {@link populateFile} — the indexer owns it,
   * because the lock is per-BATCH and wraps the whole file loop (F1,
   * `indexer/index.ts`). Named separately rather than folded in because the
   * `phaseMs` docblock already warns that `write` includes lock wait and "must
   * not be read as pure I/O under concurrency"; with this span that caveat
   * becomes a number instead of a warning.
   *
   * AMENDMENT 1, same provenance as {@link WriteSpansMs.txn}.
   */
  lock: number;
}

/** A zeroed {@link WriteSpansMs} accumulator. */
export function newWriteSpans(): WriteSpansMs {
  return { fts_del: 0, fts_ins: 0, commit: 0, rest: 0, txn: 0, lock: 0 };
}

/**
 * Charge one region's elapsed wall-clock to `key`.
 *
 * `performance.now()` rather than `Date.now()`: the registration costed the
 * timers against `Date.now()`, but measured on this machine that clock yields
 * only 33 distinct values across a 200,000-call burst (~1 ms granularity) while
 * costing 65.3 ns/call, against 34.8 ns/call and full sub-microsecond
 * resolution for `performance.now()`. At T1 a per-file FTS delete runs well
 * under a millisecond, so `Date.now()` would round each one to 0 or 1 — turning
 * the cheapest rung, which anchors the growth exponent being measured, into a
 * coin flip. The higher-resolution clock is cheaper AND less biased, so the
 * deviation from the registered clock is in the direction of a harder test.
 *
 * Returns `fn()` untouched when no accumulator was supplied, so the production
 * path — which never passes one — pays nothing at all.
 */
async function timed<T>(
  spans: WriteSpansMs | undefined,
  key: keyof WriteSpansMs,
  fn: () => Promise<T>,
): Promise<T> {
  if (spans === undefined) return fn();
  const started = performance.now();
  try {
    return await fn();
  } finally {
    spans[key] += performance.now() - started;
  }
}

/**
 * Optional per-call knobs for {@link populateFile}.
 *
 * An options object rather than more positional parameters: `chunkWriter` was
 * the third argument, and the two additions here are both eval instruments that
 * would otherwise have to be threaded past it in a fixed order.
 */
export interface PopulateFileOptions {
  /**
   * What other files can see of this one (`faceOf`), and which of the links they
   * hold into it are still right and are to be put back (`filesKeepingLinks`).
   * Left out, no face is stored and the links go, for the caller to resolve again.
   */
  readonly face?: { readonly text: string; readonly keepsLinks: StillRight | undefined };
  /** See {@link ChunkWriter} — test-only chunk-write substitution. */
  readonly chunkWriter?: ChunkWriter;
  /** When supplied, this call's four write regions are accumulated into it. */
  readonly spans?: WriteSpansMs;
  /**
   * **Eval-only, and unsafe outside a cold build.** Skips the two
   * `DELETE FROM *_fts WHERE file_path = ?` statements.
   *
   * This is E1-FTS's arm G — the causal test for whether those deletes carry
   * the write phase's exponent, and a rehearsal of the fix (guarding them on
   * whether the file was previously indexed, which the monotonic-guard SELECT
   * below already knows).
   *
   * On a **cold** build the skipped deletes match zero rows, so the finished
   * database is byte-identical to the control's — that identity is what makes
   * arm G confound-free, and it is asserted both by
   * `__tests__/write-spans.test.ts` and by a per-rung gate in the harness. On
   * **any other** path it corrupts the index, leaving the previous version's
   * FTS rows behind alongside the new ones while the ordinary tables replace
   * correctly. The CLI therefore refuses to combine it with `--incremental`.
   */
  readonly skipFtsDeletes?: boolean;
  /**
   * Paths to record as waiting for their edges (`edge_repair_pending`) in the
   * same transaction as the write, when the write lands. The written file is
   * recorded with them, as one whose importers are still to be found (D327).
   *
   * The write deletes every edge other files hold into this file. A caller
   * that puts them back afterwards without the structure lock — the
   * query-time refresh — can lose the database to another writer in between,
   * and then this record is the only thing that says edges are missing. So it
   * must not be possible for the write to commit without it.
   */
  readonly pendingEdgeRepairs?: readonly string[];
  /**
   * The mtime this file's row carried when the caller decided to re-read it.
   *
   * A replacement can carry an OLDER mtime than the content it replaced
   * (`cp -p`, `mv`, `tar`), and the write guard, which refuses an older stamp,
   * cannot tell that from a slow writer losing a race. This can: a row still at
   * this mtime is the one the caller looked at, so nobody wrote in between and
   * the write is accepted whatever its stamp (D323). Omitted, an older stamp is
   * always refused.
   */
  readonly replacesMtime?: number | undefined;
}

/**
 * Dedicated `busy_timeout` (ms) for {@link populateFile}'s own transaction —
 * distinct from `graph.db`'s shared 5000ms connection default
 * (`openDatabase`, `graph/db.ts`).
 *
 * F11 (`IMPLEMENTATION_PLAN.md` "Replace fail-fast advisory locking") moves
 * this transaction from Kysely's deferred `BEGIN` to `BEGIN IMMEDIATE` (see
 * `populateFile`'s doc comment for why) so it takes the write reservation up
 * front instead of discovering contention via `SQLITE_BUSY_SNAPSHOT` on its
 * own commit (F13). That makes the busy_timeout wait live for the first time
 * on this path — under the inherited 5000ms default, ANY genuine contention
 * would block better-sqlite3's synchronous busy-wait for up to 5 seconds,
 * freezing the ENTIRE `mast serve` process (its native busy-wait blocks the
 * whole event loop, not just the calling promise chain — measured directly in
 * `eval/eventloop-probe.json`, see IMPLEMENTATION_PLAN.md's "HARD CONSTRAINT
 * ON F11"). 200ms keeps that freeze window in the same neighbourhood as the
 * 3x100ms `structure.lock` retry budget the JIT path used to pay instead of
 * ever reaching SQLite's own wait (`mcp/staleness.ts`, pre-F11), rather than
 * inheriting the 25x-longer 5000ms shared default. Set and restored only
 * around this transaction's own exclusive connection window (see
 * `populateFile`) so no unrelated statement on the shared connection ever
 * inherits the short value.
 */
export const IMMEDIATE_WRITE_BUSY_TIMEOUT_MS = 200;

/** `graph.db`'s shared connection-wide default (`openDatabase`, `graph/db.ts`) — restored after {@link populateFile}'s short window closes. */
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

/**
 * Runs `work` on this `Db`'s connection with writes waiting at most
 * {@link IMMEDIATE_WRITE_BUSY_TIMEOUT_MS} for another writer, where they would
 * otherwise wait the connection's 5000 ms. Pass `work`'s argument, not `db`,
 * to everything inside it.
 *
 * For writes made on a read tool's request path outside `populateFile`: the
 * wait is synchronous and stops the whole server process, so it has the same
 * bound there as `populateFile`'s own (F11). A statement that loses the wait
 * throws `SQLITE_BUSY`.
 */
export async function withBoundedWriteWait<T>(db: Db, work: (conn: Db) => Promise<T>): Promise<T> {
  return db.connection().execute(async (conn) => {
    await sql.raw(`pragma busy_timeout = ${IMMEDIATE_WRITE_BUSY_TIMEOUT_MS}`).execute(conn);
    try {
      return await work(conn);
    } finally {
      await sql.raw(`pragma busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`).execute(conn);
    }
  });
}

/**
 * Delete all rows for `filePath` from files, symbols, edges, imports,
 * re_export_files (cascaded via FK), chunks, and FTS5 tables, then re-insert
 * everything from `data` — all within a single SQLite transaction.
 *
 * M1 (`eval/GITNEXUS_COMPARISON.md` §15.1): chunk rows join this SAME
 * transaction instead of being written by a separate chunk-store call before
 * this function runs. That closes the consistency seam the spike deliberately
 * left open — a chunk-store write succeeding while the graph write then fails
 * (or vice versa) can no longer leave the two out of sync, because there is
 * only one commit/rollback boundary for both.
 *
 * The two-pass structure (insert all symbols first, then insert all edges
 * via `insertEdges`) is required for cross-file POTENTIAL_CALL resolution.
 *
 * **Monotonic write-guard (F12, `GITNEXUS_COMPARISON.md` Stage 1)**: refuses
 * to replace a row whose stored `mtime` already exceeds `data.mtime`. Two
 * writers can legitimately race to write the same file — a reindex batch and
 * a concurrent JIT refresh (`mcp/staleness.ts`) both call this function.
 * Without this guard, whichever writer commits LAST wins even if it parsed
 * OLDER content — silently regressing the row. With it, the write carrying
 * the NEWER stamp always wins, independent of arrival order, which is what
 * actually makes the ordering guarantee in `runIndex`'s WHY-comment
 * (`indexer/index.ts`) hold. This is strictly subject to mtime-granularity
 * blindness (see that WHY-comment) — two writes landing in the same tick
 * compare equal, not ordered, and whichever call happens second wins; that is
 * a known, documented limitation, not something this guard claims to solve.
 * The one older stamp it accepts is over the row the caller says it looked at
 * ({@link PopulateFileOptions.replacesMtime}, D323).
 *
 * **`BEGIN IMMEDIATE`, not a plain `db.transaction()` (F11)**: Kysely's
 * better-sqlite3 driver only ever issues a deferred `BEGIN`
 * (`sqlite-driver.js`'s `beginTransaction` — `CompiledQuery.raw('begin')`,
 * hardcoded), and there is no config knob to change that. A deferred-BEGIN
 * read-then-write (this function's own monotonic-guard SELECT, followed by
 * its writes) can fail `SQLITE_BUSY_SNAPSHOT` in 1-2ms against ANY competing
 * holder — even one that never commits — which `busy_timeout` cannot wait
 * out, because the snapshot is already stale, not merely locked (F13,
 * `eval/e7-round2.json`, 52 real occurrences). `BEGIN IMMEDIATE` takes the
 * write reservation up front instead, eliminating that failure class and
 * falling back to an honest bounded `busy_timeout` wait when genuinely
 * contended (`eval/eventloop-probe.json` Phase 2/3). Since Kysely cannot be
 * asked for `BEGIN IMMEDIATE` via `db.transaction()`, this function instead
 * checks out the underlying connection exclusively via `db.connection()` and
 * issues `begin immediate` / `commit` / `rollback` as raw statements around
 * the same statement sequence a `db.transaction()` callback would have run.
 * Kysely's SQLite adapter reports `supportsMultipleConnections: false`, so
 * `RuntimeDriver` (`runtime-driver.js`) guards every connection acquisition
 * on a given `Db` instance with one `ConnectionMutex` — verified by reading
 * that source AND empirically (20 independently-staggered concurrent
 * `db.connection().execute()` calls against one shared `Db`: zero
 * interleaving errors, all 20 rows landed, in submission order). That means
 * no OTHER statement issued through the SAME `Db` instance — chiefly a
 * same-process concurrent JIT refresh of a different file, now that F11
 * removes `structure.lock` from that path — can interleave into this
 * transaction's raw `begin immediate` / ... / `commit` window. A genuinely
 * different connection (reindex's own `openDatabase()` call in
 * `indexer/index.ts`, or another `mast serve` process) is real SQLite-level
 * concurrency, correctly governed by `BEGIN IMMEDIATE`'s write-reservation
 * semantics and this transaction's own short `busy_timeout`
 * ({@link IMMEDIATE_WRITE_BUSY_TIMEOUT_MS}), not by this in-process mutex.
 */
export async function populateFile(
  db: Db,
  data: Omit<FileIndexData, 'edges'>,
  options: PopulateFileOptions = {},
): Promise<PopulateFileResult> {
  return inImmediateTransaction(db, options.spans, (conn) => populateFileInTransaction(conn, data, options));
}

/** One file for {@link populateFile}. */
export interface FileToPopulate {
  readonly data: Omit<FileIndexData, 'edges'>;
  readonly options: PopulateFileOptions;
}

/**
 * {@link populateFile} as part of a transaction that the caller opened on `conn`
 * and will commit, and in which it undoes what a failed file left.
 */
export async function populateFileInTransaction(
  conn: Db,
  data: Omit<FileIndexData, 'edges'>,
  options: PopulateFileOptions,
): Promise<PopulateFileResult> {
  const result = await writePopulatedFileRows(conn, data, options);
  if (result.written && options.pendingEdgeRepairs !== undefined) {
    await markEdgeRepairsPending(conn, options.pendingEdgeRepairs);
    await markUnannounced(conn, data.filePath);
  }
  return result;
}

/** Runs `work` as {@link populateFile} describes: `BEGIN IMMEDIATE`, on the connection alone. */
async function inImmediateTransaction<T>(db: Db, spans: WriteSpansMs | undefined, work: (conn: Db) => Promise<T>): Promise<T> {
  // Stamped before `db.connection()` so the `txn` span includes the connection
  // checkout itself — Kysely serialises every acquisition on one
  // `ConnectionMutex` (see the doc comment above), so that wait is real.
  const enteredAt = spans === undefined ? 0 : performance.now();

  return db.connection().execute(async (conn) => {
    if (spans !== undefined) spans.txn += performance.now() - enteredAt;

    // The busy_timeout toggle must happen INSIDE this exclusive connection
    // window (see the doc comment above) so no unrelated statement on the
    // shared connection ever runs with the short value — pragmas are cheap
    // and synchronous, so bracketing the transaction with them costs nothing
    // measurable.
    await timed(spans, 'txn', () =>
      sql.raw(`pragma busy_timeout = ${IMMEDIATE_WRITE_BUSY_TIMEOUT_MS}`).execute(conn));

    try {
      await timed(spans, 'txn', () => sql`begin immediate`.execute(conn));
    } catch (err) {
      // BEGIN IMMEDIATE itself lost the busy_timeout wait — no transaction
      // was ever opened, so there is nothing to roll back. Restore the
      // shared default before propagating.
      await sql.raw(`pragma busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`).execute(conn);
      throw err;
    }

    try {
      const result = await work(conn);
      // Timed as its own region because this is where FTS5 actually writes its
      // segments — `fts5SyncMethod` runs at COMMIT (sqlite3.c:262278), not
      // inside the INSERT statements above.
      await timed(spans, 'commit', () => sql`commit`.execute(conn));
      return result;
    } catch (err) {
      await sql`rollback`.execute(conn);
      throw err;
    } finally {
      // Runs after both the commit and the rollback branches above — see the
      // doc comment's "checks out the underlying connection exclusively"
      // paragraph for why this must land before the connection is released.
      await timed(spans, 'txn', () =>
        sql.raw(`pragma busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`).execute(conn));
    }
  });
}

/**
 * Inclusive bounds of the contiguous rowid block a file owns in one FTS5
 * virtual table. `null` bounds mean no block was ever recorded: the `files`
 * row predates the columns, or there is no row.
 */
interface FtsBlock {
  readonly lo: number | null;
  readonly hi: number | null;
}

/**
 * The block of a file that owns no rows in a table: a range with nothing in
 * it, since rowids start at 1. Recorded instead of NULL because NULL already
 * means "not recorded", and a delete that finds NULL has to scan the whole
 * table by path. Markdown never has identifier rows, so with NULL every
 * re-write of a markdown file ran that scan (D082).
 */
const EMPTY_FTS_BLOCK: FtsBlock = { lo: 0, hi: -1 };

/**
 * Reserves the next `rowCount` rowids in `identifier_fts`.
 *
 * SQLite assigns an unspecified rowid as `max(rowid) + 1`, so reserving is just
 * reading that maximum — `SEARCH ... INDEX 192:`, measured at 0.0008 ms on a
 * 73,359-row `chunk_fts`. Callers must reserve BEFORE deleting the file's old
 * block, so that the reserved range cannot collide with rows still present.
 * (Deleting first would lower the maximum and hand back rowids the old block
 * still occupies.) Reserving early only ever leaves gaps, which cost nothing.
 */
async function reserveIdentifierBlock(trx: Db, rowCount: number): Promise<FtsBlock> {
  if (rowCount === 0) return EMPTY_FTS_BLOCK;
  const result = await sql<{ m: number | null }>`
    SELECT max(rowid) AS m FROM identifier_fts
  `.execute(trx);
  const lo = (result.rows[0]?.m ?? 0) + 1;
  return { lo, hi: lo + rowCount - 1 };
}

/**
 * Removes one file's rows from `identifier_fts`, using its recorded rowid block.
 * (`chunk_fts` needs none of this: triggers on `chunks` remove its rows.)
 *
 * Issued as one `WHERE rowid = ?` per row rather than a single
 * `WHERE rowid BETWEEN ? AND ?`, which looks equivalent and is not: FTS5
 * reports a rowid RANGE as `SCAN ... INDEX 0:=`, and the `SCAN` is literal —
 * measured at 75.96 ms against 75.01 ms for an unconstrained scan on T9, i.e.
 * no saving at all. Only exact equality is a seek. Same corpus, same file:
 * 1.125 ms by per-rowid equality against 129.8 ms by `file_path`.
 *
 * That makes the cost O(rows in this file) where it was O(rows in the corpus),
 * so it wins by more the larger the repository gets. The two curves do cross
 * for a file holding a large fraction of the corpus — at T9 scale, measured on
 * a synthetic corpus, a 3,000-chunk file (4% of all chunks) is still 1.3x
 * faster this way, and a 5-chunk file 27x. No real file approaches the
 * crossover, so there is deliberately no size heuristic here: an untested
 * branch that fires on no real input is worse than the branch it replaces.
 *
 * Raw SQL because `rowid` is a column Kysely's schema models only as an
 * insert-time hint.
 */
async function deleteIdentifierBlock(
  trx: Db,
  block: FtsBlock,
  filePath: string,
): Promise<void> {
  if (block.lo === null || block.hi === null) {
    // No block recorded — a `files` row written before Stage 4.6 added the
    // columns, or before a file with no rows got `EMPTY_FTS_BLOCK` (D082).
    // Fall back to the scan this change exists to remove: slow, but correct,
    // and self-healing because the row is about to be rewritten with a block.
    // Never skipped — skipping would leave stale rows findable.
    await sql`DELETE FROM identifier_fts WHERE file_path = ${filePath}`.execute(trx);
    return;
  }
  for (let rowid = block.lo; rowid <= block.hi; rowid++) {
    await sql`DELETE FROM identifier_fts WHERE rowid = ${rowid}`.execute(trx);
  }
}

/**
 * The actual delete-and-replace statement sequence, run against `trx` — a
 * `db.connection()`-bound `Db` sitting inside {@link populateFile}'s
 * already-open `BEGIN IMMEDIATE`. Split out of `populateFile` so that
 * function's `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` bracketing has a
 * single call to wrap, including the monotonic write-guard's early "nothing
 * to write" return — that path still needs the transaction committed
 * (nothing was mutated, but the write reservation `BEGIN IMMEDIATE` took
 * must still be released), not treated as an error.
 */
async function writePopulatedFileRows(
  trx: Db,
  data: Omit<FileIndexData, 'edges'>,
  options: PopulateFileOptions,
): Promise<PopulateFileResult> {
  const { chunkWriter, spans } = options;
  // Monotonic write-guard — see the F12 paragraph in populateFile's doc
  // comment above. Reading the existing row's mtime and deciding whether to
  // proceed inside the SAME transaction that performs the delete-and-replace
  // keeps the check-then-act pair atomic relative to any other populateFile
  // call, exactly as invariant 1's read-then-write pair is kept atomic
  // relative to other `structure.lock` holders (indexer/index.ts).
  // Selecting the FTS blocks here — rather than at the delete below — is what
  // makes the whole scheme work: this SELECT runs BEFORE the `files` row is
  // deleted and reinserted a few lines down, so it is the last point at which
  // the OLD block is still readable.
  const existing = await timed(spans, 'rest', () => trx
    .selectFrom('files')
    .select(['id', 'mtime', 'ident_fts_lo', 'ident_fts_hi'])
    .where('path', '=', data.filePath)
    .executeTakeFirst());

  // Whether this file has rows in the index already, which a missing `files` row does not
  // settle. `identifier_fts` is an FTS5 virtual table: the cascade that
  // removes `symbols`/`edges`/`imports` with the `files` row does not touch it, so an
  // index written before D034 could hold a file's FTS rows with no `files` row at all —
  // the hole `failed-file-retry.test.ts` heals. Their block lives on the `files` row, so
  // with no row the only way to find them is `deleteIdentifierBlock`'s scan of the whole
  // table. `chunks` carries `file_path` on an index and survives the same cascade, so it
  // answers for the price of one lookup — but only while it still holds the file's OLD
  // rows, which is why this is read here and not at the delete below: the chunk write
  // between them replaces those rows, and after it every new file of a cold index would
  // answer yes and scan `identifier_fts`.
  const hasStoredRows = existing !== undefined || (await timed(spans, 'rest', () => trx
    .selectFrom('chunks')
    .select('chunk_id')
    .where('file_path', '=', data.filePath)
    .limit(1)
    .executeTakeFirst())) !== undefined;

  if (existing !== undefined && existing.mtime > data.mtime && existing.mtime !== options.replacesMtime) {
    // Logged at WARN, not ERROR — this is a correctly-refused stale write,
    // not a failure (contrast the write-failure ERROR log below). Still
    // never silent: a caller that ignored this row's `written: false`
    // would see a normal-looking `PopulateFileResult` and never learn its
    // parse was discarded.
    process.stderr.write(
      `[mast] WARN: monotonic write-guard rejected a stale write for ${data.filePath} ` +
      `(stored mtime ${existing.mtime} > incoming ${data.mtime}) — existing row left unchanged\n`,
    );
    return { fileId: existing.id, chunksRemoved: 0, written: false, checkerResultsRemoved: { edges: 0, verdicts: 0 } };
  }

  // Reserved before the old rows are deleted, so the new block cannot overlap
  // rows that are still present — see `reserveIdentifierBlock`.
  const identBlock = await timed(spans, 'rest', () => reserveIdentifierBlock(trx, data.identifierRows.length));

  // Before the delete below, whose cascade would take some of them uncounted.
  const checkerResultsRemoved = await timed(spans, 'rest', () => removeCheckerResults(trx));

  const storedTypes = existing === undefined ? undefined : await timed(spans, 'rest', () => readStoredTypePointers(trx, existing.id, { keepsLinks: options.face?.keepsLinks }));

  // Delete-and-replace: FK cascades remove symbols, edges, imports.
  const file = await timed(spans, 'rest', async () => {
    await trx.deleteFrom('files').where('path', '=', data.filePath).execute();

    const [row] = await trx
      .insertInto('files')
      .values({
        path: data.filePath,
        language: data.language,
        mtime: data.mtime,
        ctime: data.ctime ?? null,
        size: data.size ?? null,
        content_hash: data.contentHash ?? null,
        partly_read: data.partlyRead === true ? 1 : 0,
        ident_fts_lo: identBlock.lo,
        ident_fts_hi: identBlock.hi,
        written_by: CURRENT_SCHEMA_VERSION,
      })
      .returning('id')
      .execute();
    return row;
  });

  if (file === undefined) throw new Error(`Insert into files returned no id for ${data.filePath}`);

  const fileId = file.id;

  // Chunks — same transaction as the rest of this file's derived state
  // (§15.1). Default path writes the shared `chunks` table directly;
  // `chunkWriter` (test-only) substitutes an injected implementation, see
  // its docstring above for why that stays atomic too.
  const chunksRemoved = await timed(spans, 'rest', () => chunkWriter !== undefined
    ? chunkWriter(data.filePath, data.chunks)
    : replaceChunksInline(trx, data.filePath, data.chunks));

  // Insert symbols. Batched under SQLite's 32,766 bound-parameter ceiling
  // (Stage 4.5 S1, IMPLEMENTATION_PLAN.md — see `replaceChunksInline`'s
  // WHY-comment below for the full defect and why batching the statement
  // rather than the transaction preserves atomicity).
  if (data.symbols.length > 0) {
    // Explicit row-type annotation (`is_exported: 0 | 1`, not `number`) —
    // extracting this `.map()` into its own `const` (needed so the same
    // array can be both batched and, in principle, inspected) loses the
    // contextual typing `.values(data.symbols.map(...))` got for free when
    // the ternary's result fed straight into Kysely's `InsertObject`;
    // without this annotation, `s.isExported ? 1 : 0` widens to `number`
    // and fails `symbols`'s `BoolCol` (`0 | 1`) column type.
    const symbolRows: {
      name: string;
      kind: string;
      file_id: number;
      line: number;
      is_exported: 0 | 1;
      declaration_hash: string | null;
      body_hash: string | null;
      fields: string | null;
      is_static: 0 | 1;
      is_default_export: 0 | 1;
    }[] = data.symbols.map((s) => ({
      name: s.name,
      kind: s.kind,
      file_id: fileId,
      line: s.line,
      is_exported: s.isExported ? 1 : 0,
      declaration_hash: s.declarationHash,
      body_hash: s.bodyHash,
      fields: s.fields === undefined ? null : JSON.stringify(s.fields),
      is_static: s.isStatic === true ? 1 : 0,
      is_default_export: s.isDefaultExport === true ? 1 : 0,
    }));
    await timed(spans, 'rest', async () => {
      for (const batch of chunkRowsForSqlite(symbolRows)) {
        await trx.insertInto('symbols').values(batch).execute();
      }
    });
  }

  const { face } = options;
  if (face !== undefined) {
    await timed(spans, 'rest', () => trx.insertInto('file_faces').values({ file_id: fileId, face: face.text }).execute());
  }
  if (storedTypes !== undefined) await timed(spans, 'rest', () => restoreStoredTypePointers(trx, storedTypes, fileId));

  // Insert imports. Same batching as symbols above.
  if (data.imports.length > 0) {
    // Same widening issue and fix as `symbolRows` above (`is_external` is
    // also a `BoolCol`).
    const importRows: {
      file_id: number;
      module: string;
      symbols: string;
      aliases: string | null;
      exported_as: string | null;
      is_external: 0 | 1;
      resolved_path: string | null;
    }[] = data.imports.map((imp) => ({
      file_id: fileId,
      module: imp.module,
      symbols: JSON.stringify(imp.symbols),
      aliases: imp.aliases === undefined ? null : JSON.stringify(imp.aliases),
      exported_as: imp.exportedAs === undefined ? null : JSON.stringify(imp.exportedAs),
      is_external: imp.isExternal ? 1 : 0,
      resolved_path: imp.resolvedPath,
    }));
    await timed(spans, 'rest', async () => {
      for (const batch of chunkRowsForSqlite(importRows)) {
        await trx.insertInto('imports').values(batch).execute();
      }
    });
  }

  // FTS5 updates — same transaction as graph writes (§7.1 step 5).
  //
  // Delete existing rows by file_path, but ONLY when this file had a previous
  // version. FTS5 supports the predicate on an UNINDEXED column and cannot use
  // it: `xBestIndex` (sqlite3.c:260775-260860) will not consume an equality
  // constraint on an ordinary column, so each statement is
  // `SCAN <table> VIRTUAL TABLE INDEX 0:` — a full table scan of an index that
  // grows with the whole corpus, giving the write phase a quadratic term.
  //
  // E1-FTS measured it (IMPLEMENTATION_PLAN.md § E1-FTS RESULT): at T9 the two
  // deletes were **91.7% of the write phase**, growing with exponent 2.35, and
  // on a cold build every one of them matched ZERO rows. Skipping them took the
  // write phase's exponent from 1.94 to 1.10 and T9's cold build from 499 s to
  // 59 s.
  //
  // `existing` is the monotonic write-guard's own SELECT, a few lines above —
  // this reuses a read that already happened rather than adding one. The block
  // bounds it carries are what locate a file's FTS rows without a scan, and they
  // are reliable wherever a `files` row exists: this function records them on that
  // row inside the same `BEGIN IMMEDIATE` that inserts the FTS rows.
  //
  // A file with no `files` row is the hole D269 measured. `chunk_fts` /
  // `identifier_fts` are FTS5 VIRTUAL tables, so they do NOT participate in the
  // foreign-key cascade that removes `symbols` / `edges` / `imports` when a
  // `files` row goes — the deletes in `removeDeletedFiles` are explicit and must
  // stay — and an index written before that was handled can hold a file's FTS
  // rows with no row to find them by. `hasStoredRows` is what notices;
  // `__tests__/fts-delete-guard.test.ts` pins it.
  //
  // The SELECT and these DELETEs share one transaction, so no concurrent writer
  // can insert FTS rows between them — the same atomicity argument F12 already
  // relies on for the monotonic guard.
  //
  // `hasStoredRows` rather than `existing !== undefined`: a file with no `files` row but
  // FTS rows of its own is exactly the hole above, and skipping the delete there left the
  // old rows to be found beside the new ones — one chunk with two rows, which
  // is the duplication D228 is about and which the dump could not see until D229 (D269).
  // With no row the block is unknown, and `deleteIdentifierBlock` falls back to the scan it
  // was written for.
  //
  // `skipFtsDeletes` is E1-FTS's arm G, retained because it is the instrument of
  // a completed experiment. It is unconditional and unsafe outside a cold build.
  if (options.skipFtsDeletes !== true && hasStoredRows) {
    await timed(spans, 'fts_del', async () => {
      await deleteIdentifierBlock(
        trx,
        { lo: existing?.ident_fts_lo ?? null, hi: existing?.ident_fts_hi ?? null },
        data.filePath,
      );
    });
  }

  // Batch-insert all chunks in one statement instead of one INSERT per chunk
  // — further batched under the parameter ceiling, same as above.
  await timed(spans, 'fts_ins', async () => {
    if (data.identifierRows.length > 0) {
      const identifierFtsRows = data.identifierRows.map((row, i) => ({
        rowid: (identBlock.lo ?? 0) + i,
        identifiers: row.identifiers,
        chunk_id: row.chunk_id,
        file_path: data.filePath,
      }));
      for (const batch of chunkRowsForSqlite(identifierFtsRows)) {
        await trx.insertInto('identifier_fts').values(batch).execute();
      }
    }
  });

  return { fileId, chunksRemoved, written: true, checkerResultsRemoved };
}

/**
 * Default (production) chunk write, inline in `trx` — delete-then-insert by
 * `file_path`, which the triggers on `chunks` follow in `chunk_fts`. Returns the count
 * of rows removed (§ `IndexResult.chunksRemoved`).
 */
async function replaceChunksInline(
  trx: Db,
  filePath: string,
  chunks: readonly Chunk[],
): Promise<number> {
  const row = await trx
    .selectFrom('chunks')
    .select((eb) => eb.fn.count<number>('chunk_id').as('count'))
    .where('file_path', '=', filePath)
    .executeTakeFirst();
  const removed = row?.count ?? 0;

  await trx.deleteFrom('chunks').where('file_path', '=', filePath).execute();
  if (chunks.length > 0) {
    // Batched under SQLite's 32,766 bound-parameter ceiling (Stage 4.5 S1,
    // IMPLEMENTATION_PLAN.md "batch `replaceChunksForFile`'s insert", added
    // 2026-08-07). This is the PRODUCTION per-file chunk write (`populateFile`'s
    // default path, no `chunkWriter` override) — an 11-column row shape caps a
    // single unbatched INSERT at ~2,978 rows; a whale file's chunks (e.g.
    // vscode's 146,620-line fixtures) otherwise throw `SqliteError: too many
    // SQL variables`, rolling back this WHOLE transaction (symbols/edges/
    // imports/FTS along with it) and silently dropping the file from the
    // index for orchestration that gates only on exit code. `chunkRowsForSqlite`
    // (graph/sqliteBatch.ts) computes a batch size that stays under the
    // ceiling for any row shape. Every batch below runs INSIDE the SAME `trx`
    // this function was handed — batching the STATEMENT, not the transaction,
    // so a whale file's chunks still land atomically (all rows or none) with
    // its symbols/edges/imports/FTS rows, exactly as before. This same pattern
    // (batch inside the existing transaction) is applied at every other
    // multi-row insert in this file and in `store/sqliteChunkStore.ts`'s
    // `replaceChunksForFile` — see IMPLEMENTATION_PLAN.md's Stage 4.5 S1
    // result block for the full class survey.
    // Same widening issue and fix as `populateFile`'s `symbolRows` — an
    // explicit row type keeps `is_exported` narrowed to `0 | 1`.
    const chunkRows: {
      chunk_id: string;
      file_path: string;
      start_line: number;
      end_line: number;
      content: string;
      chunk_type: Chunk['chunk_type'];
      symbol_name: string | null;
      parent_symbol: string | null;
      is_exported: 0 | 1;
      language: Language;
      file_mtime: number;
    }[] = chunks.map((c) => ({
      chunk_id:      c.chunk_id,
      file_path:     c.file_path,
      start_line:    c.start_line,
      end_line:      c.end_line,
      content:       c.content,
      chunk_type:    c.chunk_type,
      symbol_name:   c.symbol_name,
      parent_symbol: c.parent_symbol,
      is_exported:   c.is_exported ? 1 : 0,
      language:      c.language,
      file_mtime:    c.file_mtime,
    }));
    for (const batch of chunkRowsForSqlite(chunkRows)) {
      await trx.insertInto('chunks').values(batch).execute();
    }
  }
  return removed;
}

/**
 * Second-pass edge insertion. Run after ALL files' symbols have been inserted
 * so cross-file references resolve correctly.
 *
 * Each `EdgeRecord` uses symbol names, which are resolved to IDs here.
 * Unresolved names are silently skipped (external or not-yet-indexed).
 */
export async function insertEdges(db: Db, filePath: string, edges: readonly EdgeRecord[]): Promise<void> {
  await insertMemberTypes(db, filePath, edges.filter((e) => e.edgeType === TYPED_AS));
  await insertEdgesReportingUnresolved(db, filePath, edges.filter((e) => e.edgeType !== TYPED_AS));
}

/** The kinds of row a member's type can be: one with members of its own. */
const TYPE_KINDS_WITH_MEMBERS: readonly string[] = ['class', 'interface', 'type'];
const CONSTRUCTED_KINDS: readonly string[] = ['class'];

/**
 * The names every class has on its static side, as a function has them. A
 * type that needs only these is given a class as readily as anything.
 */
const NAMES_EVERY_CLASS_HAS: ReadonlySet<string> = new Set(['name', 'length', 'prototype', 'arguments', 'caller', 'apply', 'call', 'bind', 'toString', 'constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'valueOf']);

/**
 * Whether no class is a value of the type in row `typeId` by what the row
 * says: a class or an interface that declares a field it needs and a class
 * does not have of itself. An alias, and a type whose fields are all
 * optional or all a function's own, may be given a class, and so may a type
 * with no row. A class that happens to declare a static of the field's name
 * is not told apart (s44, k1: 0 of 2,987 calls in vscode).
 */
async function refusesAClass(db: Db, typeId: number | null): Promise<boolean> {
  if (typeId === null) return false;
  const row = await symbolOf(db, typeId);
  if (row === undefined) return false;
  // An interface declared twice needs what either declaration does, whichever
  // comes first. An alias is not asked: one of its parts may be any function.
  const declarations = await db.selectFrom('symbols').select('fields').where('file_id', '=', row.file_id).where('name', '=', row.name).where('kind', 'in', ['class', 'interface']).execute();
  return declarations.some((declaration) => {
    const fields = fieldNamesOf(declaration.fields);
    const optional = new Set(fields.optional ?? []);
    return fields.instance.some((name) => !optional.has(name) && !NAMES_EVERY_CLASS_HAS.has(name) && name !== UNNAMED_MEMBERS);
  });
}

/**
 * Stores what each `TYPED_AS` record says a member is: the row of the type it
 * names, placed by the file's own evidence as the target of an `extends` is
 * (D085). A record whose type has no row, or a row that is not a class, an
 * interface or a type alias, stores nothing, and a walk that reaches the
 * member stops there. Two records for one member (a field declared twice,
 * which does not compile) keep the first. A record about a name the file
 * exports that has no row goes to `constant_types`, under the file and the
 * name, with no type when it says none or its type has no row. A name the
 * file also exports a row under gets none: the row is what an importer finds.
 */
async function insertMemberTypes(db: Db, filePath: string, records: readonly EdgeRecord[]): Promise<void> {
  if (records.length === 0) return;
  const file = await db.selectFrom('files').select('id').where('path', '=', filePath).executeTakeFirst();
  if (file === undefined) return;
  const imports = fileImportIndexLoader(db, file.id);
  const typeRows = new Map<string, number | null>();
  const values: { owner_id: number; member: string; is_static: number; is_call: number; awaited: number; is_self: number; type_id: number; argument: number | null; type_argument: number | null; part: number }[] = [];
  const constants: { file_id: number; name: string; type_id: number | null }[] = [];
  const made: { file_id: number; name: string; is_exported: number; maker_id: number; type_id: number }[] = [];
  const bound: { file_id: number; name: string; is_exported: number; type_id: number; member: string }[] = [];
  /** The part each member is to be given next, or `CLOSED`. */
  const partsOf = new Map<string, number>();
  const CLOSED = -1;
  for (const record of records) {
    const { member } = record;
    if (member === undefined || member.augments === true) continue;
    if (member.madeBy !== undefined) {
      // Both by the file's own evidence: the function as the value its name
      // is, and the type argument as a type. Whether the row is a function
      // that returns a type carrying it is asked when a call is given the
      // constant: the function's file may not have said yet.
      const maker_id = await resolveQualifiedNameScoped(db, file.id, importPlacerFor(imports, member.madeBy.importModule), member.madeBy.name, null, 'value');
      const type_id = await resolveQualifiedNameScoped(db, file.id, importPlacerFor(imports, record.importModule), record.toName, null, 'type');
      const type = type_id === null ? undefined : await symbolOf(db, type_id);
      if (maker_id !== null && type_id !== null && type !== undefined && TYPE_KINDS_WITH_MEMBERS.includes(type.kind)) {
        made.push({ file_id: file.id, name: member.name, is_exported: member.madeBy.isExported ? 1 : 0, maker_id, type_id });
      }
      continue;
    }
    if (member.boundTo !== undefined) {
      // The type of the value the method was read from, by the file's own
      // evidence. Whether the type has the method is asked when the constant
      // is called: a type above it may declare it, in another file.
      const type_id = await resolveQualifiedNameScoped(db, file.id, importPlacerFor(imports, record.importModule), record.toName, null, member.constructed === true ? 'value' : 'type');
      const type = type_id === null ? undefined : await symbolOf(db, type_id);
      // `new X()` makes what the value `X` constructs. A class row is that
      // value; an interface row of the name says nothing of it, since the
      // value may be a constant set to another class, which has no row (D206).
      const kinds = member.constructed === true ? CONSTRUCTED_KINDS : TYPE_KINDS_WITH_MEMBERS;
      if (type_id !== null && type !== undefined && kinds.includes(type.kind)) {
        bound.push({ file_id: file.id, name: member.name, is_exported: member.boundTo.isExported ? 1 : 0, type_id, member: member.boundTo.member });
      }
      continue;
    }
    const owner_id = member.constant === true ? null : await resolveMemberRow(db, file.id, record.fromName, record.fromLine);
    if (owner_id === null && member.constant !== true) continue;
    const part = member.part ?? 0;
    if (owner_id !== null) {
      // The parts of one annotation come one after another. A member declared
      // a second time keeps the parts of the first, and a part that was not
      // placed ends them: a method may be its own.
      const said = `${String(owner_id)} ${String(member.isStatic)} ${String(member.isCall)} ${member.name}`;
      if (part === 0 ? partsOf.has(said) : partsOf.get(said) !== part) {
        partsOf.set(said, CLOSED);
        continue;
      }
      partsOf.set(said, CLOSED);
    }
    if (owner_id !== null && member.self === true && member.argument === undefined) {
      values.push({ owner_id, member: member.name, is_static: member.isStatic ? 1 : 0, is_call: member.isCall ? 1 : 0, awaited: member.awaited ? 1 : 0, is_self: 1, type_id: owner_id, argument: null, type_argument: null, part: 0 });
      continue;
    }
    if (owner_id !== null && member.argument !== undefined && member.typeArgument === undefined) {
      // Another signature takes a named type at the position. The position
      // holds only if no class can be given as that type.
      if (member.unlessGiven === true && !(await refusesAClass(db, await resolveQualifiedNameScoped(db, file.id, importPlacerFor(imports, record.importModule), record.toName, null, 'type')))) continue;
      values.push({ owner_id, member: member.name, is_static: member.isStatic ? 1 : 0, is_call: 1, awaited: 0, is_self: member.self === true ? 1 : 0, type_id: owner_id, argument: member.argument, type_argument: null, part: 0 });
      continue;
    }
    if (member.constant === true) {
      if (await exportsARowNamed(db, file.id, member.name)) continue;
      if (record.toName === UNTYPED) {
        constants.push({ file_id: file.id, name: member.name, type_id: null });
        continue;
      }
    }
    const meaning: Meaning = member.constructed === true ? 'value' : 'type';
    const key = `${meaning}::${record.toName}::${String(record.importModule)}`;
    if (!typeRows.has(key)) {
      const placed = await resolveQualifiedNameScoped(db, file.id, importPlacerFor(imports, record.importModule), record.toName, null, meaning);
      const row = placed === null ? undefined : await symbolOf(db, placed);
      // `new X()` makes what the value `X` constructs, which an interface of the name does not say (D206).
      typeRows.set(key, row !== undefined && (meaning === 'value' ? CONSTRUCTED_KINDS : TYPE_KINDS_WITH_MEMBERS).includes(row.kind) ? placed : null);
    }
    const type_id = typeRows.get(key) ?? null;
    if (owner_id === null) {
      constants.push({ file_id: file.id, name: member.name, type_id });
      continue;
    }
    if (type_id === null) continue;
    values.push({ owner_id, member: member.name, is_static: member.isStatic ? 1 : 0, is_call: member.isCall ? 1 : 0, awaited: member.awaited ? 1 : 0, is_self: 0, type_id, argument: member.argument ?? null, type_argument: member.typeArgument ?? null, part });
    // Only a type read off an annotation with nothing else said has parts after it.
    if (member.argument === undefined && member.typeArgument === undefined && member.constructed !== true) partsOf.set(`${String(owner_id)} ${String(member.isStatic)} ${String(member.isCall)} ${member.name}`, part + 1);
  }
  for (const batch of chunkRowsForSqlite(values)) {
    await db.insertInto('member_types').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
  // The names are stored already, with no type (`insertConstantNames`): the
  // first record of a name says its type.
  const typed = new Map<string, { file_id: number; name: string; type_id: number | null }>();
  for (const constant of constants) if (!typed.has(constant.name)) typed.set(constant.name, constant);
  for (const batch of chunkRowsForSqlite([...typed.values()])) {
    await db
      .insertInto('constant_types')
      .values(batch)
      .onConflict((oc) => oc.columns(['file_id', 'name']).doUpdateSet((eb) => ({ type_id: eb.ref('excluded.type_id') })))
      .execute();
  }
  for (const batch of chunkRowsForSqlite(made)) {
    await db.insertInto('made_constants').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
  for (const batch of chunkRowsForSqlite(bound)) {
    await db.insertInto('bound_constants').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
}

/** Whether the file exports a row called `name`: a declaration, or a re-export by name. */
async function exportsARowNamed(db: Db, fileId: number, name: string): Promise<boolean> {
  const row = await db
    .selectFrom('symbols')
    .select('id')
    .where('file_id', '=', fileId)
    .where('name', '=', name)
    .where((eb) => eb.or([eb('is_exported', '=', 1), eb('kind', '=', 'export')]))
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Stores the names a file exports that have no row, each with no type yet.
 * Run for every file before any type is placed (`insertMemberTypes`): a name
 * read through a barrel means the barrel's own constant and not the class
 * behind its star, and that has to hold whichever file is stored first (D207).
 */
async function insertConstantNames(db: Db, filePath: string, records: readonly EdgeRecord[]): Promise<void> {
  const names = [...new Set(records.flatMap((record) => (record.edgeType === TYPED_AS && record.member?.constant === true ? [record.member.name] : [])))];
  if (names.length === 0) return;
  const file = await db.selectFrom('files').select('id').where('path', '=', filePath).executeTakeFirst();
  if (file === undefined) return;
  const rows: { file_id: number; name: string; type_id: null }[] = [];
  for (const name of names) if (!(await exportsARowNamed(db, file.id, name))) rows.push({ file_id: file.id, name, type_id: null });
  for (const batch of chunkRowsForSqlite(rows)) {
    await db.insertInto('constant_types').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
}

/**
 * Stores the names the `declare module` blocks of a file declare, each with
 * the file the block's specifier resolves to, if any. Run for every file before any
 * call is placed (`insertGraphEdges`): a call is placed by reading the module's
 * own file, and whether another file adds to what it reads has to be known
 * whichever file is stored first.
 */
async function insertModuleAugmentations(db: Db, filePath: string, records: readonly EdgeRecord[]): Promise<void> {
  const rows: { file_id: number; module: string; module_path: string; name: string }[] = [];
  const file = records.some((record) => record.member?.augments === true)
    ? await db.selectFrom('files').select('id').where('path', '=', filePath).executeTakeFirst()
    : undefined;
  if (file === undefined) return;
  for (const record of records) {
    if (record.member?.augments !== true) continue;
    rows.push({ file_id: file.id, module: record.toName, module_path: record.toResolvedPath ?? '', name: record.member.name });
  }
  for (const batch of chunkRowsForSqlite(rows)) {
    await db.insertInto('module_augmentations').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
}

/** Whether any `declare module` block in the index leads to a file. Most that lead to none add to an installed package. */
async function hasModuleAugmentations(db: Db): Promise<boolean> {
  return (await db.selectFrom('module_augmentations').select('file_id').where('module_path', '!=', '').limit(1).executeTakeFirst()) !== undefined;
}

/**
 * The rows among `ids` that a `declare module` block of another file adds to:
 * a class, an interface or a function, or a member of one, whose name a block
 * names for the module the row's file is. The compiler reads such a name as
 * the declarations of every file together, and the walks here read one file's
 * (D186, D192); a call placed by reading such a row is not placed at all.
 */
async function augmentedRowsAmong(db: Db, ids: readonly number[]): Promise<{ id: number; file_id: number }[]> {
  const found: { id: number; file_id: number }[] = [];
  for (const batch of chunkValuesForSqlite(ids)) {
    const rows = await db
      .selectFrom('symbols as s')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .innerJoin('module_augmentations as m', 'm.module_path', 'f.path')
      .select(['s.id', 's.file_id'])
      .where('s.id', 'in', batch)
      .where(sql<boolean>`(s.name = m.name OR substr(s.name, 1, length(m.name) + 1) = m.name || '.')`)
      .execute();
    found.push(...rows);
  }
  return found;
}

/**
 * The files that export `name` as something that has no row
 * (`constant_types`). Read by the name alone: most names are in no file's
 * list, and the lookups that ask are made for every name resolved.
 */
async function filesExportingRowless(db: Db, name: string): Promise<number[]> {
  const rows = await once(db, `rowless ${name}`, () => db.selectFrom('constant_types').select('file_id').where('name', '=', name).execute());
  return rows.map((row) => row.file_id);
}

/**
 * An edge a callback call was placed into: the row that the callee's stored
 * parameter list says declares the parameter's member (R-25). Local to the
 * write: extraction does not know the row.
 */
type PlacedEdge = EdgeRecord & { readonly callbackTarget?: number };

/**
 * `edges` with each call on a callback parameter pointed at the row its type
 * declares, in the scope of the file that declares the callback. A call whose
 * declaration, parameter or class cannot be read is dropped: the compiler may
 * know it, and this graph does not.
 *
 * The edge is placed from another file's row, and that file's write re-resolves
 * this one: the call into the same declaration is an edge into that file, which
 * `repairEdgesAfterWrites` finds this file by, and a declaration the index gains
 * later is a changed name this file imports.
 */
async function resolveCallbackEdges(
  db: Db,
  fromFileId: number,
  imports: ImportIndexLoader,
  edges: readonly EdgeRecord[],
): Promise<{ readonly edges: readonly PlacedEdge[]; readonly reads: ReadonlyMap<number, number> }> {
  const ownerReads = new Map<number, number>();
  if (!edges.some((edge) => edge.callback !== undefined)) return { edges, reads: ownerReads };
  const placed: PlacedEdge[] = [];
  // One declaration is passed many functions (`router.get(path, handler)` on
  // every route), and one type declares many members: each is looked for once.
  const callees = new Map<string, { readonly fileId: number; readonly params: readonly ParamSignature[] } | null>();
  // The type that declares an `Event<X>` member, by the name the call reaches
  // its owner by (R-22). The member itself is a property, so it has no row.
  const owners = new Map<string, { readonly id: number; readonly fileId: number; readonly events: readonly EventSignature[] } | null>();
  // The named type an object-shaped parameter writes, and its properties (O).
  const namedTypes = new Map<string, { readonly id: number; readonly fileId: number; readonly properties: readonly ObjectProperty[] } | null>();
  const targets = new Map<string, number | null>();
  const importLoaders = new Map<number, ImportIndexLoader>();
  for (const edge of edges) {
    const callback = edge.callback;
    if (callback === undefined) {
      placed.push(edge);
      continue;
    }
    // A chain from the parameter has no name to place: what the first call
    // returns is not known here either.
    if (edge.through !== undefined) continue;
    const calleeKey = `${callback.resolution}::${callback.callee}::${callback.importModule ?? ''}`;
    let callee = callees.get(calleeKey);
    if (callee === undefined) {
      const calleeId = await resolveCallTarget(db, fromFileId, importPlacerFor(imports, callback.importModule), callback.resolution, callback.callee, null);
      const row = calleeId === null ? undefined : await db.selectFrom('symbols').select(['file_id', 'fields']).where('id', '=', calleeId).executeTakeFirst();
      callee = row === undefined ? null : { fileId: row.file_id, params: paramsOf(row.fields) };
      callees.set(calleeKey, callee);
    }
    let type = callee === null ? null : callee.params[callback.position]?.callback?.[callback.index] ?? null;
    let declaringFileId = callee === null ? null : callee.fileId;
    // A function written as a property of an object argument takes what the
    // declaration writes for that property (O). The parameter is an object
    // type, or names one whose row carries its function-valued properties.
    if (callback.property !== undefined) {
      const parameter = callee === null ? undefined : callee.params[callback.position];
      let properties = parameter?.properties;
      let propertiesFile = declaringFileId;
      if (properties === undefined && parameter !== undefined && parameter.type !== null && declaringFileId !== null) {
        const namedKey = `${String(declaringFileId)}::${callback.resolution}::${parameter.type}`;
        let named = namedTypes.get(namedKey);
        if (named === undefined) {
          let loader = importLoaders.get(declaringFileId);
          if (loader === undefined) {
            loader = fileImportIndexLoader(db, declaringFileId);
            importLoaders.set(declaringFileId, loader);
          }
          const namedId = await resolveCallTarget(db, declaringFileId, importPlacerFor(loader, undefined), 'parameter_type', parameter.type, null);
          const row = namedId === null ? undefined : await db.selectFrom('symbols').select(['id', 'file_id', 'fields']).where('id', '=', namedId).executeTakeFirst();
          named = row === undefined ? null : { id: row.id, fileId: row.file_id, properties: propertiesOf(row.fields) };
          namedTypes.set(namedKey, named);
        }
        if (named !== null) {
          properties = named.properties;
          propertiesFile = named.fileId;
          // A change to the named type changes where this call ends, in a file
          // the caller need not import: kept as a row the call read (O).
          if (named.fileId !== fromFileId) ownerReads.set(named.id, named.fileId);
        }
      }
      const found = properties?.find((property) => property.name === callback.property);
      type = found?.callback?.[callback.index] ?? null;
      declaringFileId = propertiesFile;
    }
    // An `Event<X>` member declares no parameters: the listener passed at the
    // first position is given the type argument, which the owner's row carries
    // (R-22). The receiver's parameter is the one the type is for, so only the
    // first is read — an `Event` hands its listener one value.
    if (type === null && callback.property === undefined && callback.position === 0 && callback.index === 0) {
      const dot = callback.callee.lastIndexOf('.');
      if (dot !== -1) {
        const ownerName = callback.callee.slice(0, dot);
        const memberName = callback.callee.slice(dot + 1);
        const ownerKey = `${callback.resolution}::${ownerName}::${callback.importModule ?? ''}`;
        let owner = owners.get(ownerKey);
        if (owner === undefined) {
          const ownerId = await resolveCallTarget(db, fromFileId, importPlacerFor(imports, callback.importModule), callback.resolution, ownerName, null);
          const row = ownerId === null ? undefined : await db.selectFrom('symbols').select(['id', 'file_id', 'fields']).where('id', '=', ownerId).executeTakeFirst();
          owner = row === undefined ? null : { id: row.id, fileId: row.file_id, events: eventsOf(row.fields) };
          owners.set(ownerKey, owner);
        }
        const listener = owner === null ? undefined : owner.events.find((event) => event.member === memberName);
        if (owner !== null && listener !== undefined) {
          type = listener.type;
          declaringFileId = owner.fileId;
          // Kept as a row the call read: a change to the owner's `Event<X>`
          // members changes where this call ends, and `chain_reads` is how the
          // file that placed it is found again (see importer-repair).
          if (owner.fileId !== fromFileId) ownerReads.set(owner.id, owner.fileId);
        }
      }
    }
    const dot = edge.toName.indexOf('.');
    if (type === null || declaringFileId === null || dot === -1) continue;
    const targetKey = `${String(declaringFileId)}::${type}.${edge.toName.slice(dot + 1)}`;
    let target = targets.get(targetKey);
    if (target === undefined) {
      // The type is a name of the declaring file, not of the file the call is in.
      let loader = importLoaders.get(declaringFileId);
      if (loader === undefined) {
        loader = fileImportIndexLoader(db, declaringFileId);
        importLoaders.set(declaringFileId, loader);
      }
      target = await resolveCallTarget(db, declaringFileId, importPlacerFor(loader, undefined), 'parameter_type', `${type}.${edge.toName.slice(dot + 1)}`, 'instance');
      targets.set(targetKey, target);
    }
    if (target === null) continue;
    const { callback: _placed, ...rest } = edge;
    placed.push({ ...rest, callbackTarget: target });
  }
  return { edges: placed, reads: ownerReads };
}

/** A row of the file the records come from, that an edge can start at. */
interface FromRow {
  readonly id: number;
  readonly name: string;
  readonly line: number;
  readonly kind: string;
}

/**
 * `insertEdges`, returning the records that produced no edge. The staged pass
 * (`insertGraphEdges`) needs them: a `RE_EXPORTS` record whose target is itself
 * a re-export resolves only once that other edge exists, so it is tried again.
 */
async function insertEdgesReportingUnresolved(
  db: Db,
  filePath: string,
  records: readonly EdgeRecord[],
): Promise<EdgeRecord[]> {
  // A local alias makes no edge; it is a row of `reexport_aliases` (D124).
  let edges: readonly PlacedEdge[] = records.filter((e) => e.localAlias !== true);
  if (edges.length === 0) return [];

  const fromNames = [...new Set(edges.map((e) => e.fromName))];

  // Batch-resolve "from" IDs — must belong to filePath. `fromNames` is
  // deduped via `Set` above, so splitting it into `IN`-list-sized chunks
  // (`chunkValuesForSqlite`, graph/sqliteBatch.ts — 1 bound parameter per
  // name) and merging the results cannot introduce duplicate-name collisions:
  // each name appears in exactly one chunk, so `fromMap` ends up identical to
  // what the single unbatched query would have produced. A whale file's
  // unique symbol-name list can sit close to the 32,766 parameter ceiling
  // (§ Stage 4.5 S1's class survey site 8), so this stays correct at any size.
  const fromRows: FromRow[] = [];
  for (const nameBatch of chunkValuesForSqlite(fromNames)) {
    const rows = await db
      .selectFrom('symbols as s')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select(['s.id', 's.name', 's.line', 's.kind'])
      .where('s.name', 'in', nameBatch)
      .where('f.path', '=', filePath)
      .execute();
    fromRows.push(...rows);
  }
  // A record that says which line its declaration is on is on that row and no
  // other: two declarations in a file can have one name, and by name alone the
  // last row read took the edges of both (D121). A `RE_EXPORTS` record has no
  // line and is on the marker of its name, not on a private declaration of the
  // name beside it.
  const fromByName = new Map(fromRows.map((r) => [r.name, r]));
  const markerByName = new Map(fromRows.filter((r) => r.kind === 'export').map((r) => [r.name, r]));
  const fromByLine = new Map(fromRows.map((r) => [`${r.name}@${String(r.line)}`, r]));
  //
  // The line tells the rows of one name apart and does nothing else. A file
  // resolved again without being written is parsed as it is on disk while its
  // rows are as it was last written, so a line can match no row; the record is
  // then on the row of its name when there is one, and on none when there are
  // two.
  const declarationsByName = new Map<string, FromRow[]>();
  for (const r of fromRows) {
    if (r.kind !== 'export') declarationsByName.set(r.name, [...(declarationsByName.get(r.name) ?? []), r]);
  }
  const fromRowOf = (e: EdgeRecord): FromRow | undefined => {
    if (e.fromLine === undefined) {
      return (e.edgeType === 'RE_EXPORTS' ? markerByName.get(e.fromName) : undefined) ?? fromByName.get(e.fromName);
    }
    const onLine = fromByLine.get(`${e.fromName}@${String(e.fromLine)}`);
    if (onLine !== undefined) return onLine;
    const declarations = declarationsByName.get(e.fromName) ?? [];
    return declarations.length === 1 ? declarations[0] : undefined;
  };

  // No `files` row for this file is an invariant violation (pass 1 always
  // inserts it before pass 2 runs edges). `fromMap` is empty too in that case,
  // so no record could produce an edge.
  const fromFile = await db.selectFrom('files').select('id').where('path', '=', filePath).executeTakeFirst();
  if (fromFile === undefined) return [...edges];
  // One import index per file, built lazily. `fromFile.id` is invariant across
  // every loop below, so a per-lookup query would re-read and re-parse
  // identical rows once per unique name. LAZY rather than eager because most
  // resolution rules never consult imports at all (`same_file` and
  // `this_method` are ~76% of resolved call edges on the T8 corpus), and an
  // eager build would add a query to every file instead of removing them.
  const imports = fileImportIndexLoader(db, fromFile.id);

  // A call on a parameter of a function passed as an argument is placed from
  // the declaration it is passed to, which is another file's: what that file
  // writes for its parameters is on its row (R-25). This runs before any call
  // map is built, because placing it changes the name the call is keyed by.
  let callbackReads: ReadonlyMap<number, number> = new Map();
  edges = await resolveCallbackEdges(db, fromFile.id, imports, edges).then((resolved) => {
    callbackReads = resolved.reads;
    return resolved.edges;
  });

  // Structural edges resolve by the evidence the file itself holds, never by a
  // name match across the graph (D085). A member is declared in its class's own
  // file. The target of `implements` / `extends` is a name the file imports or
  // declares; with neither — a built-in such as `Error` or `Record`, a default
  // import — there is no edge. A name match there linked 27 such
  // records on n8n and all 27 were wrong
  // (adr/proposals/incremental-graph-correctness/spikes/s6-structural-fallback).
  // Keyed by edge type as well as name: the two rules differ.
  // The module is part of the key: two imports can bind one exported name.
  //
  // A class extends a value, so the class of the name before an interface of
  // it. `implements`, and an interface's `extends`, name a type.
  const heritageMeaning = (e: EdgeRecord): Meaning =>
    e.edgeType === 'EXTENDS' && fromRowOf(e)?.kind === 'class' ? 'value' : 'type';
  const structuralKey = (e: EdgeRecord): string =>
    e.edgeType === 'PARENT_OF'
      ? `member::${e.toName}::${String(e.toLine)}`
      : `${heritageMeaning(e)}::${e.toName}::${String(e.importModule)}`;
  const structuralToMap = new Map<string, number>();
  const structuralSeen = new Set<string>();
  for (const e of edges) {
    if (e.edgeType === 'POTENTIAL_CALL' || e.edgeType === 'RE_EXPORTS') continue;
    const key = structuralKey(e);
    if (structuralSeen.has(key)) continue;
    structuralSeen.add(key);
    const targetId = e.edgeType === 'PARENT_OF'
      ? await resolveMemberRow(db, fromFile.id, e.toName, e.toLine)
      : await resolveQualifiedNameScoped(db, fromFile.id, importPlacerFor(imports, e.importModule), e.toName, null, heritageMeaning(e));
    if (targetId !== null) structuralToMap.set(key, targetId);
  }

  // POTENTIAL_CALL edges: each distinct (rule, toName, module, side) is placed
  // once, file-scoped by the rule's own evidence (§10.3.1). The rule is in the
  // key because it decides the placing: `new X()` and a call `X()` can land on
  // different symbols (the constructor, the class), and a receiver declared
  // `x: X` reads a type alias `X` where `new X()` names the value (D175).
  const callKey = (e: PlacedEdge): string =>
    `${String(e.resolution)}::${e.toName}::${String(e.importModule)}::${String(memberSideOf(e))}::${e.receiverAwaited === true ? 'awaited::' : ''}${chainKey(e)}${e.callbackTarget === undefined ? '' : `::row ${String(e.callbackTarget)}`}`;
  const callEdgesByKey = new Map<string, PlacedEdge>();
  for (const e of edges) {
    if (e.edgeType === 'POTENTIAL_CALL' && !callEdgesByKey.has(callKey(e))) {
      callEdgesByKey.set(callKey(e), e);
    }
  }

  // A member the receiver's class does not declare is looked for on the
  // classes above it (`resolveInheritedMember`).
  const callToMap = new Map<string, number>();
  // The calls placed on the rows of a union's members instead, two or more.
  const callToSeveral = new Map<string, readonly number[]>();
  // The rows a chained call was placed by reading, with the file of each.
  const chainReads = new Map<number, number>();
  // A callback edge placed from another file's `Event<X>` member read that
  // owner's row: kept so a change to it finds this file again (R-22).
  for (const [id, fileId] of callbackReads) chainReads.set(id, fileId);
  // Whether any block in the index adds to a module's classes or functions is
  // asked once: most projects have none, and then no call asks further.
  const watchesAugmentations = await hasModuleAugmentations(db);
  // The calls whose member was found through a parent written `extends ns.X`.
  const crossedNamespace = new Set<string>();
  for (const [key, edge] of callEdgesByKey) {
    const crossing = { crossed: false };
    const placer = importPlacerFor(imports, edge.importModule);
    if (edge.resolution === 'new_expression' && !(await constructsAClass(db, fromFile.id, placer, edge.toName))) continue;
    // `(await x).m()` with nothing chained in front of `x` (D185): a chain asks
    // for the `then` of its last value as it ends; a receiver on its own is
    // asked here, and the edge is kept only for a type placed that has none.
    if (edge.receiverAwaited === true && edge.through === undefined && (await valueThroughChain(db, fromFile.id, imports, edge, [], chainReads)) === null) continue;
    // The rows this call was placed by, kept apart from the other calls' so
    // that a block adding to one of them drops this call alone.
    const reads = new Map<number, number>();
    // The classes a walk up the hierarchy passed: asked about, and not kept as
    // reads of the file, as they never were.
    const passed = new Map<number, number>();
    let targetId: number | null;
    // The rows of a call whose receiver may be a union alias, when they are
    // more than one (L8-F2).
    let several: readonly number[] | null = null;
    if (edge.callbackTarget !== undefined) {
      targetId = edge.callbackTarget;
    } else if (edge.through !== undefined) {
      const targets = await resolveThroughTargets(db, fromFile.id, imports, edge, edge.through, reads);
      targetId = singleTarget(targets);
      several = targets !== null && targets.length > 1 ? targets : null;
    } else {
      targetId = (await resolveCallTarget(db, fromFile.id, placer, edge.resolution, edge.toName, memberSideOf(edge))) ??
        (await resolveInheritedMember(db, fromFile.id, placer, edge.resolution, edge.toName, memberSideOf(edge), passed, crossing)) ??
        // `X.m()` where `X` is no class may be a call on a constant `X`.
        (edge.resolution === 'static_method' ? singleTarget(await resolveThroughTargets(db, fromFile.id, imports, edge, [], reads)) : null) ??
        // `f()` where `f` is no function may be a call of a constant bound to a method.
        (await resolveBoundConstant(db, fromFile.id, placer, edge, reads));
      // Nothing found on a receiver declared with a type: the type may be a
      // union behind a name, whose members declare the method separately.
      if (targetId === null) several = await resolveEveryMember(db, fromFile.id, placer, edge.resolution, edge.toName, memberSideOf(edge));
    }
    // A chain's walk is not followed hop by hop; for a call that a test of the receiver
    // makes doubtful, the rows it read say whether a parent written `extends ns.X` is among them.
    if (targetId !== null && edge.through !== undefined && (edge.receiverTested === true || edge.receiverQueried === true) && await isReachedOnlyThroughNamespace(db, [...reads.keys()], targetId)) crossing.crossed = true;
    if ((targetId !== null || several !== null) && watchesAugmentations) {
      // Better no edge than a wrong one: a `declare module` block in another
      // file adds members and overloads to a name the walk read in one file
      // (D186, D192). The compiler's answer is in a file that has no row here.
      // A plain call of a function is placed by the file's own import, and
      // the function it names is where the call goes whichever overload runs.
      const namesAMember = edge.through === undefined && memberSideOf(edge) !== null;
      const placed = [...reads.keys(), ...passed.keys(), ...(targetId === null || !namesAMember ? [] : [targetId]), ...(several ?? []), ...(await receiverRowIdOf(db, fromFile.id, placer, edge))];
      const augmented = await augmentedRowsAmong(db, placed);
      if (augmented.length > 0) {
        // Kept like any row a call read, so that a change to the block puts this call right.
        for (const row of augmented) reads.set(row.id, row.file_id);
        targetId = null;
        several = null;
      }
    }
    for (const [id, fileId] of reads) chainReads.set(id, fileId);
    if (targetId !== null) callToMap.set(key, targetId);
    if (targetId !== null && crossing.crossed) crossedNamespace.add(key);
    if (several !== null) callToSeveral.set(key, several);
  }
  // Kept whether or not the walk ended in an edge: a change to any of these
  // rows can change where it ends, and the file's own rows are its own.
  const readRows = [...chainReads].filter(([, fileId]) => fileId !== fromFile.id).map(([to_id]) => ({ from_file_id: fromFile.id, to_id }));
  for (const batch of chunkRowsForSqlite(readRows)) {
    await db.insertInto('chain_reads').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }

  // RE_EXPORTS edges: resolve each unique (toName, toResolvedPath) pair once,
  // file-scoped by the re-export's own module specifier (Task 0 fix — the
  // named-re-export sibling of the POTENTIAL_CALL false-green above). Keyed by
  // toResolvedPath as well as toName because one barrel file can re-export
  // same-named symbols from two different modules
  // (`export { x } from './a'; export { x as xB } from './b';`).
  const reExportKey = (e: EdgeRecord): string => `${e.toName}::${e.toResolvedPath ?? ''}`;
  const reExportEdgesByKey = new Map<string, EdgeRecord>();
  for (const e of edges) {
    if (e.edgeType === 'RE_EXPORTS' && !reExportEdgesByKey.has(reExportKey(e))) {
      reExportEdgesByKey.set(reExportKey(e), e);
    }
  }
  const reExportToMap = new Map<string, number>();
  for (const [key, edge] of reExportEdgesByKey) {
    // No resolved path (external module, or a relative specifier that didn't
    // probe to a real file) — the honest result is no edge, not a name-only
    // guess across the whole graph.
    if (edge.toResolvedPath == null) continue;
    const targetId = await resolveInFileOrReExportChain(db, edge.toResolvedPath, edge.toName);
    if (targetId !== null) reExportToMap.set(key, targetId);
  }

  // A call on a receiver declared with a union has an edge only when the
  // record of every name in the union is placed. All on one row, it is an
  // edge like any other. On several, the call runs one of them and which is
  // not known: an edge to each, marked with how many, unless the receiver was
  // tested or assigned to before the call, when the compiler may know it to
  // be fewer.
  const unionKey = (e: EdgeRecord): string => `${e.fromName}@${String(e.fromLine)}::${String(e.oneOf)}::${e.toName.slice(e.toName.indexOf('.'))}`;
  /** The rows a call record is placed on: one by the rules, or those of a union behind the name. */
  const placedOn = (e: PlacedEdge): readonly number[] => {
    const one = callToMap.get(callKey(e));
    return one !== undefined ? [one] : callToSeveral.get(callKey(e)) ?? [];
  };
  // The rows of every record of a call on a written union, and null when one of them is not placed.
  const unionTargets = new Map<string, Set<number> | null>();
  for (const e of edges) {
    if (e.oneOf === undefined) continue;
    const targets = unionTargets.get(unionKey(e));
    const own = placedOn(e);
    if (targets === null || own.length === 0) unionTargets.set(unionKey(e), null);
    else unionTargets.set(unionKey(e), new Set([...(targets ?? []), ...own]));
  }
  /** How many rows the call of a record leads to, and none for a call that has no edge. */
  const targetCountOf = (e: PlacedEdge): number => {
    const targets = e.oneOf === undefined ? new Set(placedOn(e)) : unionTargets.get(unionKey(e)) ?? null;
    if (targets === null) return 0;
    // A tested receiver may be narrowed to a type that redeclares the method:
    // that is not known of one of several declarations, nor of one reached
    // through a parent written `extends ns.X`, which no walk read before. The
    // same holds of a chain whose root is tested or queried: the compiler's
    // pair set at its end is the narrowed members (L8-F2, the `lastFocusedList`
    // unions on vscode).
    const narrowed = e.receiverTested === true || (e.through !== undefined && e.receiverQueried === true);
    if (narrowed && targets.size > 1) return 0;
    return (e.receiverTested === true || e.receiverQueried === true) && crossedNamespace.has(callKey(e)) ? 0 : targets.size;
  };

  const unresolved: EdgeRecord[] = [];
  const edgeValues = edges.flatMap((edge): EdgeRow[] => {
    const from_id = fromRowOf(edge)?.id;
    if (edge.edgeType === 'POTENTIAL_CALL') {
      const targetCount = targetCountOf(edge);
      if (from_id === undefined || targetCount === 0) {
        unresolved.push(edge);
        return [];
      }
      return placedOn(edge).map((to_id) => ({
        from_id,
        to_id,
        edge_type: edge.edgeType,
        resolution: edge.resolution ?? null,
        call_line: edge.callLine ?? null,
        context: edge.context ?? null,
        one_of: targetCount > 1 ? targetCount : null,
      }));
    }
    const to_id = edge.edgeType === 'RE_EXPORTS' ? reExportToMap.get(reExportKey(edge)) : structuralToMap.get(structuralKey(edge));
    if (from_id === undefined || to_id === undefined) {
      unresolved.push(edge);
      // A parent with no row is kept as an edge from the row to itself, in its
      // place among the row's parents: a member may be that parent's, and a
      // walk that reaches it has to stop (D174). Only the first is kept, by
      // the primary key, and the first is where a walk stops.
      return from_id !== undefined && PARENT_EDGE_TYPES.includes(edge.edgeType)
        ? [{ from_id, to_id: from_id, edge_type: EdgeType.UNPLACED_PARENT, resolution: null, call_line: null, context: null, one_of: null }]
        : [];
    }
    return [{
      from_id,
      to_id,
      edge_type: edge.edgeType,
      resolution: edge.viaNamespace === true ? NAMESPACE_PARENT : edge.resolution ?? null,
      call_line: edge.callLine ?? null,
      context: edge.context ?? null,
      one_of: null,
    }];
  });

  // Composite PK on (from_id, to_id, edge_type) — the first of two records for
  // one pair is kept. Batched under the parameter ceiling (Stage 4.5 S1 class
  // survey site 7); a 7-column row shape caps a single unbatched INSERT at
  // ~4,681 rows. The conflict clause is re-applied per batch — each batch is
  // its own statement, so it must be present on every one, not just the first.
  //
  // One exception to "the first is kept": a call that names this one
  // declaration replaces a row that says it is one of several, in whichever
  // order the two were written, and in a later round of the same index. Of
  // two calls that each run one of several, the one with fewer is kept, so
  // that the count does not turn on which call is written first.
  for (const batch of chunkRowsForSqlite(edgeValues)) {
    await db
      .insertInto('edges')
      .values(batch)
      .onConflict((oc) =>
        oc
          .columns(['from_id', 'to_id', 'edge_type'])
          .doUpdateSet((eb) => ({
            resolution: eb.ref('excluded.resolution'),
            call_line: eb.ref('excluded.call_line'),
            context: eb.ref('excluded.context'),
            one_of: eb.ref('excluded.one_of'),
          }))
          .where('edges.one_of', 'is not', null)
          .where(sql<boolean>`excluded.one_of IS NULL OR excluded.one_of < edges.one_of`),
      )
      .execute();
  }
  return unresolved;
}

/** A file whose `declare module` blocks for `module` lead to `now` and are stored as leading to `before`. Empty for no file. */
export interface MovedAugmentation {
  readonly fileId: number;
  readonly module: string;
  readonly before: string;
  readonly now: string;
}

/**
 * The `declare module` blocks that lead elsewhere than stored, as `resolve` says.
 * Their own files did not change, so nothing else reads them again when the file
 * they name is added or deleted (D354).
 */
export async function findMovedAugmentations(db: Db, resolve: (module: string, from: string) => string | null): Promise<MovedAugmentation[]> {
  const rows = await db
    .selectFrom('module_augmentations as m')
    .innerJoin('files as f', 'f.id', 'm.file_id')
    .select(['m.file_id', 'm.module', 'm.module_path', 'f.path'])
    .distinct()
    .execute();
  return rows
    .map((row) => ({ fileId: row.file_id, module: row.module, before: row.module_path, now: resolve(row.module, row.path) ?? '' }))
    .filter(({ before, now }) => before !== now);
}

export async function storeMovedAugmentations(db: Db, moved: readonly MovedAugmentation[]): Promise<void> {
  for (const { fileId, module, now } of moved) {
    await db.updateTable('module_augmentations').set({ module_path: now }).where('file_id', '=', fileId).where('module', '=', module).execute();
  }
}

/** The modules that a `declare module` block in one of `paths` names, as stored. */
export async function readAugmentedModules(db: Db, paths: readonly string[]): Promise<string[]> {
  const modules = new Set<string>();
  for (const batch of chunkValuesForSqlite(paths)) {
    const rows = await db
      .selectFrom('module_augmentations as m')
      .innerJoin('files as f', 'f.id', 'm.file_id')
      .select('m.module_path')
      .distinct()
      .where('f.path', 'in', batch)
      .where('m.module_path', '!=', '')
      .execute();
    for (const row of rows) modules.add(row.module_path);
  }
  return [...modules];
}

// Named, because the parser mast reads its own source with cannot read `sql<{ … }>` before a template (D340).
interface PathRow { readonly path: string }

/**
 * The other files that refer to a declaration of `path` whose links are no longer
 * right. Every table in which one file's rows point at another's symbols is read:
 * a file can depend on a declaration it holds no edge to, such as the type half
 * way along a chained call.
 */
export async function findUsersOfChanged(db: Db, path: string, isStillRight: StillRight): Promise<ReadonlySet<string>> {
  const declared = await db
    .selectFrom('symbols')
    .innerJoin('files', 'files.id', 'symbols.file_id')
    .select(['symbols.id', 'symbols.name'])
    .where('files.path', '=', path)
    .execute();
  const users = new Set<string>();
  for (const { id } of declared.filter(({ name }) => !isStillRight(name))) {
    const { rows } = await sql<PathRow>`
      SELECT path FROM files WHERE path <> ${path} AND id IN (
        SELECT s.file_id FROM edges e JOIN symbols s ON s.id = e.from_id WHERE e.to_id = ${id}
        UNION SELECT s.file_id FROM member_types m JOIN symbols s ON s.id = m.owner_id WHERE m.type_id = ${id}
        UNION SELECT file_id FROM constant_types WHERE type_id = ${id}
        UNION SELECT file_id FROM made_constants WHERE maker_id = ${id}
        UNION SELECT file_id FROM made_constants WHERE type_id = ${id}
        UNION SELECT file_id FROM bound_constants WHERE type_id = ${id}
        UNION SELECT from_file_id FROM chain_reads WHERE to_id = ${id})`.execute(db);
    for (const row of rows) users.add(row.path);
  }
  return users;
}

/**
 * Paths of the files, other than `paths` themselves, that hold an edge or a
 * star re-export row into one of `paths`.
 *
 * Re-writing or deleting a file deletes its rows, and every edge and star row
 * pointing at them goes with them by cascade. The files that held those edges
 * are not re-written, so nothing puts the edges back: a body edit to a called
 * file left it with no callers until the next full index (D081). Call this
 * BEFORE the write, while the edges still exist, and resolve the returned
 * files again afterwards (`clearOutgoingEdges`, then `insertGraphEdges`).
 */
export async function findFilesWithEdgesInto(db: Db, paths: readonly string[]): Promise<string[]> {
  const holders = new Set<string>();
  for (const batch of chunkValuesForSqlite(paths)) {
    const targets = await db.selectFrom('files').select('id').where('path', 'in', batch).execute();
    for (const idBatch of chunkValuesForSqlite(targets.map((t) => t.id))) {
      const byEdge = await db
        .selectFrom('edges as e')
        .innerJoin('symbols as to_s', 'to_s.id', 'e.to_id')
        .innerJoin('symbols as from_s', 'from_s.id', 'e.from_id')
        .innerJoin('files as from_f', 'from_f.id', 'from_s.file_id')
        .select('from_f.path')
        .distinct()
        .where('to_s.file_id', 'in', idBatch)
        .execute();
      const byStar = await db
        .selectFrom('re_export_files as r')
        .innerJoin('files as from_f', 'from_f.id', 'r.from_file_id')
        .select('from_f.path')
        .where('r.to_file_id', 'in', idBatch)
        .execute();
      // A member's or a constant's stored type and a row a chained call read
      // are references into the file too, and go by the same cascade.
      const byMemberType = await db
        .selectFrom('member_types as m')
        .innerJoin('symbols as to_s', 'to_s.id', 'm.type_id')
        .innerJoin('symbols as from_s', 'from_s.id', 'm.owner_id')
        .innerJoin('files as from_f', 'from_f.id', 'from_s.file_id')
        .select('from_f.path')
        .distinct()
        .where('to_s.file_id', 'in', idBatch)
        .execute();
      const byChainRead = await db
        .selectFrom('chain_reads as r')
        .innerJoin('symbols as to_s', 'to_s.id', 'r.to_id')
        .innerJoin('files as from_f', 'from_f.id', 'r.from_file_id')
        .select('from_f.path')
        .distinct()
        .where('to_s.file_id', 'in', idBatch)
        .execute();
      const byConstantType = await db
        .selectFrom('constant_types as c')
        .innerJoin('symbols as to_s', 'to_s.id', 'c.type_id')
        .innerJoin('files as from_f', 'from_f.id', 'c.file_id')
        .select('from_f.path')
        .distinct()
        .where('to_s.file_id', 'in', idBatch)
        .execute();
      // One query for each of the two rows a made constant names: the id
      // list is bound once in each, and each goes by its own index (D195).
      const byMaker = await db
        .selectFrom('made_constants as c')
        .innerJoin('symbols as to_s', 'to_s.id', 'c.maker_id')
        .innerJoin('files as from_f', 'from_f.id', 'c.file_id')
        .select('from_f.path')
        .distinct()
        .where('to_s.file_id', 'in', idBatch)
        .execute();
      const byMadeFor = await db
        .selectFrom('made_constants as c')
        .innerJoin('symbols as to_s', 'to_s.id', 'c.type_id')
        .innerJoin('files as from_f', 'from_f.id', 'c.file_id')
        .select('from_f.path')
        .distinct()
        .where('to_s.file_id', 'in', idBatch)
        .execute();
      const byBound = await db
        .selectFrom('bound_constants as c')
        .innerJoin('symbols as to_s', 'to_s.id', 'c.type_id')
        .innerJoin('files as from_f', 'from_f.id', 'c.file_id')
        .select('from_f.path')
        .distinct()
        .where('to_s.file_id', 'in', idBatch)
        .execute();
      for (const row of [...byEdge, ...byStar, ...byMemberType, ...byChainRead, ...byConstantType, ...byMaker, ...byMadeFor, ...byBound]) holders.add(row.path);
    }
  }
  for (const path of paths) holders.delete(path);
  return [...holders];
}

/**
 * Deletes the edges and star rows `filePath` is the source of, ahead of
 * resolving its records again. Without the delete, an edge whose target has
 * since moved would stay beside the new one.
 *
 * Checker edges are not this function's to delete: they are not written from
 * the file's records. The write that made this re-resolve necessary has
 * already removed all of them (`removeCheckerResults`).
 */
export async function clearOutgoingEdges(db: Db, filePath: string): Promise<void> {
  const file = await db.selectFrom('files').select('id').where('path', '=', filePath).executeTakeFirst();
  if (file === undefined) return;
  await db
    .deleteFrom('edges')
    .where('from_id', 'in', (qb) => qb.selectFrom('symbols').select('id').where('file_id', '=', file.id))
    .where((eb) => eb.or([eb('resolution', 'is', null), eb('resolution', '!=', 'checker')]))
    .execute();
  await db.deleteFrom('re_export_files').where('from_file_id', '=', file.id).execute();
  await db
    .deleteFrom('member_types')
    .where('owner_id', 'in', (qb) => qb.selectFrom('symbols').select('id').where('file_id', '=', file.id))
    .execute();
  await db.deleteFrom('constant_types').where('file_id', '=', file.id).execute();
  await db.deleteFrom('module_augmentations').where('file_id', '=', file.id).execute();
  await db.deleteFrom('made_constants').where('file_id', '=', file.id).execute();
  await db.deleteFrom('bound_constants').where('file_id', '=', file.id).execute();
  await db.deleteFrom('chain_reads').where('from_file_id', '=', file.id).execute();
}

/** What pass 2 needs from one file's extraction. */
export interface FileEdgeData {
  readonly filePath: string;
  readonly edges: readonly EdgeRecord[];
  readonly starReExports: readonly StarReExportRecord[];
}

/**
 * Runs `work` for one batch of files. The indexer passes a wrapper that takes
 * the structure lock, so each batch holds it briefly (F1); the default runs
 * the work as it is.
 */
export type EdgeBatchRunner = (work: () => Promise<void>) => Promise<void>;

const EDGE_BATCH_SIZE = 16;

/**
 * Pass 2 for a set of files whose symbols are already written: star re-export
 * rows, then named re-export edges, then the edges of a class (`extends`,
 * `implements`, its members), then calls.
 *
 * The order is what makes the result independent of the order of `files`
 * (D083). A call or an `implements` that goes through a barrel resolves by
 * reading the barrel's star rows and `RE_EXPORTS` edges, so those must all be
 * in place first. Written file by file instead, a caller that sorted before
 * its barrel found neither and got no edge: 1,939 edges on n8n, with nothing
 * reported (adr/proposals/incremental-graph-correctness/spikes/s1-walk-order).
 *
 * Named re-exports chain (a barrel re-exporting a barrel), and an outer one
 * resolves only once the inner one's edge exists. So that stage repeats over
 * the records still unresolved until a round resolves none. Every round but
 * the last resolves at least one record, which bounds it.
 *
 * Calls come after every structural edge for the same reason. A call of a
 * method its receiver's class inherits is resolved by following the stored
 * `EXTENDS` edges, which belong to other files. In one stage with the calls,
 * 287 of the 1,064 such edges on n8n were missing, with nothing reported
 * (adr/proposals/inherited-call-edges/spikes/RESULTS.md).
 */
export async function insertGraphEdges(
  db: Db,
  files: readonly FileEdgeData[],
  runBatch: EdgeBatchRunner = (work) => work(),
): Promise<void> {
  const inBatches = async <T>(items: readonly T[], each: (item: T) => Promise<void>, memory?: { readonly parentsAreIn: boolean }): Promise<void> => {
    for (let i = 0; i < items.length; i += EDGE_BATCH_SIZE) {
      const batch = items.slice(i, i + EDGE_BATCH_SIZE);
      const work = async (): Promise<void> => { for (const item of batch) await each(item); };
      await runBatch(() => memory === undefined ? work() : remembering(db, memory.parentsAreIn, work));
    }
  };

  await inBatches(files, (file) => insertReExportFiles(db, file.filePath, file.starReExports));

  let pending = files
    .map((file) => ({ filePath: file.filePath, edges: file.edges.filter((e) => e.edgeType === 'RE_EXPORTS') }))
    .filter((file) => file.edges.length > 0);
  await inBatches(pending, (file) => insertReExportAliases(db, file.filePath, file.edges));
  for (;;) {
    const stillPending: typeof pending = [];
    let resolvedAny = false;
    await inBatches(pending, async (file) => {
      const unresolved = await insertEdgesReportingUnresolved(db, file.filePath, file.edges);
      if (unresolved.length < file.edges.length) resolvedAny = true;
      if (unresolved.length > 0) stillPending.push({ filePath: file.filePath, edges: unresolved });
    });
    pending = stillPending;
    if (!resolvedAny || pending.length === 0) break;
  }

  await inBatches(files, (file) => insertConstantNames(db, file.filePath, file.edges));
  await inBatches(files, (file) => insertModuleAugmentations(db, file.filePath, file.edges));
  // From here on only edges of other types, member types and what goes with them are written.
  await inBatches(files, async (file) => {
    await insertEdges(db, file.filePath, file.edges.filter((e) => e.edgeType !== 'RE_EXPORTS' && e.edgeType !== 'POTENTIAL_CALL'));
  }, { parentsAreIn: false });
  await inBatches(files, async (file) => {
    await insertEdges(db, file.filePath, file.edges.filter((e) => e.edgeType === 'POTENTIAL_CALL'));
  }, { parentsAreIn: true });
}

// ---------------------------------------------------------------------------
// POTENTIAL_CALL target resolution — file-scoped by resolution-rule evidence
// ---------------------------------------------------------------------------

/**
 * Resolve a POTENTIAL_CALL edge's target symbol id using the file evidence
 * the resolution rule (§10.3.1) actually carries, instead of matching the
 * bare/qualified name against the *entire* graph.
 *
 * Without this, two files exporting a same-named symbol race on insertion
 * order: `WHERE name = ? LIMIT 1` with no file filter deterministically
 * returns whichever row SQLite happens to have inserted first, regardless of
 * which file the call site's own import (or same-file declaration) actually
 * names. That produced a wrong "verified" edge — see
 * IMPLEMENTATION_PLAN_VEXP.md §P "Shipped-resolver finding" (2026-07-15) and
 * eval/spikes/checker-edges/REPORT.md Q4b. `verified_callers` is documented
 * as "safe to act on" (MAST_SPEC §9) precisely because ambiguity like this is
 * not supposed to reach it — better no edge than a wrong one.
 */
async function resolveCallTarget(
  db: Db,
  fromFileId: number,
  imports: ImportPlacer,
  resolution: CallerResolution | undefined,
  toName: string,
  side: MemberSide | null,
): Promise<number | null> {
  switch (resolution) {
    case 'same_file':
      // The call target must be declared in this exact file — the file
      // itself is the evidence, no lookup needed to establish it.
      return resolveSameFileScoped(db, fromFileId, toName);

    // F4: `this.foo()` — the enclosing class is declared IN the calling
    // file by construction (`emitClassEdges` seeds the `this` binding from
    // the class node it is currently walking), so this is the identical
    // file-scoped lookup `same_file` uses, keyed on the qualified
    // `ClassName.methodName` toName instead of a bare name.
    case 'this_method':
      return resolveSameFileScoped(db, fromFileId, toName, side);

    case 'import': {
      const lookup = await imports(toName);
      // An `import`-resolution edge is only emitted for a name the extractor
      // saw in this file's own import_clause (local-type-env.ts
      // recordImport), so an import row always exists; `lookup === null`
      // is defensive, not an expected path.
      const resolvedPath = lookup?.resolvedPath ?? null;
      // Unresolved (external, or a relative specifier that didn't probe to
      // a real file) — the honest result is no edge, not a name-only guess.
      if (resolvedPath === null) return null;
      return resolveInFileOrReExportChain(db, resolvedPath, toName);
    }

    case 'field_type':
    case 'parameter_type':
    case 'new_expression':
    // `const x = e as C` states the type as an annotation does, so the name is
    // placed by the same file evidence (R-21).
    case 'cast_type':
      // toName is `TypeName.methodName` — the receiver's type must be
      // file-scoped first, then the qualified method name resolved within
      // that file (or its re-export chain). No edge when `typeName` has no
      // file evidence at all: the first symbol with the name anywhere in the
      // graph used to be taken instead, and an incremental run had nothing
      // to find that edge's holder by (D092; measured at 7 of 30,740 call
      // edges on n8n, spikes/s9-call-fallback).
      return resolveQualifiedNameScoped(db, fromFileId, imports, toName, side);

    // `new X()` — toName is the class name, placed by the same file evidence
    // as a receiver's type. The constructor is the thing called, so the edge
    // goes to it when the class declares one. A class with none has no such
    // symbol, and the edge goes to the class.
    case 'construction':
      return (
        (await resolveQualifiedNameScoped(db, fromFileId, imports, `${toName}.constructor`)) ??
        resolveQualifiedNameScoped(db, fromFileId, imports, toName)
      );

    // F4: `super.foo()` — toName is `ParentName.methodName`, traced exactly
    // like a field_type receiver's type (import first, then same-file
    // declaration), with no edge when the parent name has no file evidence.
    case 'super_method':
      return resolveQualifiedNameScoped(db, fromFileId, imports, toName, side);

    // `X.make()` — toName is `X.make`, with `X` placed by this file's imports
    // or declarations. An object or an enum of that name has no such symbol,
    // and there is no edge.
    case 'static_method':
      return resolveQualifiedNameScoped(db, fromFileId, imports, toName, side);

    default:
      // A POTENTIAL_CALL edge always carries a resolution (`emitCallEdges`
      // sets it from `LocalTypeEnvironment.resolveCall`'s result); this
      // branch only guards an unexpected shape, and without a rule there is
      // no file evidence to resolve by.
      return null;
  }
}

/**
 * The row of the class a call written on a receiver names, as the call's rule
 * places it: the one the compiler reads the member from, whichever class above
 * it declares the member. None for a call that is not on a class, and for one
 * through a chain (the rows of a chain are those it read).
 */
async function receiverRowIdOf(db: Db, fromFileId: number, placeImport: ImportPlacer, edge: EdgeRecord): Promise<number[]> {
  const side = memberSideOf(edge);
  const dot = edge.toName.indexOf('.');
  if (side === null || dot === -1 || edge.through !== undefined) return [];
  const className = edge.toName.slice(0, dot);
  const id = edge.resolution === 'this_method'
    ? await resolveSameFileScoped(db, fromFileId, className)
    : await resolveQualifiedNameScoped(db, fromFileId, placeImport, className);
  return id === null ? [] : [id];
}

/** The rules whose `toName` is `Class.member`, with `Class` placed by the file's own evidence. */
const MEMBER_OF_A_CLASS: ReadonlySet<CallerResolution> = new Set<CallerResolution>([
  'this_method',
  'super_method',
  'field_type',
  'parameter_type',
  'new_expression',
  'static_method',
]);

/** Which members of a class a call can reach: its statics, or those of an instance. */
type MemberSide = 'static' | 'instance';

/**
 * The side a call record's member is on, or null when the record names no
 * member of a class. A call written on the class (`X.m()`) reaches statics, and
 * so do `this.m()` and `super.m()` written in a static method; a call on a
 * value of the class reaches instance members (D118).
 */
function memberSideOf(edge: ChainRoot): MemberSide | null {
  if (edge.resolution === undefined || !MEMBER_OF_A_CLASS.has(edge.resolution)) return null;
  return edge.resolution === 'static_method' || edge.inStaticMethod === true ? 'static' : 'instance';
}

/**
 * `Class.member` where `Class` does not declare `member`: the member of the
 * nearest class above it that does. A member of the other side is not one.
 *
 * `Class` is placed as the rule places it. From there the stored `EXTENDS`
 * edges are followed, each of which was placed by its own file's evidence
 * (D085), and the member is read from the file that declares each class, under
 * the name the class has there. No name is matched across the graph.
 *
 * Null, and so no edge, when a class on the way has no stored parent (a class
 * outside the index, a default import, a mixin) and when the chain comes back
 * to a class it has passed. A row with several parents (an interface that
 * extends two, a type alias of an intersection) is read in the order they are
 * written, which is where the compiler reads a member two of them declare; the
 * walk ends with no edge at a parent written after one that was not placed
 * (D174). A class merged with an interface is two rows, and the class's is the
 * one followed (D121).
 *
 * Null also when a class on the way, the receiver's included, has a field of
 * the name. A field has no symbol row and is still the nearest declaration:
 * the call runs what the field holds, which is not stored (D115). A call that
 * reaches statics is stopped by a static field, every other by an instance one.
 * The fields are those of every row of the name in the file: a class merged
 * with an interface, and an interface declared twice, declare a property in
 * either row.
 *
 * Reads edges other files wrote, so `insertGraphEdges` writes every structural
 * edge before any call.
 */
async function resolveInheritedMember(
  db: Db,
  fromFileId: number,
  placeImport: ImportPlacer,
  resolution: CallerResolution | undefined,
  toName: string,
  side: MemberSide | null,
  reads?: Map<number, number>,
  crossing?: NamespaceCrossing,
): Promise<number | null> {
  const dot = toName.indexOf('.');
  if (side === null || dot === -1) return null;
  const member = toName.slice(dot);
  const className = toName.slice(0, dot);

  // `this` is the class the call is written in, which is in this file.
  const current = resolution === 'this_method'
    ? await resolveSameFileScoped(db, fromFileId, className)
    : await resolveQualifiedNameScoped(db, fromFileId, placeImport, className);
  if (current === null) return null;
  const own = await symbolOf(db, current);
  if (own === undefined || await declaresField(db, own.file_id, own.name, side, member.slice(1))) return null;
  // A type alias is read for a receiver declared with it and for nothing else:
  // `X.m()`, `super.m()` and `new X()` name the value `X`, which is another row's.
  const isDeclaredType = resolution === 'field_type' || resolution === 'parameter_type';
  if (own.kind === ALIAS_KIND && (side === 'static' || !isDeclaredType)) return null;

  const found = await memberAbove(db, own, member, side, new Set(), reads, crossing);
  return typeof found === 'number' ? found : null;
}

/**
 * The declarations of `Alias.member` for a receiver declared with a type alias
 * that is a union, when the ordinary walk found none because its members do
 * not share one: the declaration each member leads to, two or more. Null when
 * the name is no such alias, and when any member leads to none.
 *
 * Only for a call written on the receiver, on its instance side. The walk for
 * a member of a chain still answers one row or none.
 */
async function resolveEveryMember(
  db: Db,
  fromFileId: number,
  placeImport: ImportPlacer,
  resolution: CallerResolution | undefined,
  toName: string,
  side: MemberSide | null,
): Promise<readonly number[] | null> {
  const dot = toName.indexOf('.');
  if (side !== 'instance' || dot === -1 || (resolution !== 'field_type' && resolution !== 'parameter_type')) return null;
  const current = await resolveQualifiedNameScoped(db, fromFileId, placeImport, toName.slice(0, dot));
  if (current === null) return null;
  const own = await symbolOf(db, current);
  if (own === undefined || own.kind !== ALIAS_KIND) return null;
  const found = await everyMemberAbove(db, own, toName.slice(dot), new Set());
  const rows = found === null ? [] : [...new Set(found)];
  return rows.length > 1 ? rows : null;
}

/**
 * The declaration of `member` each member of the union `alias` leads to, in
 * the order they are written. A member is walked as `memberAbove` walks it,
 * and one that is itself a union with no one declaration is opened in turn.
 * An alias of one name is read through to that name. Null when a member leads
 * to no declaration, for an alias of an intersection (the member is the first
 * part's that declares it, which the ordinary walk reads), and for an alias
 * that comes back to itself.
 */
async function everyMemberAbove(db: Db, alias: WalkRow, member: string, passed: ReadonlySet<number>): Promise<readonly number[] | null> {
  if (passed.has(alias.id)) return null;
  const within = new Set(passed).add(alias.id);
  // A member written out in the alias, and a part of it nobody read.
  if (await declaresField(db, alias.file_id, alias.name, 'instance', member.slice(1))) return null;
  if (await declaresField(db, alias.file_id, alias.name, 'instance', UNLISTED_MEMBERS)) return null;
  const parents = await parentsOf(db, alias.id);
  const isUnion = parents.some((parent) => parent.edge_type === EdgeType.ONE_OF);
  if (parents.length === 0 || (!isUnion && parents.length !== 1)) return null;
  const probe = methodProbe(db, member, 'instance');
  const found: number[] = [];
  for (const parent of parents) {
    if (parent.edge_type === EdgeType.UNPLACED_PARENT) return null;
    const one = (await probe(parent)) ?? (await firstAbove(db, parent, 'instance', probe, new Set(within)));
    if (typeof one === 'number') {
      found.push(one);
      continue;
    }
    const several = parent.kind === ALIAS_KIND ? await everyMemberAbove(db, parent, member, within) : null;
    if (several === null) return null;
    found.push(...several);
  }
  return found;
}

/** The rows a row names as its parents, in the order they are written. */
function parentsOf(db: Db, id: number): Promise<{ id: number; name: string; file_id: number; kind: string; edge_type: string; resolution: string | null }[]> {
  return onceParentsAreIn(db, `parents ${String(id)}`, () => db
      .selectFrom('edges as e')
      .innerJoin('symbols as p', 'p.id', 'e.to_id')
      .select(['p.id', 'p.name', 'p.file_id', 'p.kind', 'e.edge_type', 'e.resolution'])
      .where('e.from_id', '=', id)
      .where('e.edge_type', 'in', [...PARENT_EDGE_TYPES, EdgeType.UNPLACED_PARENT])
      .orderBy(sql`e.rowid`, 'asc')
      .execute());
}

/**
 * Whether the declaration `targetId` is reached from the rows a chain read only
 * by a parent written through a namespace import (`extends ns.X`): the type
 * that declares it is not above any of the rows by parents written otherwise.
 * The rows are those of the whole chain, so a type above an earlier step may
 * make this say "no" where it is so only for the last: the answer errs toward
 * keeping the edge, as it was before this rule.
 */
async function isReachedOnlyThroughNamespace(db: Db, ids: readonly number[], targetId: number): Promise<boolean> {
  const target = ids.length === 0 ? undefined : await symbolOf(db, targetId);
  if (target === undefined || !target.name.includes('.')) return false;
  const ownerName = target.name.slice(0, target.name.lastIndexOf('.'));
  const seen = new Set<number>(ids);
  let frontier = [...ids];
  let hasNamespaceHop = false;
  const throughNamespace = new Set<number>();
  while (frontier.length > 0) {
    const rows = [];
    for (const batch of chunkValuesForSqlite(frontier)) {
      rows.push(...(await db
        .selectFrom('edges as e')
        .innerJoin('symbols as p', 'p.id', 'e.to_id')
        .select(['p.id', 'p.name', 'p.file_id', 'e.resolution'])
        .where('e.from_id', 'in', batch)
        .where('e.edge_type', 'in', [...PARENT_EDGE_TYPES])
        .execute()));
    }
    frontier = [];
    for (const row of rows) {
      if (row.resolution === NAMESPACE_PARENT) {
        hasNamespaceHop = true;
        throughNamespace.add(row.id);
        continue;
      }
      if (row.name === ownerName && row.file_id === target.file_id) return false;
      if (!seen.has(row.id)) {
        seen.add(row.id);
        frontier.push(row.id);
      }
    }
  }
  // A row the chain began at that declares the member itself is not reached through a parent.
  const roots = await db.selectFrom('symbols').select('id').where('file_id', '=', target.file_id).where('name', '=', ownerName).where('id', 'in', [...ids]).execute();
  const declaresItself = roots.some((root) => !throughNamespace.has(root.id));
  return hasNamespaceHop && !declaresItself;
}

/** A row of `edges` as it is written. */
interface EdgeRow {
  readonly from_id: number;
  readonly to_id: number;
  readonly edge_type: string;
  readonly resolution: string | null;
  readonly call_line: number | null;
  readonly context: string | null;
  readonly one_of: number | null;
}

/** A row a walk for a member is on. */
interface WalkRow {
  readonly id: number;
  readonly name: string;
  readonly file_id: number;
  readonly kind: string;
}

/**
 * What a row answers when asked for a member: the row found, `'stop'` when it
 * declares the member in a way that ends the walk, null when it does not
 * declare it and the rows above are to be asked.
 */
type Probe = (row: WalkRow) => Promise<number | 'stop' | null>;

/** The method `member` (`.name`) of a row: its symbol, or a stop at a field of the name. */
function methodProbe(db: Db, member: string, side: MemberSide): Probe {
  return async (row) =>
    (await resolveSameFileScoped(db, row.file_id, `${row.name}${member}`, side)) ??
    ((await declaresField(db, row.file_id, row.name, side, member.slice(1))) ? 'stop' : null);
}

/**
 * The member of the nearest row above `current`, parents in the order they are
 * written and each with all above it before the next. `'stop'` when the walk
 * must end with no edge: a field of the name, a parent with no row, a type
 * alias reached from a class or for a static member, or a type alias that has
 * a part nobody read. Null when nothing above declares the member.
 */
function memberAbove(
  db: Db,
  current: WalkRow,
  member: string,
  side: MemberSide,
  passed: Set<number>,
  reads?: Map<number, number>,
  crossing?: NamespaceCrossing,
): Promise<number | 'stop' | null> {
  return firstAbove(db, current, side, methodProbe(db, member, side), passed, reads, crossing);
}

/** Set by a walk when the row it found is reached through a parent written `extends ns.X`. */
interface NamespaceCrossing {
  crossed: boolean;
}

/**
 * `memberAbove` for any question a row can be asked. Each row asked, and
 * `current`, whose parents were read, goes into `reads` when it is given.
 */
async function firstAbove(
  db: Db,
  current: WalkRow,
  side: MemberSide,
  probe: Probe,
  passed: Set<number>,
  reads?: Map<number, number>,
  crossing?: NamespaceCrossing,
): Promise<number | 'stop' | null> {
  if (passed.has(current.id)) return null;
  passed.add(current.id);
  reads?.set(current.id, current.file_id);
  const parents = await parentsOf(db, current.id);
  const memberAt = async (parent: (typeof parents)[number], seen: Set<number>): Promise<number | 'stop' | null> => {
    if (parent.edge_type === EdgeType.UNPLACED_PARENT) return 'stop';
    // A type alias is not a value: it has no static side, and the name after
    // `extends` in a class is the value of that name, which is another row's.
    if (parent.kind === ALIAS_KIND && (side === 'static' || current.kind === 'class')) return 'stop';
    reads?.set(parent.id, parent.file_id);
    const at = (await probe(parent)) ?? (await firstAbove(db, parent, side, probe, seen, reads, crossing));
    if (typeof at === 'number' && crossing !== undefined && parent.resolution === NAMESPACE_PARENT) crossing.crossed = true;
    return at;
  };
  // A union: the value is any one of its members, so the member is theirs
  // only when every one of them leads to the same declaration. Each is walked
  // with its own record of rows passed, since they meet at that declaration's row.
  if (parents.some((parent) => parent.edge_type === EdgeType.ONE_OF)) {
    let found: number | null = null;
    for (const parent of parents) {
      const at = await memberAt(parent, new Set(passed));
      if (typeof at !== 'number' || (found !== null && at !== found)) return 'stop';
      found = at;
    }
    return found ?? 'stop';
  }
  for (const parent of parents) {
    const above = await memberAt(parent, passed);
    if (above !== null) return above;
  }
  // A type alias with a part nobody read: the member may be that part's.
  return (await declaresField(db, current.file_id, current.name, 'instance', UNLISTED_MEMBERS)) ? 'stop' : null;
}

/** The members a chained call reads, as part of the key its placing is kept under. */
function chainKey(edge: EdgeRecord): string {
  return stepsKey(edge.through ?? []);
}

/** `chainKey` for the steps of a chain, an edge's own or those of a call written as an argument. */
function stepsKey(through: readonly ChainStep[]): string {
  const called = (argument: StepArgument): string =>
    argument.called === undefined ? '' : `#${argument.called.resolution}${argument.called.inStaticMethod === true ? '$' : ''}[${stepsKey(argument.called.through)}]`;
  const written = (argument: StepArgument | null): string =>
    argument === null ? '' : `${argument.constructed === true ? 'new ' : ''}${argument.name}@${String(argument.importModule)}${called(argument)}`;
  return through
    .map((step) => `${step.member}${step.called === true ? `(${(step.args ?? []).map(written).join(',')})` : ''}${step.awaited === true ? '!' : ''}`)
    .join('.');
}

/**
 * What a probe answers for a member declared `this`: the walk stays on the
 * row it was asking about, which may be below the one that declares the
 * member. No row has this id. The members of a union that all answer it agree.
 */
const SELF = -1;

/**
 * What a probe answers for a call that returns what the class written as one
 * of its arguments constructs: the position of that argument, as a number no
 * row and no other answer has. The members of a union that all say the same
 * position agree.
 */
const argumentAnswer = (position: number): number => -2 - position;
const positionAnswered = (answer: number): number | null => (answer <= -2 && answer > GIVEN_ANSWERS ? -2 - answer : null);

/**
 * What a probe answers for a call that returns the value given as one of its
 * arguments, as it is: `GIVEN_ANSWERS` less the position. No call has so many
 * arguments that the answer for a class given reaches this far down, and the
 * answers for a `CarriedArgument` start further down still.
 */
const GIVEN_ANSWERS = -500_000;
const givenAnswer = (position: number): number => GIVEN_ANSWERS - position;
const givenPositionAnswered = (answer: number): number | null => (answer <= GIVEN_ANSWERS && answer > CARRIED_ANSWERS ? GIVEN_ANSWERS - answer : null);

/**
 * A call that returns what the value given as one of its arguments carries:
 * the parameter there is declared with the generic type `typeId`, and what
 * the call returns is that type's type argument at `typeArgument`.
 */
interface CarriedArgument {
  readonly position: number;
  readonly typeId: number;
  readonly typeArgument: number;
}

/**
 * Where the answers for a `CarriedArgument` start, going down: the one at
 * index `i` of the list a probe was given is answered `CARRIED_ANSWERS - i`.
 * No position is this large. Two rows that say the same three things get the
 * same answer, so the members of a union that all say them agree.
 */
const CARRIED_ANSWERS = -1_000_000;

function carriedAnswer(known: CarriedArgument[], carried: CarriedArgument): number {
  const at = known.findIndex((each) => each.position === carried.position && each.typeId === carried.typeId && each.typeArgument === carried.typeArgument);
  if (at !== -1) return CARRIED_ANSWERS - at;
  known.push(carried);
  return CARRIED_ANSWERS - (known.length - 1);
}

/**
 * Where the answers for a member typed with an intersection start, going
 * down: the parts at index `i` of the list a probe was given are answered
 * `PARTS_ANSWERS - i`. Two rows that say the same parts in the same order get
 * the same answer, so the members of a union that all say them agree.
 */
const PARTS_ANSWERS = -2_000_000;

function partsAnswer(known: (readonly number[])[], parts: readonly number[]): number {
  const at = known.findIndex((each) => each.length === parts.length && each.every((id, i) => id === parts[i]));
  if (at !== -1) return PARTS_ANSWERS - at;
  known.push(parts);
  return PARTS_ANSWERS - (known.length - 1);
}

/**
 * The stored type of `step` on a row: what the rows of its name in its file
 * say the member is. `'stop'` when they say two things, when the type is
 * inside a promise the step does not await, and when the row declares the
 * member with no stored type, which is the nearest declaration all the same.
 */
function memberTypeProbe(db: Db, step: ChainStep, side: MemberSide, carried: CarriedArgument[], several: (readonly number[])[]): Probe {
  return async (row) => {
    const stored = await onceParentsAreIn(db, `member type ${String(row.file_id)} ${side} ${String(step.called === true)} ${step.member} ${row.name}`, () => db
        .selectFrom('member_types as m')
        .innerJoin('symbols as o', 'o.id', 'm.owner_id')
        .select(['m.owner_id', 'm.part', 'm.type_id', 'm.awaited', 'm.is_self', 'm.argument', 'm.type_argument'])
        .where('o.file_id', '=', row.file_id)
        .where('o.name', '=', row.name)
        .where('m.member', '=', step.member)
        .where('m.is_static', '=', side === 'static' ? 1 : 0)
        .where('m.is_call', '=', step.called === true ? 1 : 0)
        .orderBy('m.owner_id')
        .orderBy('m.part')
        .execute());
    // What each row of the name says, its parts in the order written.
    const saidBy = new Map<number, typeof stored>();
    for (const each of stored) saidBy.set(each.owner_id, [...(saidBy.get(each.owner_id) ?? []), each]);
    const said = [...saidBy.values()];
    const [typed] = said;
    const only = typed?.[0];
    if (typed !== undefined && only !== undefined) {
      const text = (rows: typeof stored): string => rows.map((each) => [each.type_id, each.awaited, each.is_self, each.argument, each.type_argument].join(' ')).join('\n');
      if (said.some((rows) => text(rows) !== text(typed)) || (only.awaited === 1 && step.awaited !== true)) return 'stop';
      if (typed.length > 1) return partsAnswer(several, typed.map((each) => each.type_id));
      if (only.argument !== null) {
        if (only.type_argument === null && only.is_self === 1) return givenAnswer(only.argument);
        return only.type_argument === null ? argumentAnswer(only.argument) : carriedAnswer(carried, { position: only.argument, typeId: only.type_id, typeArgument: only.type_argument });
      }
      return only.is_self === 1 ? SELF : only.type_id;
    }
    const declares =
      (await declaresField(db, row.file_id, row.name, side, step.member)) ||
      (await resolveSameFileScoped(db, row.file_id, `${row.name}.${step.member}`, side)) !== null;
    return declares ? 'stop' : null;
  };
}

/**
 * The target of a call through a chain (`a.b.c.m()`): the receiver is placed
 * as its rule places it, each member of `through` is read by the type stored
 * for it on the row reached so far or on the nearest row above that declares
 * it, and the method is looked for on the last row as on any receiver's type.
 * One row, or every member's when the chain ends on a union alias whose
 * members declare the member separately (L8-F2). Null, and so no edge, as soon
 * as a member has no stored type, and when any union member lacks the method.
 *
 * Every row read on the way goes into `reads`, found or not: the answer
 * depends on each of them, and they belong to other files.
 */
async function resolveThroughTargets(
  db: Db,
  fromFileId: number,
  imports: ImportIndexLoader,
  edge: EdgeRecord,
  through: readonly ChainStep[],
  reads: Map<number, number>,
): Promise<readonly number[] | null> {
  const parts = await valueThroughChain(db, fromFileId, imports, edge, through, reads);
  if (parts === null) return null;
  const member = edge.toName.slice(edge.toName.indexOf('.'));
  const probe = methodProbe(db, member, 'instance');
  for (const row of parts) {
    reads.set(row.id, row.file_id);
    const found = (await probe(row)) ?? (await firstAbove(db, row, 'instance', probe, new Set(), reads));
    // One declaration: the ordinary answer, and one row.
    if (typeof found === 'number') return [found];
    // Nothing above it declares the member, or the members of a union do not
    // agree. The row itself may be the union alias whose members declare it
    // separately (L8-F2): then every member's declaration is the answer.
    if (found === null) continue;
    if (row.kind !== ALIAS_KIND) return null;
    const several = await everyMemberAbove(db, row, member, new Set());
    // Two members may lead to one declaration (a shared base): one row.
    return several === null ? null : [...new Set(several)];
  }
  return null;
}

/** The one row of a walk, and none when it found no row or more than one. */
function singleTarget(targets: readonly number[] | null): number | null {
  return targets !== null && targets.length === 1 ? targets[0] ?? null : null;
}

/** What a chain starts at: the part of an edge that says so, and of a call written as an argument. */
type ChainRoot = Pick<EdgeRecord, 'toName' | 'resolution' | 'importModule' | 'inStaticMethod' | 'receiverAwaited'>;

/**
 * The value the members `through` lead to from the class `edge.toName`
 * begins with, as the parts of it that have a row, in the order written.
 * Null when a member on the way has no stored type.
 */
async function valueThroughChain(
  db: Db,
  fromFileId: number,
  imports: ImportIndexLoader,
  edge: ChainRoot,
  through: readonly ChainStep[],
  reads: Map<number, number>,
): Promise<readonly WalkRow[] | null> {
  const placeImport = importPlacerFor(imports, edge.importModule);
  const dot = edge.toName.indexOf('.');
  // What a function returns is a value: its members are an instance's.
  const startsAtACall = edge.resolution === 'return_type';
  const rootSide = startsAtACall ? 'instance' : memberSideOf(edge);
  if (rootSide === null || dot === -1) return null;
  const className = edge.toName.slice(0, dot);
  const rowOf = (id: number | null): Promise<WalkRow | undefined> =>
    id === null ? Promise.resolve(undefined) : symbolOf(db, id);
  /** What the parts of a value answer: the first of them, in the order written, that says anything. */
  const ask = async (rows: readonly WalkRow[], onSide: MemberSide, probe: Probe): Promise<number | 'stop' | null> => {
    for (const row of rows) {
      reads.set(row.id, row.file_id);
      const answer = (await probe(row)) ?? (await firstAbove(db, row, onSide, probe, new Set(), reads));
      if (answer !== null) return answer;
    }
    return null;
  };

  let current = await rowOf(
    edge.resolution === 'this_method'
      ? await resolveSameFileScoped(db, fromFileId, className)
      : await resolveQualifiedNameScoped(db, fromFileId, placeImport, className),
  );
  let side = rootSide;
  // `X.a` where `X` is the name of no value with a row: a constant the
  // module exports, and then its members are those of what it is declared as.
  const constant = edge.resolution === 'static_method' && !(current !== undefined && VALUE_KINDS.has(current.kind))
    ? await rowOf(await constantTypeOf(db, placeImport, className))
    : undefined;
  if (constant !== undefined) {
    current = constant;
    side = 'instance';
  } else {
    // A call with no chain comes here only for a constant, and for a receiver
    // that is awaited, whose type is asked for its `then`.
    if (through.length === 0 && edge.receiverAwaited !== true) return null;
    // As for a call with no chain: a type alias is read for a receiver declared
    // with it, and is not the value that `X.a`, `new X()` and `this` name.
    const isDeclaredType = edge.resolution === 'field_type' || edge.resolution === 'parameter_type';
    if (current?.kind === ALIAS_KIND && (rootSide === 'static' || !isDeclaredType)) return null;
    // Only a function has a stored return, and only the call of one asks for it.
    if (startsAtACall !== (current?.kind === 'function')) return null;
  }

  // A value typed with an intersection is every part of it, in the order written.
  let parts: readonly WalkRow[] = current === undefined ? [] : [current];
  for (const step of through) {
    if (parts.length === 0) return null;
    const carried: CarriedArgument[] = [];
    const several: (readonly number[])[] = [];
    const typed: number | 'stop' | null = await ask(parts, side, memberTypeProbe(db, step, side, carried, several));
    const partIds = typeof typed === 'number' ? several[PARTS_ANSWERS - typed] : undefined;
    let next: WalkRow | undefined;
    let returned: readonly WalkRow[] | undefined;
    const taken = typeof typed === 'number' ? carried[CARRIED_ANSWERS - typed] : undefined;
    const position = typeof typed === 'number' && taken === undefined ? positionAnswered(typed) : null;
    const givenAt = typeof typed === 'number' && taken === undefined ? givenPositionAnswered(typed) : null;
    if (taken !== undefined) {
      // The constant the caller wrote there, by the caller's own evidence,
      // made by a function that returns the generic type the parameter is
      // declared with, at the same type argument.
      const given = step.args?.[taken.position] ?? null;
      const constant = given === null || given.constructed === true || given.called !== undefined ? null : await madeConstantOf(db, fromFileId, importPlacerFor(imports, given.importModule), given);
      const maker = constant === null ? undefined : await rowOf(constant.maker_id);
      if (maker !== undefined) reads.set(maker.id, maker.file_id);
      next = constant !== null && maker !== undefined && (await returnsCarrying(db, maker, taken)) ? await rowOf(constant.type_id) : undefined;
    } else if (position !== null) {
      // The class the caller wrote there, by the caller's own evidence. A
      // function, an interface or a constant of the name constructs nothing
      // that is stored.
      const given = step.args?.[position] ?? null;
      const row = given === null || given.constructed === true || given.called !== undefined ? undefined : await rowOf(await resolveQualifiedNameScoped(db, fromFileId, importPlacerFor(imports, given.importModule), given.name));
      next = row?.kind === 'class' ? row : undefined;
    } else if (givenAt !== null) {
      // The value the caller wrote there is what the call returns. `new X(…)`
      // says by the caller's own evidence which class it is of, and a call
      // is of what its own chain leads to.
      const given = step.args?.[givenAt] ?? null;
      if (given?.called !== undefined) {
        returned = (await valueThroughChain(db, fromFileId, imports, { ...given.called, toName: `${given.name}.`, ...(given.importModule === undefined ? {} : { importModule: given.importModule }) }, given.called.through, reads)) ?? [];
      } else {
        const row = given?.constructed !== true ? undefined : await rowOf(await resolveQualifiedNameScoped(db, fromFileId, importPlacerFor(imports, given.importModule), given.name));
        next = row?.kind === 'class' ? row : undefined;
      }
    } else if (typed !== SELF) next = typeof typed === 'number' ? await rowOf(typed) : undefined;
    if (returned !== undefined) parts = returned;
    else if (partIds !== undefined) {
      const rows = await Promise.all(partIds.map((id) => rowOf(id)));
      parts = rows.every((row): row is WalkRow => row !== undefined) ? rows : [];
    } else if (typed !== SELF) parts = next === undefined ? [] : [next];
    side = 'instance';
    // Awaiting a value that has a `then` gives what the `then` says, which
    // nothing stored names. A parent with no row may declare one.
    if (step.awaited === true && parts.length > 0 && typed !== 'stop' && typed !== null) {
      if ((await ask(parts, 'instance', methodProbe(db, '.then', 'instance'))) !== null) return null;
    }
  }
  // The call is written on the awaited value (`(await a.b).m()`, `(await x).m()`):
  // the same question, whatever step the value ended at.
  if (edge.receiverAwaited === true && parts.length > 0 && (await ask(parts, side, methodProbe(db, '.then', side))) !== null) return null;
  return parts.length === 0 ? null : parts;
}

/**
 * Whether the receiver of a call on `new X()` is a class: `toName` is
 * `X.member`, and `X` is placed as the value it is. An interface or a type
 * alias of the name is not what `new X()` makes; the value is then something
 * with no row, a constant set to another class or a declared variable (D206;
 * 0 of 80,892 `new X()` in vscode make the interface of the name, s46). No
 * read is recorded: the `new X()` is in the calling file, and its own edge
 * leads back to the row.
 */
async function constructsAClass(db: Db, fromFileId: number, placeImport: ImportPlacer, toName: string): Promise<boolean> {
  const dot = toName.indexOf('.');
  const placed = dot === -1 ? null : await resolveQualifiedNameScoped(db, fromFileId, placeImport, toName.slice(0, dot), null, 'value');
  const row = placed === null ? undefined : await symbolOf(db, placed);
  return row !== undefined && CONSTRUCTED_KINDS.includes(row.kind);
}

/**
 * `f()` where `f` is a constant set to a method bound to the value it was
 * read from: the method of that name on the type stored for the constant
 * (`bound_constants`), or on the nearest type above it that declares it, as
 * for a call on any value of the type. Null for any other call, and when a
 * field of the name is nearer than a method.
 */
async function resolveBoundConstant(db: Db, fromFileId: number, placeImport: ImportPlacer, edge: EdgeRecord, reads: Map<number, number>): Promise<number | null> {
  if (edge.resolution !== 'import' && edge.resolution !== 'same_file') return null;
  const bound = await constantOfTheName(db, fromFileId, placeImport, { name: edge.toName, importModule: edge.resolution === 'import' ? edge.importModule : null }, (fileIds, exportedOnly) =>
    db
      .selectFrom('bound_constants')
      .select(['file_id', 'type_id', 'member'])
      .where('file_id', 'in', fileIds)
      .where('name', '=', edge.toName)
      .$if(exportedOnly, (qb) => qb.where('is_exported', '=', 1))
      .execute(),
  );
  const type = bound === null ? undefined : await symbolOf(db, bound.type_id);
  if (bound === null || type === undefined) return null;
  reads.set(type.id, type.file_id);
  return methodOn(db, type, bound.member, reads);
}

/** The method `member` of `type`, or of the nearest type above it that declares it. Null when a field of the name is nearer. */
async function methodOn(db: Db, type: WalkRow, member: string, reads?: Map<number, number>): Promise<number | null> {
  const probe = methodProbe(db, `.${member}`, 'instance');
  const found = (await probe(type)) ?? (await firstAbove(db, type, 'instance', probe, new Set(), reads));
  return typeof found === 'number' ? found : null;
}

/** A constant set to a method bound to its value, and the row that calls of the constant are recorded under. */
export interface BoundConstantTarget {
  readonly constant_file_path: string;
  readonly method_id: number;
}

/**
 * The constants called `name` that are bound to a method, each with that
 * method's row, found as {@link resolveBoundConstant} finds it for a call.
 */
export async function methodsBehindConstants(db: Db, name: string): Promise<BoundConstantTarget[]> {
  const constants = await db
    .selectFrom('bound_constants as c')
    .innerJoin('files as f', 'f.id', 'c.file_id')
    .select(['f.path', 'c.type_id', 'c.member'])
    .where('c.name', '=', name)
    .orderBy('f.path')
    .execute();
  const targets: BoundConstantTarget[] = [];
  for (const constant of constants) {
    const type = await symbolOf(db, constant.type_id);
    const method = type === undefined ? null : await methodOn(db, type, constant.member);
    if (method !== null) targets.push({ constant_file_path: constant.path, method_id: method });
  }
  return targets;
}

/**
 * The kinds of generic type a type argument is read through. The compiler
 * infers a type parameter from the type argument of an interface or a class
 * whatever the type holds. Through an alias it infers from what the alias
 * stands for, which may not mention the parameter (the call then returns the
 * parameter's default or constraint) or may give a type no row has (`keyof T`):
 * D195.
 */
const KINDS_THAT_CARRY: readonly string[] = ['class', 'interface'];

/**
 * Whether what calling the function `maker` returns is stored as the generic
 * type of `taken`, an interface or a class, carrying its type argument at the
 * same place.
 */
async function returnsCarrying(db: Db, maker: WalkRow, taken: CarriedArgument): Promise<boolean> {
  const stored = await db
    .selectFrom('member_types as m')
    .innerJoin('symbols as o', 'o.id', 'm.owner_id')
    .innerJoin('symbols as t', 't.id', 'm.type_id')
    .select(['m.type_id', 'm.argument', 'm.type_argument', 't.kind'])
    .distinct()
    .where('o.file_id', '=', maker.file_id)
    .where('o.name', '=', maker.name)
    .where('m.member', '=', RETURNED)
    .where('m.is_static', '=', 0)
    .where('m.is_call', '=', 1)
    .execute();
  const [only, ...others] = stored;
  // With an argument stored, the row is about a parameter and not about what the function returns.
  return only !== undefined && others.length === 0 && only.argument === null && only.type_id === taken.typeId && only.type_argument === taken.typeArgument && KINDS_THAT_CARRY.includes(only.kind);
}

/**
 * The constant a call was given, as `made_constants` holds it: for a name the
 * file does not import, the file's own; for a name it imports, the one the
 * module's file exports, and otherwise the one of the single file behind its
 * `export *` rows that exports anything of the name. Null when there is
 * none, when the module's file exports something else under the name (a
 * value with a row, a re-export by name, which is not followed, or a
 * constant that was not made this way), and when two files behind the stars
 * have the name.
 *
 * A type of the constant's name in its file (`interface IX` beside
 * `const IX`) is not something else under the name: the name is then both,
 * and a call is given the value.
 */
function madeConstantOf(db: Db, fromFileId: number, placeImport: ImportPlacer, given: StepArgument): Promise<{ maker_id: number; type_id: number } | null> {
  return constantOfTheName(db, fromFileId, placeImport, given, (fileIds, exportedOnly) =>
    db
      .selectFrom('made_constants')
      .select(['file_id', 'maker_id', 'type_id'])
      .where('file_id', 'in', fileIds)
      .where('name', '=', given.name)
      .$if(exportedOnly, (qb) => qb.where('is_exported', '=', 1))
      .execute(),
  );
}

/**
 * The row one of the tables of constants holds for a name, read where the
 * name is from, as `madeConstantOf` says. `storedIn` gives the table's rows
 * of the name in the files asked about, the exported ones alone when told so.
 */
async function constantOfTheName<Row extends { readonly file_id: number }>(
  db: Db,
  fromFileId: number,
  placeImport: ImportPlacer,
  given: { readonly name: string; readonly importModule?: string | null },
  storedIn: (fileIds: readonly number[], exportedOnly: boolean) => Promise<Row[]>,
): Promise<Row | null> {
  if (given.importModule === null || given.importModule === undefined) return (await storedIn([fromFileId], false))[0] ?? null;
  const lookup = await placeImport(given.name);
  if (lookup === null || lookup.resolvedPath === null) return null;
  const file = await db.selectFrom('files').select('id').where('path', '=', lookup.resolvedPath).executeTakeFirst();
  if (file === undefined) return null;
  const [own] = await storedIn([file.id], true);
  if (own !== undefined) return own;
  /** The files among `fileIds` that export a value under the name which is no constant of the table. */
  const exportingAnother = async (fileIds: readonly number[]): Promise<Set<number>> => {
    const found = new Set<number>();
    for (const batch of chunkValuesForSqlite(fileIds, 1, NAME_LOOKUP_PARAMS)) {
      const declared = await db
        .selectFrom('symbols')
        .select('file_id')
        .where('file_id', 'in', batch)
        .where('name', '=', given.name)
        .where((eb) => eb.or([eb('is_exported', '=', 1), eb('kind', '=', 'export')]))
        .execute();
      for (const row of declared) found.add(row.file_id);
      const constants = await db.selectFrom('constant_types').select('file_id').where('file_id', 'in', batch).where('name', '=', given.name).execute();
      for (const row of constants) found.add(row.file_id);
    }
    return found;
  };
  if ((await exportingAnother([file.id])).size > 0) return null;
  const behindStars = await filesBehindStars(db, file.id);
  const behind = behindStars.map((row) => row.file_id);
  const stored: Row[] = [];
  for (const batch of chunkValuesForSqlite(behind, 1, NAME_LOOKUP_PARAMS)) stored.push(...(await storedIn(batch, true)));
  const others = await exportingAnother(behind);
  for (const each of stored) others.delete(each.file_id);
  const shadowed = await shadowedExporters(db, behindStars, [...others, ...stored.map((row) => row.file_id)]);
  const beside = [...others].filter((id) => !shadowed.has(id));
  const [only, ...more] = stored.filter((row) => !shadowed.has(row.file_id));
  return only === undefined || more.length > 0 || beside.length > 0 ? null : only;
}

/**
 * What a statement that looks a name up among the files behind a module's stars
 * binds beside the file ids: the name, and at most two more for how it is
 * exported. A batch sized to the ceiling alone is one statement too large by
 * these (D195, and `chunkValuesForSqlite`).
 */
const NAME_LOOKUP_PARAMS = 3;

/** A file the stars behind a module reach, and how many `export *` hops away it is. */
interface StarReach {
  readonly file_id: number;
  readonly depth: number;
}

/**
 * The files `fileId` reaches through `export *`, each with the fewest hops that
 * reach it. `fileId` is not among them unless a star leads back.
 */
async function filesBehindStars(db: Db, fileId: number): Promise<StarReach[]> {
  const rows = await db
    .withRecursive('re_export_chain(file_id, depth)', (qb) =>
      qb
        .selectFrom('re_export_files')
        .select(['to_file_id as file_id', sql<number>`1`.as('depth')])
        .where('from_file_id', '=', fileId)
        .union(
          qb
            .selectFrom('re_export_files as rf')
            .innerJoin('re_export_chain', 're_export_chain.file_id', 'rf.from_file_id')
            .select(['rf.to_file_id as file_id', sql<number>`re_export_chain.depth + 1`.as('depth')])
            // The depth column makes each row of a cycle distinct, where a bare
            // file id deduplicated it away; the bound is what ends the walk now.
            .where('re_export_chain.depth', '<', MAX_STAR_DEPTH),
        ),
    )
    .selectFrom('re_export_chain')
    .select(['file_id', sql<number>`min(depth)`.as('depth')])
    .groupBy('file_id')
    .execute();
  return rows;
}

/**
 * The exporters whose export the module cannot see, because another exporter on
 * the way to them supplies the name first. A file's own export of a name shadows
 * what its own stars bring (D242), so a name supplied behind it is not the name
 * the importer sees, and it must not count against the one that is (D268).
 *
 * Reachability, not depth. Comparing each exporter's fewest hops from the module
 * treats two branches as one ordered series, so a file two hops down one barrel
 * read as shadowed by anything one hop down a *sibling* barrel — and the edge
 * pointed at the sibling's declaration, which no shadowing rule reaches (D296).
 * Only a path from the exporter to the deeper file is a shadow, and an ancestor
 * always has fewer hops, so the shallower files are the only ones worth asking.
 */
async function shadowedExporters(
  db: Db,
  reach: readonly StarReach[],
  exporters: Iterable<number>,
): Promise<Set<number>> {
  const depthOf = new Map(reach.map((row) => [row.file_id, row.depth]));
  const candidates = [...exporters];
  const reachOf = new Map<number, Set<number>>();
  const filesBehind = async (fileId: number): Promise<Set<number>> => {
    const held = reachOf.get(fileId);
    if (held !== undefined) return held;
    const rows = await filesBehindStars(db, fileId);
    const found = new Set(rows.map((row) => row.file_id));
    reachOf.set(fileId, found);
    return found;
  };

  const shadowed = new Set<number>();
  for (const candidate of candidates) {
    const depth = depthOf.get(candidate) ?? Infinity;
    for (const earlier of candidates) {
      if (earlier === candidate) continue;
      if ((depthOf.get(earlier) ?? Infinity) >= depth) continue;
      if ((await filesBehind(earlier)).has(candidate)) {
        shadowed.add(candidate);
        break;
      }
    }
  }
  return shadowed;
}

/** The `kind` of a type alias's row. */
const ALIAS_KIND = 'type';

/** The kinds of row that are a value a name can stand for, which a constant of the name then is not. */
const VALUE_KINDS: ReadonlySet<string> = new Set(['class', 'function']);

/**
 * The row of the type the constant `name` is declared with, for a name the
 * file imports: from the module's own file when it exports the constant, and
 * otherwise from the one file behind its `export *` rows that exports
 * anything of the name. Null when the file imports no such name, when the
 * module's file exports something else under it (a declaration, a re-export
 * by name, which is not followed, or anything that says no one type, which
 * `constant_types` holds with no type), and when two files behind the stars
 * export it with neither on the way to the other (D296) — their exports are both
 * in the module's namespace and nothing chooses between them.
 *
 * A constant of the importing file itself is not looked for: the extractor
 * reads it where it is declared.
 */
async function constantTypeOf(db: Db, placeImport: ImportPlacer, name: string): Promise<number | null> {
  const lookup = await placeImport(name);
  if (lookup === null || lookup.resolvedPath === null) return null;
  const file = await db.selectFrom('files').select('id').where('path', '=', lookup.resolvedPath).executeTakeFirst();
  if (file === undefined) return null;
  const exportersOf = async (fileIds: readonly number[]): Promise<Map<number, number | null>> => {
    const found = new Map<number, number | null>();
    for (const batch of chunkValuesForSqlite(fileIds, 1, NAME_LOOKUP_PARAMS)) {
      const declared = await db
        .selectFrom('symbols')
        .select('file_id')
        .where('file_id', 'in', batch)
        .where('name', '=', name)
        .where((eb) => eb.or([eb('is_exported', '=', 1), eb('kind', '=', 'export')]))
        .execute();
      for (const row of declared) found.set(row.file_id, null);
      const constants = await db.selectFrom('constant_types').select(['file_id', 'type_id']).where('file_id', 'in', batch).where('name', '=', name).execute();
      for (const row of constants) if (!found.has(row.file_id)) found.set(row.file_id, row.type_id);
    }
    return found;
  };
  const own = await exportersOf([file.id]);
  if (own.size > 0) return own.get(file.id) ?? null;
  const behindStars = await filesBehindStars(db, file.id);
  const found = await exportersOf(behindStars.map((row) => row.file_id));
  // Same shadowing rule as `constantOfTheName` above: a file behind one that has
  // the name does not make it two types (D268, D242), and one on a sibling branch
  // is not behind it at all (D296).
  const shadowed = await shadowedExporters(db, behindStars, found.keys());
  const [only, ...others] = [...found].filter(([id]) => !shadowed.has(id));
  return only === undefined || others.length > 0 ? null : only[1];
}

/** The symbol with this id. */
function symbolOf(db: Db, id: number): Promise<{ readonly id: number; readonly name: string; readonly file_id: number; readonly kind: string } | undefined> {
  return once(db, `symbol ${String(id)}`, () =>
    db.selectFrom('symbols').select(['id', 'name', 'file_id', 'kind']).where('id', '=', id).executeTakeFirst());
}

/**
 * Whether a row called `name` in the file lists `field` among its fields of
 * that side, or has a field there that nobody could name (`UNNAMED_MEMBERS`),
 * which may be this one.
 */
async function declaresField(db: Db, fileId: number, name: string, side: MemberSide, field: string): Promise<boolean> {
  const rows = await once(db, `fields ${String(fileId)} ${name}`, () =>
    db.selectFrom('symbols').select('fields').where('file_id', '=', fileId).where('name', '=', name).execute());
  return rows.some((row) => {
    const names = fieldNamesOf(row.fields)[side];
    return names.includes(field) || names.includes(UNNAMED_MEMBERS);
  });
}

/** A row's static flag, with a row written before the column existed read as not static. */
const IS_STATIC = sql<number>`COALESCE(is_static, 0)`;

/**
 * The call target must be declared in exactly `fromFileId` — the file
 * itself is the evidence, no lookup needed to establish it. Shared by
 * `same_file` (bare name) and F4's `this_method` (qualified
 * `ClassName.methodName` name) — both resolve identically once the toName
 * is fixed, since the enclosing class is always declared in the same file
 * as the `this`-call site that names it.
 */
async function resolveSameFileScoped(
  db: Db,
  fromFileId: number,
  toName: string,
  side: MemberSide | null = null,
  meaning: Meaning = 'value',
): Promise<number | null> {
  const row = await once(db, `same file ${String(fromFileId)} ${String(side)} ${meaning} ${toName}`, () => db
      .selectFrom('symbols')
      .select('id')
      .where('name', '=', toName)
      .where('file_id', '=', fromFileId)
      .where('kind', '!=', 'export')
      .$if(side !== null, (q) => q.where(IS_STATIC, '=', side === 'static' ? 1 : 0))
      .orderBy(IS_A_TYPE, orderOf(meaning))
      .orderBy('line', 'asc')
      .orderBy('id', 'asc')
      .executeTakeFirst());
  return row?.id ?? null;
}

/**
 * The row of the member `toName` of a class in `fileId`: the one on `line`
 * when the record has a line and a row is on it, and otherwise the row of the
 * name when there is one only (see `fromRowOf`).
 */
async function resolveMemberRow(db: Db, fileId: number, toName: string, line: number | undefined): Promise<number | null> {
  const rows = await once(db, `member rows ${String(fileId)} ${toName}`, () => db
      .selectFrom('symbols')
      .select(['id', 'line'])
      .where('name', '=', toName)
      .where('file_id', '=', fileId)
      .where('kind', '!=', 'export')
      .orderBy('line', 'asc')
      .orderBy('id', 'asc')
      .execute());
  const onLine = line === undefined ? undefined : rows.find((r) => r.line === line);
  if (onLine !== undefined) return onLine.id;
  return rows.length === 1 || line === undefined ? (rows[0]?.id ?? null) : null;
}

/**
 * What a use of a name means. A file can declare a name twice, once as a type
 * (an interface, a type alias) and once as a value (a class, a function): a
 * call, `new` and a class's `extends` mean the value, `implements` and a
 * parameter's type the type.
 *
 * The other row is taken when the one meant is not there. A value that is not
 * a function or a class has no row (`export const X = lazy(...)` beside
 * `export type X`), and the row of the name is then the type's: 27 call edges
 * on n8n are of this kind. The compiler's target for each is the constant, of
 * the same file and name (adr/proposals/resolver-shapes, D121).
 */
export type Meaning = 'value' | 'type';

/** 1 on a row that is a type and not a value, 0 on any other. */
const IS_A_TYPE = sql<number>`CASE WHEN kind IN ('interface', 'type') THEN 1 ELSE 0 END`;

/** The order of `IS_A_TYPE` that puts the rows of `meaning` first. */
function orderOf(meaning: Meaning): 'asc' | 'desc' {
  return meaning === 'type' ? 'desc' : 'asc';
}

/**
 * The row of `meaning` among those that share a file and a name with `id`, or
 * `id` when it is one already or there is no other. A marker's edge is placed
 * once, by the value, and an `implements` that comes through it means the type.
 */
async function rowOfMeaning(db: Db, id: number, meaning: Meaning): Promise<number> {
  const row = await symbolOf(db, id);
  if (row === undefined) return id;
  const meant = await once(db, `meant ${String(id)} ${meaning}`, () => db
      .selectFrom('symbols')
      .select('id')
      .where('file_id', '=', row.file_id)
      .where('name', '=', row.name)
      .where('kind', '!=', 'export')
      .orderBy(IS_A_TYPE, orderOf(meaning))
      .orderBy(sql<number>`CASE WHEN id = ${id} THEN 0 ELSE 1 END`, 'asc')
      .orderBy('line', 'asc')
      .orderBy('id', 'asc')
      .executeTakeFirst());
  return meant?.id ?? id;
}

/**
 * Resolve a `TypeName.methodName` toName using the receiver type's own file
 * evidence: `typeName` against this file's own imports first, then its
 * same-file declarations, following the re-export chain into a barrel when
 * needed (§10.3.1). Null when NEITHER source names `typeName` at all.
 */
async function resolveQualifiedNameScoped(
  db: Db,
  fromFileId: number,
  placeImport: ImportPlacer,
  toName: string,
  side: MemberSide | null = null,
  meaning: Meaning = 'value',
): Promise<number | null> {
  const dot = toName.indexOf('.');
  const typeName = dot === -1 ? toName : toName.slice(0, dot);

  const lookup = await placeImport(typeName);
  if (lookup !== null) {
    if (lookup.resolvedPath === null) return null; // imported but unresolved — no edge
    return resolveInFileOrReExportChain(db, lookup.resolvedPath, toName, side, meaning);
  }

  const sameFileType = await once(db, `declared in ${String(fromFileId)} ${typeName}`, () => db
      .selectFrom('symbols')
      .select('id')
      .where('name', '=', typeName)
      .where('file_id', '=', fromFileId)
      .where('kind', '!=', 'export')
      .executeTakeFirst());
  if (sameFileType !== undefined) {
    return resolveSameFileScoped(db, fromFileId, toName, side, meaning);
  }

  // Neither an import nor a same-file declaration names `typeName` — e.g. a
  // default/namespace import (not tracked as a named import, see
  // `extractEdges`' `importedNames` collection) or an ambient/global type.
  // No file evidence exists to scope this edge, so there is none (D092).
  return null;
}

/**
 * Look up whether `name` is one of `fromFileId`'s own named imports.
 *
 * Returns `null` when `name` is not imported by this file at all (no
 * evidence). Returns `{ resolvedPath }` when it is — `resolvedPath` is
 * itself `null` for an external or otherwise-unresolvable module, which the
 * caller must treat as "no edge", not "no evidence" (the import statement
 * proves the receiver came from *some* module; that module just isn't ours).
 */
interface FileImportIndex {
  readonly byName: ReadonlyMap<string, string | null>;
  /** The same resolved paths by module specifier, for a record that names its module. */
  readonly byModule: ReadonlyMap<string, string | null>;
}

/**
 * Where one edge record's name is imported from: `{ resolvedPath }` when this
 * file imports it (`null` inside for a module that is not an indexed file),
 * `null` when it does not.
 */
type ImportPlacer = (name: string) => Promise<{ resolvedPath: string | null } | null>;

/**
 * The placer for a record. A record that names its module (`importModule`, set
 * by the extractor) is placed by that import alone, and one that says the name
 * is not imported is placed by none, so a name the file imports under an alias
 * is never mistaken for a declaration of its own, nor the other way (D106). A
 * record with neither is placed by name, the first import that has it.
 */
function importPlacerFor(imports: ImportIndexLoader, importModule: string | null | undefined): ImportPlacer {
  if (importModule === null) return () => Promise.resolve(null);
  return async (name) => {
    const index = await imports();
    if (importModule === undefined) return importResolvedPathFor(index, name);
    const resolvedPath = index.byModule.get(importModule);
    return resolvedPath === undefined ? null : { resolvedPath };
  };
}

/**
 * Deferred, memoised access to one file's import index.
 *
 * Invoking it more than once for the same file issues exactly one query; never
 * invoking it issues none.
 */
type ImportIndexLoader = () => Promise<FileImportIndex>;

/**
 * Every symbol this file imports, mapped to the module's resolved path.
 *
 * `null` values are meaningful and distinct from absence: the name IS imported,
 * from a module that did not resolve to a file we index. Absence means the file
 * does not import the name at all. Callers must keep the two apart — see
 * `importResolvedPathFor`.
 *
 * FIRST WRITE WINS, which preserves the row-scan order this replaced: the old
 * code returned the first `imports` row naming the symbol, and both read rows in
 * `idx_imports_file` order. A later duplicate import of the same name is
 * therefore ignored exactly as before.
 */
async function buildFileImportIndex(db: Db, fromFileId: number): Promise<FileImportIndex> {
  const rows = await db
    .selectFrom('imports')
    .select(['module', 'symbols', 'resolved_path'])
    .where('file_id', '=', fromFileId)
    .execute();

  const index = new Map<string, string | null>();
  const byModule = new Map<string, string | null>();
  for (const row of rows) {
    if (!byModule.has(row.module)) byModule.set(row.module, row.resolved_path);
    let importedSymbols: string[];
    try {
      importedSymbols = JSON.parse(row.symbols) as string[];
    } catch {
      continue; // malformed row — treat as naming nothing
    }
    for (const symbol of importedSymbols) {
      if (!index.has(symbol)) index.set(symbol, row.resolved_path);
    }
  }
  return { byName: index, byModule };
}

function fileImportIndexLoader(db: Db, fromFileId: number): ImportIndexLoader {
  let pending: Promise<FileImportIndex> | null = null;
  return () => (pending ??= buildFileImportIndex(db, fromFileId));
}

function importResolvedPathFor(
  index: FileImportIndex,
  name: string,
): { resolvedPath: string | null } | null {
  const resolvedPath = index.byName.get(name);
  // `undefined` can only mean absent — the map never stores it, only `null`.
  if (resolvedPath === undefined) return null;
  return { resolvedPath };
}

/**
 * Resolve `toName` within `resolvedPath`, following the barrel re-export
 * machinery (§6.3) when the resolved file doesn't declare it directly:
 * a named re-export leaves an `export`-kind marker symbol with a RE_EXPORTS
 * edge to the real declaration; a star re-export (`export * from`) leaves a
 * `re_export_files` row. Both are walked before giving up.
 *
 * `side`, for a `Type.member` name, keeps the lookup to the type's static
 * members or to its instance ones.
 */
export function resolveInFileOrReExportChain(
  db: Db,
  resolvedPath: string,
  toName: string,
  side: 'static' | 'instance' | null = null,
  meaning: Meaning = 'value',
): Promise<number | null> {
  return once(db, `exported ${resolvedPath}\n${toName} ${String(side)} ${meaning}`, () => findInFileOrReExportChain(db, resolvedPath, toName, side, meaning));
}

async function findInFileOrReExportChain(
  db: Db,
  resolvedPath: string,
  toName: string,
  side: 'static' | 'instance' | null,
  meaning: Meaning,
): Promise<number | null> {
  // The import resolver (`src/indexer/import-resolver.ts`) always returns an
  // extension-inclusive path, but prefix matching mirrors the existing
  // precedent (`resolveTypeContext`, `insertReExportFiles`) defensively.
  const targetFile = await db
    .selectFrom('files')
    .select('id')
    .where('path', '>=', resolvedPath)
    .where('path', '<', pathPrefixUpperBound(resolvedPath))
    .orderBy('path', 'asc')
    .executeTakeFirst();
  if (targetFile === undefined) return null;

  // A member (`Type.method`, `Type.constructor`) is exported by nothing: only
  // its type is. So the chain is followed for the type, and the member is then
  // read from the file that declares the type. Looking for the qualified name
  // along the chain found it only where the import named the declaring file,
  // or where every hop was an `export *`.
  const dot = toName.indexOf('.');
  if (dot !== -1) {
    // `ns.f()` on a name the file exports as all of a module is `f` of that
    // module. Only for a call written on the name: a value of a type called
    // `ns` is not the namespace.
    if (side !== 'instance') {
      const namespace = await moduleExportedAs(db, targetFile.id, toName.slice(0, dot));
      if (namespace !== undefined) {
        return namespace.resolvedPath === null
          ? null
          : resolveInFileOrReExportChain(db, namespace.resolvedPath, toName.slice(dot + 1), null, meaning);
      }
    }
    const ownerId = await resolveInFileOrReExportChain(db, resolvedPath, toName.slice(0, dot));
    if (ownerId === null) return null;
    // The member is stored under the name its type was declared with, which a
    // renaming re-export (`export { Column as DslColumn }`) makes differ from
    // the name the import uses (D105).
    const owner = await symbolOf(db, ownerId);
    if (owner === undefined) return null;
    const member = await db
      .selectFrom('symbols')
      .select('id')
      .where('file_id', '=', owner.file_id)
      .where('name', '=', `${owner.name}${toName.slice(dot)}`)
      .where('kind', '!=', 'export')
      .$if(side !== null, (q) => q.where(IS_STATIC, '=', side === 'static' ? 1 : 0))
      .executeTakeFirst();
    return member?.id ?? null;
  }

  // `default` is the name of an export and of no declaration: the row is the
  // one flagged as the file's default export, whatever it is called (D148).
  if (toName === 'default') {
    const defaultExport = await db
      .selectFrom('symbols')
      .select('id')
      .where('file_id', '=', targetFile.id)
      .where('is_default_export', '=', 1)
      .where('kind', '!=', 'export')
      .orderBy(IS_A_TYPE, orderOf(meaning))
      .orderBy('line', 'asc')
      .orderBy('id', 'asc')
      .executeTakeFirst();
    if (defaultExport !== undefined) return defaultExport.id;
  }

  // Only a declaration the file exports is what an import of the name means.
  // A private one of the same name, in a file that gets the name from an
  // `export *`, took every caller of the public one (D120).
  const direct = await db
    .selectFrom('symbols')
    .select(['id', 'is_default_export'])
    .where('name', '=', toName)
    .where('file_id', '=', targetFile.id)
    .where('kind', '!=', 'export')
    .where('is_exported', '=', 1)
    .orderBy('is_default_export', 'asc')
    .orderBy(IS_A_TYPE, orderOf(meaning))
    .orderBy('line', 'asc')
    .orderBy('id', 'asc')
    .executeTakeFirst();
  // The name a default export was declared with is not a name the file
  // exports, and the row does not say whether the declaration is exported by
  // name as well. So such a row is taken only when the file's re-exports do
  // not supply the name (D167; D164 is the same behind a star).
  if (direct !== undefined && direct.is_default_export === 0) return declarationBehindLocalAlias(db, direct.id);

  // Named re-export: a marker symbol (kind 'export') anchors a RE_EXPORTS
  // edge to the real declaration (§10.1).
  const marker = await db
    .selectFrom('symbols')
    .select('id')
    .where('name', '=', toName)
    .where('file_id', '=', targetFile.id)
    .where('kind', '=', 'export')
    .executeTakeFirst();
  // A name the file re-exports by name is that export and nothing else: an
  // `export *` in the same file does not supply it as well. So an unresolved
  // marker ends the search here. Falling through to the star rows would, while
  // the marker's own edge is still to be written, pick up a same-named
  // declaration behind the star and record an edge to the wrong file.
  if (marker !== undefined) {
    const target = await followReExportEdgeChain(db, marker.id);
    return target === null ? null : rowOfMeaning(db, await declarationBehindLocalAlias(db, target), meaning);
  }

  // A name the file exports as something with no row is that, and an
  // `export *` in the same file does not supply it as well (D189).
  const rowless = await filesExportingRowless(db, toName);
  if (rowless.includes(targetFile.id)) return direct === undefined ? null : declarationBehindLocalAlias(db, direct.id);

  // Star re-export: no per-symbol marker exists, only a file-level
  // `re_export_files` row (§10.3). Walk the chain forward to the file that
  // actually declares `toName` — the recursive CTE from MAST_SPEC §6.3.
  const behindStar = await resolveThroughStarChain(db, targetFile.id, toName, meaning, rowless);
  return behindStar !== null || direct === undefined ? behindStar : declarationBehindLocalAlias(db, direct.id);
}

/**
 * The module that file `fileId` exports whole under `name`, or undefined when
 * it exports no namespace of that name. `resolvedPath` is null for a module
 * that is no indexed file.
 *
 * Read from the import rows' `exported_as` and from nothing else. A namespace
 * import of the name that the file does not export says nothing about what
 * `name` is to an importer: the file may get it from an `export *`, or export
 * something else under it.
 */
async function moduleExportedAs(db: Db, fileId: number, name: string): Promise<{ resolvedPath: string | null } | undefined> {
  const rows = await db
    .selectFrom('imports')
    .select(['exported_as', 'resolved_path'])
    .where('file_id', '=', fileId)
    .where('exported_as', 'is not', null)
    .execute();
  for (const row of rows) {
    if (namesExportedAs(row.exported_as).includes(name)) return { resolvedPath: row.resolved_path };
  }
  return undefined;
}

/** Bounded hop count for chained named re-exports (barrel re-exporting a barrel). */
const MAX_RE_EXPORT_HOPS = 5;

/**
 * Bounded star depth for {@link resolveThroughStarChain}. Far deeper than any
 * barrel chain written by hand; it exists to end a cycle of stars.
 */
const MAX_STAR_DEPTH = 32;

/** Follow RE_EXPORTS edges from a marker symbol to the real (non-marker) declaration. */
async function followReExportEdgeChain(db: Db, markerId: number): Promise<number | null> {
  let currentId = markerId;
  for (let hop = 0; hop < MAX_RE_EXPORT_HOPS; hop++) {
    // A file can re-export one name from two files. It is not valid
    // TypeScript, and the marker then has two edges; the one in the lowest
    // path is followed, so the answer does not depend on which was written
    // first (D111, as D094 for two stars).
    const target = await db
      .selectFrom('edges as e')
      .innerJoin('symbols as s', 's.id', 'e.to_id')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select(['s.id', 's.kind'])
      .where('e.from_id', '=', currentId)
      .where('e.edge_type', '=', 'RE_EXPORTS')
      .orderBy('f.path', 'asc')
      .orderBy('s.id', 'asc')
      .executeTakeFirst();
    if (target === undefined) return null;
    if (target.kind !== 'export') return target.id;
    currentId = target.id;
  }
  return null;
}

/**
 * Walk `re_export_files` forward from `startFileId` (a barrel doing
 * `export * from '...'`) to find `toName` in a file the stars reach: declared
 * there, or re-exported there by name. Mirrors the `re_export_chain` recursive
 * CTE documented in MAST_SPEC §6.3.
 *
 * The second case is how package entry points are commonly built — `index.ts`
 * stars `errors/index.ts`, which re-exports each class by name — and looking
 * only for declarations found none of those names (D086).
 *
 * A file's own export of the name shadows the name behind its stars, so only
 * the files the fewest stars away are read. Taken from the whole closure in
 * path order, a declaration further down the stars of a file that declared or
 * re-exported the name itself won whenever its path sorted first (D242).
 */
async function resolveThroughStarChain(
  db: Db,
  startFileId: number,
  toName: string,
  meaning: Meaning,
  rowless: readonly number[],
): Promise<number | null> {
  const candidates = await db
    .withRecursive('re_export_chain(file_id, depth)', (qb) =>
      qb
        .selectFrom('re_export_files')
        .select(['to_file_id as file_id', sql<number>`1`.as('depth')])
        .where('from_file_id', '=', startFileId)
        .union(
          qb
            .selectFrom('re_export_files as rf')
            .innerJoin('re_export_chain', 're_export_chain.file_id', 'rf.from_file_id')
            .select(['rf.to_file_id as file_id', sql<number>`re_export_chain.depth + 1`.as('depth')])
            // Bounds the walk round a cycle of stars, which a depth column
            // would otherwise follow for ever.
            .where('re_export_chain.depth', '<', MAX_STAR_DEPTH),
        ),
    )
    .selectFrom('symbols as s')
    .innerJoin('re_export_chain as rec', 'rec.file_id', 's.file_id')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['s.id', 's.kind', 's.is_default_export', sql<number>`min(rec.depth)`.as('depth')])
    .where('s.name', '=', toName)
    // An `export *` passes on what the file exports and nothing else (D120).
    .where('s.is_exported', '=', 1)
    .groupBy('s.id')
    // An `export *` does not pass on a default export, and the row does not say
    // whether its declaration is exported by name as well. So a row that is a
    // default export is taken only when no other file has the name (D164).
    .orderBy('s.is_default_export', 'asc')
    .orderBy('depth', 'asc')
    // By path, not by file id: when two files behind the stars have the name,
    // the one chosen must not depend on which was written last. A re-written
    // file gets a new id, so id order made an edit to one of them move every
    // importer's edge to the other (D094).
    .orderBy('f.path', 'asc')
    .orderBy(sql<number>`CASE WHEN s.kind IN ('interface', 'type') THEN 1 ELSE 0 END`, orderOf(meaning))
    .orderBy('s.line', 'asc')
    .orderBy('s.id', 'asc')
    .execute();

  if (candidates.length === 0) return null;
  const [first] = candidates;
  // The length check above has returned, but a destructuring read does not
  // carry that to the type system, and the rowless walk below needs the depth.
  if (first === undefined) return null;
  // A file behind the stars that exports the name as something with no row
  // either stands in front of the candidates or makes the name two things,
  // and it is none of them in both cases (D189). Only a rowless file no further
  // away than the nearest candidate can do either: one deeper than it lies
  // behind a file that already supplies the name, and that file's own export
  // shadows it (D242, whose rule this arm was missing — D253).
  if (rowless.length > 0) {
    const behind = await db
      .withRecursive('re_export_chain(file_id, depth)', (qb) =>
        qb
          .selectFrom('re_export_files')
          .select(['to_file_id as file_id', sql<number>`1`.as('depth')])
          .where('from_file_id', '=', startFileId)
          .union(
            qb
              .selectFrom('re_export_files as rf')
              .innerJoin('re_export_chain', 're_export_chain.file_id', 'rf.from_file_id')
              .select(['rf.to_file_id as file_id', sql<number>`re_export_chain.depth + 1`.as('depth')])
              // The depth column makes each row of a cycle distinct, where a
              // bare file id deduplicated it away; the bound is what ends the
              // walk now.
              .where('re_export_chain.depth', '<', MAX_STAR_DEPTH),
          ),
      )
      .selectFrom('re_export_chain')
      .select('file_id')
      .where('file_id', 'in', rowless)
      .where('depth', '<=', first.depth)
      .executeTakeFirst();
    if (behind !== undefined) return null;
  }

  const nearest = candidates.filter((c) => c.depth === first?.depth && c.is_default_export === first.is_default_export);
  const declared = nearest.find((c) => c.kind !== 'export');
  if (declared !== undefined) return declarationBehindLocalAlias(db, declared.id);

  // A marker that leads nowhere still shadows what lies deeper, as an
  // unresolved marker in the imported file itself does (above).
  for (const marker of nearest) {
    const target = await followReExportEdgeChain(db, marker.id);
    if (target !== null) return rowOfMeaning(db, await declarationBehindLocalAlias(db, target), meaning);
  }
  return null;
}

/**
 * The declaration that the row `symbolId` is another name for, or `symbolId`
 * when it is a declaration itself.
 *
 * `export { a as b }` gives the file a row `b` beside `a`, of `a`'s kind and on
 * `a`'s line (§10.1), so that the exported name can be found. An import of `b`
 * means `a`: placed on `b`, the edge was on a row nothing else points at, and
 * `a` had no callers (D124). The `reexport_aliases` row says which name `b`
 * stands for; the line says which row of that name, when there are two (D121).
 * A re-export from another file has a marker and is not read here.
 */
export async function declarationBehindLocalAlias(db: Db, symbolId: number): Promise<number> {
  const declaration = await db
    .selectFrom('symbols as alias')
    .innerJoin('reexport_aliases as ra', (join) =>
      join.onRef('ra.file_id', '=', 'alias.file_id').onRef('ra.exported_name', '=', 'alias.name'),
    )
    .innerJoin('symbols as d', (join) =>
      join
        .onRef('d.file_id', '=', 'alias.file_id')
        .onRef('d.name', '=', 'ra.source_name')
        .onRef('d.line', '=', 'alias.line')
        .onRef('d.kind', '=', 'alias.kind'),
    )
    .select('d.id')
    .where('alias.id', '=', symbolId)
    .where('alias.kind', '!=', 'export')
    .orderBy('d.id', 'asc')
    .executeTakeFirst();
  return declaration?.id ?? symbolId;
}

/**
 * Records each name `filePath` re-exports under another name
 * (`export { a as b }`). Written whether or not the source resolves: repair
 * reads it to find the importers of `b` when a file gains or loses `a`, which
 * is exactly when the marker has no edge to say so (D112). A re-written file's
 * rows went with its `files` row.
 */
async function insertReExportAliases(db: Db, filePath: string, reExports: readonly EdgeRecord[]): Promise<void> {
  const renamed = reExports.filter((edge) => edge.fromName !== edge.toName);
  if (renamed.length === 0) return;
  const file = await db.selectFrom('files').select('id').where('path', '=', filePath).executeTakeFirst();
  if (file === undefined) return;
  await db
    .insertInto('reexport_aliases')
    .values(renamed.map((edge) => ({ file_id: file.id, exported_name: edge.fromName, source_name: edge.toName })))
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/**
 * Second-pass star re-export insertion (`export * from './x'` → one
 * `re_export_files` row per resolved target). Runs after all files' rows
 * exist, like `insertEdges`, because the target file may be indexed later in
 * the same run. Unresolved or unindexed targets are silently skipped.
 */
export async function insertReExportFiles(
  db: Db,
  filePath: string,
  stars: readonly StarReExportRecord[],
): Promise<void> {
  if (stars.length === 0) return;

  const fromFile = await db
    .selectFrom('files')
    .select('id')
    .where('path', '=', filePath)
    .executeTakeFirst();
  if (fromFile === undefined) return;

  // A star that matches no indexed file is recorded, so that the run which later adds
  // the file can find this barrel again (D090). One through an alias or of a package
  // too: only its module name can say that the file added is the one it means.
  const recordUnresolved = async (module: string): Promise<void> => {
    await db
      .insertInto('star_reexport_unresolved')
      .values({ file_id: fromFile.id, module })
      .onConflict((oc) => oc.doNothing())
      .execute();
  };

  for (const star of stars) {
    if (star.resolvedPath === null) {
      await recordUnresolved(star.module);
      continue;
    }
    // resolved_path may lack an extension — the prefix range matches `x.ts`,
    // `x/index.ts`, etc. (same convention as resolveTypeContext, §13.7).
    const target = await db
      .selectFrom('files')
      .select('id')
      .where('path', '>=', star.resolvedPath)
      .where('path', '<', pathPrefixUpperBound(star.resolvedPath))
      .orderBy('path', 'asc')
      .executeTakeFirst();
    if (target === undefined) {
      await recordUnresolved(star.module);
      continue;
    }
    await db
      .deleteFrom('star_reexport_unresolved')
      .where('file_id', '=', fromFile.id)
      .where('module', '=', star.module)
      .execute();
    if (target.id === fromFile.id) continue;

    await db
      .insertInto('re_export_files')
      .values({ from_file_id: fromFile.id, to_file_id: target.id })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
}

/**
 * Remove all data for files that were present in the previous manifest but
 * are absent from the current filesystem scan (deleted files). Returns the
 * number of `chunks` rows removed (§ `IndexResult.chunksRemoved`).
 *
 * `chunks` (M1, §15.1) and the FTS5 virtual tables (chunk_fts, identifier_fts)
 * do not participate in SQLite FK cascades, so all three must be cleaned up
 * explicitly before the files row is deleted. Wrapped in one transaction so a
 * deleted-file cleanup is atomic the same way `populateFile` is — a failure
 * partway through cannot leave chunks/FTS rows orphaned from a `files` row
 * that was (or wasn't) removed.
 */
export async function removeDeletedFiles(db: Db, deletedPaths: readonly string[]): Promise<number> {
  if (deletedPaths.length === 0) return 0;
  return db.transaction().execute(async (trx) => {
    let chunksRemoved = 0;
    for (const filePath of deletedPaths) {
      const row = await trx
        .selectFrom('chunks')
        .select((eb) => eb.fn.count<number>('chunk_id').as('count'))
        .where('file_path', '=', filePath)
        .executeTakeFirst();
      chunksRemoved += row?.count ?? 0;

      // Read before `files` is deleted below — the row is the only record of
      // which rowids this file owns. A path with no `files` row yields no
      // block, and `deleteIdentifierBlock` then falls back to the scan, so a
      // caller passing an unknown path still gets correct (if slow) cleanup.
      const block = await trx
        .selectFrom('files')
        .select(['ident_fts_lo', 'ident_fts_hi'])
        .where('path', '=', filePath)
        .executeTakeFirst();

      await trx.deleteFrom('chunks').where('file_path', '=', filePath).execute();
      await deleteIdentifierBlock(
        trx,
        { lo: block?.ident_fts_lo ?? null, hi: block?.ident_fts_hi ?? null },
        filePath,
      );
    }
    // Batched for the same reason every other IN list in this file is: the
    // caller supplies `deletedPaths` and nothing bounds it — deleting a
    // vendored directory, or re-indexing after an `exclude_patterns` change,
    // hands this whatever the manifest diff produced. Over the ceiling the
    // statement throws `too many SQL variables`, and because this runs inside
    // the transaction above, the throw rolls back every chunk and FTS row the
    // loop already deleted. D001, this ledger's founding S0, is that same
    // ceiling breached from the insert side.
    for (const batch of chunkValuesForSqlite(deletedPaths)) {
      await trx.deleteFrom('files').where('path', 'in', [...batch]).execute();
    }
    return chunksRemoved;
  });
}
