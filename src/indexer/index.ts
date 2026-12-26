import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'kysely';
import type { ResolvedConfig } from '../store/config.js';
import { CURRENT_SCHEMA_VERSION } from '../store/config.js';
// The package version, from the one module that reads it out of the manifest —
// the same source `mcp/server.ts` gives the writer lease as its identity.
import { CLI_VERSION } from '../cli/version.js';
import { NewerIndexError, readIndexStamp, rebuildNotice, markFilesWritten } from '../store/index-stamp.js';
import { clearDerivedState } from '../store/derived-state.js';
import { unmodifiedBlobs } from './git-files.js';
import { initLockMarkers, LockCompromisedError, stillHoldsLock, withLock } from '../store/lock.js';
import { isStateDirOutsideWorktree, StateDirOutsideWorktreeError } from '../store/worktree.js';
import type { LockMetricsSink } from '../store/lockMetrics.js';
import { replaceJsonFile } from '../store/state-dir.js';
import { SqliteChunkStore, type ChunkStore } from '../store/sqliteChunkStore.js';
import { openDatabase, readPragmaValue, type Db, type OpenDatabaseOptions } from '../graph/db.js';
import {
  populateFile,
  populateFileInTransaction,
  type FileToPopulate,
  insertGraphEdges,
  removeDeletedFiles,
  removeCheckerResults,
  type FileEdgeData,
} from '../graph/populate.js';
import { CommitWindow, CommitWindowLostError } from '../graph/commit-window.js';
import { faceOf, filesKeepingLinks } from '../graph/file-face.js';
import { clearEdgeRepairsPending, countPendingEdgeRepairs, findImportersOfFiles, listUnannouncedFiles, markAllUnannounced, markEdgeRepairsPending } from '../graph/importer-repair.js';
import type { CheckerResultCounts, PopulateFileOptions, PopulateFileResult, WriteSpansMs } from '../graph/populate.js';
import { extractFile, type ExtractResult } from '../ast/extract.js';
import { seedFromMainCheckout } from '../store/seed.js';
import { ctimeToStore, gitBlobHash, hasStoredContent, readDiskStamp, sameStamp, type DiskStamp } from '../store/file-stamp.js';
import { areWorthThreads, sharedExtractionPool, type ExtractOutcome, type ParallelExtractor } from './extraction-pool.js';
import type { KeptRecords } from './kept-records.js';
import { markFilesToResolveAgain, importSettingsKey, readImportSettings, sameImportSettings, storedImportSettings, storeImportSettings } from './import-settings.js';
import { walkWithSettings, buildManifest, diffManifest, type FileEntry, type ProjectWalk } from './walker.js';
import { getImportResolver, type MiscasedImportReport } from './import-resolver.js';
import type { IndexMeta, FreshnessCause } from '../ast/types.js';
import type { IndexFreshness } from './freshness.js';
import { GaveWay, newEdgeRepairMemo, rememberBeforeRemoval, repairEdgesAfterWrites, type EdgeRepairMemo, type ReResolveRecords } from './edge-repair.js';

/**
 * How long `mast index` keeps a transaction open while it builds from scratch.
 * Another process waits for it, and gives up after 5 s.
 */
export const BUILD_COMMIT_AFTER_MS = 2_000;

export interface IndexResult {
  readonly filesIndexed: number;
  readonly filesSkipped: number;
  readonly chunksAdded: number;
  readonly chunksRemoved: number;
  readonly parseErrors: number;
  /**
   * Files whose chunk-store write failed. Distinct from `parseErrors` — the
   * file parsed fine but its chunks/symbols/edges/imports/FTS rows were never
   * written (GITNEXUS_COMPARISON.md §15.3 item 3: a storage failure must
   * never be counted as a parse failure).
   */
  readonly writeErrors: number;
  /**
   * Files whose write was refused by `populateFile`'s monotonic write-guard
   * (F12) because the stored row already carried a NEWER mtime than this
   * run's parse — an older-stamped write losing a race against a fresher one
   * (typically a concurrent JIT refresh, `mcp/staleness.ts`). The DB is
   * correct in this case; this counter exists only so the rejection is
   * visible instead of silently indistinguishable from an ordinary write
   * (mirrors `writeErrors`'s precedent).
   */
  readonly staleWriteRejections: number;
  /**
   * Imports that resolved only because the filesystem ignored their casing.
   *
   * A defect in the INDEXED repository rather than in MAST: the specifier is
   * spelled differently from the file on disk, which compiles on APFS/NTFS and
   * fails on a case-sensitive filesystem. MAST resolves such an import to the
   * on-disk path, so the edge is correct either way; this exists so the
   * anomaly is visible rather than silent, on the same reasoning as
   * `staleWriteRejections`.
   */
  readonly miscasedImports: MiscasedImportReport;
  /**
   * Files whose edges this run found affected by another file's change and did
   * not get to before {@link IndexOptions.edgeRepairBudgetMs} ran out. They are
   * recorded in the index and the next incremental run takes them up. Answers
   * drawn from edges may be missing or out of date for these files until then.
   */
  readonly edgeRepairsPending: number;
  /** Set when the run stopped because {@link IndexOptions.giveWay} asked it to. */
  readonly unfinished?: UnfinishedLinking;
  /**
   * Files this run resolved again without re-writing them: holders of edges
   * into a re-written file, importers of a changed name, and any left waiting
   * by an earlier run. Zero on a full run, which re-writes everything.
   */
  readonly filesReResolved: number;
  /**
   * Edges and verdicts of `mast index --checker` this run removed. Any run that
   * writes or deletes a file removes all of them, because what a call resolves
   * to can change with a file that is neither end of the edge (D150). Both are
   * zero when the pass never ran, or when the run changed nothing.
   */
  readonly checkerResultsRemoved: CheckerResultCounts;
  readonly durationMs: number;
  /**
   * The `cache_size` / `mmap_size` actually in force on this run's connection,
   * read back from SQLite itself immediately before the handle is closed.
   *
   * Keyed by the pragma's own names rather than the codebase's camelCase
   * because these are SQLite's values echoed verbatim, not a MAST-side model of
   * them — the whole point is that nothing between the pragma and this field
   * reinterprets anything. `cache_size` is negative when denominated in KiB.
   *
   * Exists so the E1-PHASE mechanism A/B can prove its arms differed. Both
   * pragmas are connection-scoped, so they vanish when the process exits and
   * cannot be recovered from the database file afterwards; if the run does not
   * report them, no later inspection can. Same evidentiary role as Gate 0's
   * `dist` content hash: it establishes WHICH configuration produced a timing,
   * rather than leaving it to be assumed from the command line that was meant
   * to be issued.
   */
  readonly appliedPragmas: {
    readonly cache_size: number;
    readonly mmap_size: number;
  };
  /**
   * Cumulative wall-clock per phase, in ms. The phases tile the run: their sum is
   * `durationMs` less a small unattributed remainder.
   *
   * The remainder is `db.destroy()` and the return — NOT `openDatabase`, which runs before
   * the `walk` stamp and is therefore inside `walk` (and inside the calibration constant
   * `c`, per A4-C1). This matters because `db.destroy()` closes the last connection, which
   * triggers WAL's close-time checkpoint: the one size-coupled cost outside every phase.
   * E1-PHASE reports the remainder as its own series rather than treating it as slack.
   *
   * Exists because E1 measured a growth exponent of ~1.75 on the nested ladder — ~1.90
   * over its upper half — from `durationMs` alone, which localises the cost to the run and
   * no further. The candidate mechanisms are distinguishable only by phase: a page-cache
   * cliff loads `write` while `parse` stays linear; call/symbol resolution loads `edges`;
   * FTS5 segment-merge cost loads `write` but scales with chunks rather than with database
   * size. Reported so a scaling run can discriminate them instead of guessing.
   *
   * `write` and `edges` include the time spent waiting for `structure.lock`, which is
   * correct for a scaling measurement (a cold build contends with nothing) but must not be
   * read as pure I/O under concurrency.
   */
  readonly phaseMs: {
    /** Project walk and manifest diff — everything before the first parse batch. */
    readonly walk: number;
    /** Pass 1, unlocked: tree-sitter extraction. Expected to be linear in bytes. */
    readonly parse: number;
    /** Pass 1, locked: `populateFile` — chunks + symbols + imports + FTS, per file. */
    readonly write: number;
    /** Pass 2, locked: edge and star-re-export insertion once every symbol row exists. */
    readonly edges: number;
    /** Final phase: re-stat, manifest write, `index.json`. */
    readonly finalise: number;
  };
}

/**
 * What a run that gave way knew of the index before it wrote, for the run that
 * finishes its linking. Held in memory only: a run that has to do without it
 * takes every name of the files concerned as changed, and looks at more files.
 */
export interface UnfinishedLinking {
  readonly memo: EdgeRepairMemo;
  readonly deleted: readonly string[];
}

export interface IndexOptions {
  /** When true, only reindex files whose mtime changed since the last run. */
  readonly incremental: boolean;
  /** Called after each file is processed (parse phase) with running and total counts. */
  readonly onProgress?: (processed: number, total: number) => void;
  /** Called once, when every file is written and none is linked yet. */
  readonly onFilesWritten?: () => void;
  /**
   * The walk the caller made a moment ago, used in place of another. A file
   * changed since is left for the next run, and one that is gone is skipped.
   */
  readonly walked?: ProjectWalk;
  /** Awaited before each batch, with no lock held, so that a run nobody waits for can pause. */
  readonly betweenBatches?: () => Promise<void>;
  /**
   * Aborted to make an incremental run stop linking and end early, because
   * something waits that does not need the links. Every file is written by
   * then. The result has {@link IndexResult.unfinished}, and the links are not
   * complete until another run has been given it as `resume`.
   */
  readonly giveWay?: AbortSignal;
  /** What the run before this one, on the same index, returned as {@link IndexResult.unfinished}. */
  readonly resume?: UnfinishedLinking;
  /** Records of unchanged files from the runs before this one on the same index, which it uses and adds to. */
  readonly keptRecords?: KeptRecords;
  /**
   * How long, in milliseconds, an incremental run may spend resolving again
   * files it did not re-write but which import from one it did. Past it, the
   * files not yet reached are recorded and reported
   * ({@link IndexResult.edgeRepairsPending}) instead of resolved.
   *
   * Omitted means no limit, which is what a caller who asked for an index run
   * and is waiting for it wants. A background run passes
   * {@link BACKGROUND_EDGE_REPAIR_BUDGET_MS}: one edit to a widely imported
   * file can touch thousands of importers (5,011 for one n8n file,
   * adr/proposals/incremental-graph-correctness/spikes/s3-importers).
   *
   * Files that re-export are outside the limit and always resolved.
   */
  readonly edgeRepairBudgetMs?: number;
  /**
   * Extracts files side by side when there are enough of them
   * ({@link areWorthThreads}). Omitted is the process's shared threads;
   * null extracts everything on this thread. Not used with `extractFileFn`.
   */
  readonly parallelExtractor?: ParallelExtractor | null;
  /**
   * Builds an index from scratch in transactions that stay open this many
   * milliseconds, which is faster than one per file (X-32). Callers pass
   * {@link BUILD_COMMIT_AFTER_MS}. Only for a process that does nothing else with
   * the index, so never inside a server. Over a finished index it has no effect:
   * another process may be answering from that one, and refreshing files in it.
   */
  readonly commitAfterMs?: number;
  /**
   * Test-only injection point (§4.4 DI): a fake `ChunkStore` used for chunk
   * reads (`isFileUnchanged`, a full run's final `chunkCount()`) and, via
   * `populateFile`'s `chunkWriter` param, for the per-file chunk WRITE too —
   * see `graph/populate.ts`'s `ChunkWriter` docstring for why a rejection
   * from the override still rolls back the whole per-file transaction.
   * Lets write-failure tests (`indexer/__tests__/write-failures.test.ts`)
   * exercise write-failure handling without a real SQLite backend. `runIndex`
   * never destroys an injected override — the caller owns its lifecycle.
   */
  readonly chunkStoreOverride?: ChunkStore;
  /**
   * Test-only injection point (§4.4 DI): overrides the per-file extraction
   * step used in the parse phase. Lets tests simulate a slow parse (e.g. to
   * create a deterministic multi-batch window for exercising the per-batch
   * `structure.lock` scope — F1, GITNEXUS_COMPARISON.md §13.2) without
   * sleeping the whole test suite. Defaults to the real `extractFile`.
   */
  readonly extractFileFn?: typeof extractFile;
  /**
   * Test-only injection point (§4.4 DI): routes this run's `structure.lock`
   * acquire/release events to a fake sink instead of the default
   * `<stateDir>/lock-metrics.jsonl` file (store/lockMetrics.ts), so tests can
   * assert on lock-hold count/duration structurally without touching the
   * filesystem. Production call sites omit this and get the default sink.
   */
  readonly lockMetricsSink?: LockMetricsSink;
  /**
   * Per-connection SQLite tuning for this run's `graph.db` handle
   * (`OpenDatabaseOptions`, `graph/db.ts`). Omitted everywhere in product code;
   * it exists so the E1-PHASE mechanism A/B can vary `cache_size` / `mmap_size`
   * between arms without config or environment acting as a hidden lever.
   */
  readonly dbOptions?: OpenDatabaseOptions;
  /**
   * When supplied, every `populateFile` call in this run accumulates its four
   * write regions into this record (`graph/populate.ts`'s {@link WriteSpansMs}).
   *
   * Omitted everywhere in product code. It exists so E1-FTS can decompose the
   * `write` phase that E1-PHASE showed carries the growth exponent; passing
   * nothing means no clock is read at all, so the production path is unchanged.
   */
  readonly writeSpans?: WriteSpansMs;
  /**
   * **Eval-only, and unsafe outside a cold build** — see
   * {@link PopulateFileOptions.skipFtsDeletes} for what it does and why it
   * corrupts an incremental index. E1-FTS's arm G.
   */
  readonly unsafeSkipFtsDeletes?: boolean;
}

/**
 * From this many files with a new stamp, git is asked which of them hold what
 * it has stored, rather than each being read: a new worktree, a branch switch.
 */
const MIN_FILES_TO_ASK_GIT = 200;

/**
 * {@link IndexOptions.edgeRepairBudgetMs} for a run nobody is waiting on: the
 * watcher's batches. A starting value (decided 2026-10-06), about 520 to 600
 * files at the 3.3 to 3.8 ms per file measured in
 * adr/proposals/incremental-graph-correctness/spikes/s5-reresolve-cost.
 */
export const BACKGROUND_EDGE_REPAIR_BUDGET_MS = 2_000;

/**
 * Files handed to threads at a time. Several batches, so a thread is not left
 * waiting for the slowest file of one batch, and bounded because each result is
 * held in memory until its batch is written.
 */
const THREAD_READ_AHEAD = 64;

/**
 * Fresh best-effort read of a file's stamp, used wherever a value written to
 * its `files` row or `file_manifest.json` must reflect disk state as observed
 * at READ time rather than at walk time (F1/F12 — see the WHY-comments in
 * {@link runIndex} for why the two can diverge once `structure.lock` no
 * longer spans the whole run). Two call sites, two different reasons: the
 * parse loop calls this IMMEDIATELY BEFORE `doExtract` so the stamp can never
 * be newer than the content it accompanies (F12 invariant 1); the final
 * manifest phase calls this with no accompanying content read at all, purely
 * for `file_manifest.json` bookkeeping (see invariant 1's note on why that
 * one doesn't need the same fix). Falls back to `walked` if the file
 * has vanished since it was walked — mirrors `walkProject`'s own
 * best-effort disappearance handling (walker.ts).
 */
function readStampOr(entry: FileEntry): DiskStamp {
  try {
    return readDiskStamp(entry.path);
  } catch {
    return entry;
  }
}

/** The part of a stamp a `files` row takes from `stat`; its size and hash come from the bytes. */
interface RowStamp {
  readonly mtime: number;
  readonly ctime: number | null;
}

function rowStamp(disk: DiskStamp): RowStamp {
  return { mtime: disk.mtime, ctime: ctimeToStore(disk) };
}

/**
 * Walk the project, parse changed files into chunks, populate the graph
 * database and FTS indexes.
 *
 * F1 (GITNEXUS_COMPARISON.md §13.2, MAST_SPEC.md): `structure.lock`
 * is acquired and released separately for each write phase — deleted-file
 * cleanup, each `LANCE_BATCH`-sized write batch, each edge-insertion batch,
 * and the final manifest/index.json write — instead of once for the whole
 * run. The read-only walk and the CPU-bound parse phase never hold the lock
 * at all. Before this change the lock was held for the run's full duration
 * (measured max: 280,782 ms on a 1,335-file corpus — eval/baseline-locks.json),
 * which starved the JIT re-parse path (mcp/staleness.ts, 3 retries x
 * 100 ms) for minutes at a time. MAST_SPEC.md §7.6 Write Locking gives that
 * path "no `structure.lock` acquisition at all" and scopes the lock to the
 * coarse writers it names — so the hold is correct in what it covers and was
 * wrong only in how long it covered it, keeping a path that never asks for the
 * lock waiting behind one that holds it.
 *
 * Narrowing the lock's scope means a JIT re-parse can now interleave BETWEEN
 * phases of an in-flight run. Two invariants keep that safe:
 *
 * 1. **[F12, `GITNEXUS_COMPARISON.md` Stage 1]** The row's stamped mtime must
 *    never be NEWER than the content it is stamped against — i.e.
 *    `stamp <= mtime-at-content-read`. This is an ORDERING property, not a
 *    mutual-exclusion one: no lock can enforce it, because a file's editor
 *    never takes `structure.lock`. An earlier version of this invariant
 *    re-stat'd each file AFTER `doExtract` (inside the locked write phase) to
 *    stop `files.mtime` *regressing* below `entry.mtime` — but that opened
 *    the real hazard: an edit landing in the (unlocked, seconds-wide under
 *    §15.2's FTS growth) parse-to-write window would be stamped with a mtime
 *    NEWER than the content that was actually parsed, permanently disarming
 *    staleness detection for that file (`diskMtime === storedMtime` reads
 *    "fresh" forever — the exact P0 class this stage exists to eliminate).
 *    The fix stats each file IMMEDIATELY BEFORE `doExtract`, in the parse
 *    loop below (unlocked, same as `mcp/staleness.ts`'s JIT path, which has
 *    always done this correctly), and carries that pre-parse stamp through to
 *    the write untouched — no re-stat at write time. A post-stat edit then
 *    leaves stamp < content, so staleness re-fires on the next check and the
 *    system self-heals, the same property the JIT path already had.
 * 2. **Monotonic write-guard, `graph/populate.ts`'s `populateFile`**: even
 *    with (1), two writers (e.g. this run's batch write and a concurrent JIT
 *    refresh of the same file) can still race to write the SAME row with
 *    DIFFERENT stamps, and `structure.lock` only serializes the two writes —
 *    it does not guarantee the one with the fresher stamp wins. `populateFile`
 *    refuses to replace a row whose stored mtime already exceeds the incoming
 *    stamp, so whichever write carries the NEWER stamp wins regardless of
 *    which one reaches the lock first — except over the very row this run
 *    looked at, which nobody raced for and an older-stamped replacement may
 *    take (D323) — fixing the reindex-vs-JIT race
 *    *better* than the lock alone does (the lock only serializes; the guard
 *    orders).
 *
 * Known limitation (not solved here): mtime-granularity blindness. An edit
 * landing in the SAME mtime tick as the stamp compares equal, not greater,
 * and reads as fresh (the git racy-lstat problem). Near-moot on APFS's
 * nanosecond-resolution mtimes; real on coarse-mtime volumes (e.g. some
 * shared/network filesystems), which is exactly the container-deployment
 * case MAST_SPEC.md §7.6 targets. Solving it properly means content hashing,
 * not mtime comparison, and is out of scope for F12.
 *
 * `file_manifest.json` (which drives the NEXT run's incremental diff, see
 * `diffManifest`) is rebuilt from a fresh re-stat of every file under the
 * FINAL lock acquisition (below), not from the run-start walk snapshot or
 * from the parse-phase stamps above. This one does NOT need invariant 1's
 * fix: it is a stat with no accompanying content read in this final phase, so
 * there is no stamp/content pair to invert. If it ever disagrees with
 * `files.mtime` for a file JIT touched concurrently, that disagreement
 * self-heals on the next JIT check (`checkAndRefreshIfStale` compares disk
 * mtime, not the manifest, against `files.mtime`) — the manifest only feeds
 * the NEXT run's `diffManifest`, and a stale manifest entry there causes an
 * extra, harmless re-parse, never a missed one.
 *
 * The two-pass edge-insertion structure (`insertEdges` needs every file's
 * symbols already present) is preserved: ALL pass-1 batches — across the
 * whole run, not just the current batch — complete before pass 2 starts, so
 * cross-file edge targets are always resolvable regardless of how finely
 * pass 1's own lock acquisitions are chunked.
 */
let indexRunsInFlight = 0;

/**
 * True from the call of a `runIndex` in this process until it has returned or
 * thrown. Not "a lock is held": a run walks the project before it takes the
 * structure lock, and takes and releases it several times.
 */
export function isIndexRunInFlight(): boolean {
  return indexRunsInFlight > 0;
}

/** How often a run that waits for another looks whether it is its turn. */
const RUN_LOCK_RETRY_MS = 50;
/** A wait worth telling a person about. Runs after an edit are over sooner. */
const TELL_AFTER_MS = 1_000;

const leaving = new AbortController();

/**
 * For a process that is about to end: every run of its own that still waits for another
 * process's run fails now, and none waits again. A run that has begun is not touched.
 */
export function stopWaitingForOtherRuns(): void {
  leaving.abort(new Error('this process is closing, so it no longer waits for the other index run'));
}

/**
 * Runs `run` once no other index run works on this index. Waits for as long as that takes:
 * a run that dies loses its place after 10 s. `hasWaited` is false when nobody was in the way.
 *
 * Two runs in turns lost links for good (D349), and two that both built a first index took
 * several times as long as one (D348).
 */
async function inItsTurn<T>(config: ResolvedConfig, sink: LockMetricsSink | undefined, run: (hasWaited: boolean) => Promise<T>): Promise<T> {
  let hasWaited = false;
  let tell: NodeJS.Timeout | undefined;
  const onWait = (): void => {
    hasWaited = true;
    tell = setTimeout(() => { process.stderr.write('[mast] another index run is working on this index: waiting for it to end\n'); }, TELL_AFTER_MS);
  };
  try {
    return await withLock(
      config.resolved_state_dir,
      'run',
      { maxRetries: Infinity, retryIntervalMs: RUN_LOCK_RETRY_MS, caller: 'whole-run', onWait, signal: leaving.signal, ...(sink === undefined ? {} : { sink }) },
      () => {
        clearTimeout(tell);
        return run(hasWaited);
      },
    );
  } finally {
    clearTimeout(tell);
  }
}

export async function runIndex(config: ResolvedConfig, requested: IndexOptions): Promise<IndexResult> {
  // Before the run touches anything at all: a worktree writes only its own index
  // (D279). This is the one place every coarse *index* write passes through —
  // `mast index`, `mast_reindex`, the `--reindex` read path, serve's startup run
  // and the watcher — so the guard is here rather than at each of them, where
  // the next one added would be missing it. `mast init` is the exception, and it
  // must be: it writes the config and the lock marker before it calls this
  // function, and `--no-index` never calls it at all, so it applies the same
  // predicate itself, ahead of its own first write (D291).
  if (isStateDirOutsideWorktree(config)) throw new StateDirOutsideWorktreeError(config);
  indexRunsInFlight++;
  try {
    // initLockMarkers is idempotent — safe to call on every run so that
    // `mast index` works even without a prior `mast init`.
    initLockMarkers(config.resolved_state_dir);
    const isFinished = (): boolean => readIndexStamp(config.resolved_state_dir).kind === 'current';
    const wasFinished = isFinished();
    return await inItsTurn(config, requested.lockMetricsSink, async (hasWaited) => {
      // Looked at before the wait, so it may miss what the other run has indexed since.
      const { walked: _walked, ...rest } = requested;
      const options = hasWaited ? rest : requested;
      // What this run set out to make is there now. What is left is what changed since (D346).
      const isMadeByAnother = !wasFinished && isFinished();
      let building: CommitWindow | undefined;
      try {
        return await runIndexCounted(config, isMadeByAnother ? { ...options, incremental: true } : options, (window) => { building = window; });
      } catch (err) {
        await building?.abandon();
        throw err;
      }
    });
  } finally {
    indexRunsInFlight--;
  }
}

async function runIndexCounted(
  config: ResolvedConfig,
  requested: IndexOptions,
  onWindow: (window: CommitWindow) => void,
): Promise<IndexResult> {
  const startMs = Date.now();
  // What the run does with each stamp is the table in
  // adr/proposals/schema-rebuild/PROPOSAL.md, design 3. `mast serve` checks at
  // startup; a git hook's incremental run is often first after an upgrade, and
  // without this it kept the old graph under the new version (D113).
  if (requested.incremental) seedFromMainCheckout(config);
  const stamp = readIndexStamp(config.resolved_state_dir);
  if (stamp.kind === 'newer') throw new NewerIndexError(config.resolved_state_dir, stamp.meta.schema_version);
  const mustEmpty = stamp.kind === 'older' || stamp.kind === 'unreadable';
  // No stamp means no run ever finished here. The files such a run did write
  // would be skipped as unchanged and never reach the edge pass (D137).
  const overFinishedIndex = stamp.kind === 'current';
  const options: IndexOptions = overFinishedIndex ? requested : { ...requested, incremental: false };

  const lockOptions = {
    // The same 5 s in all, asked often: a server finishing its waiting files
    // takes the lock again and again with short gaps, and a run that asked once
    // a second could miss every gap.
    maxRetries: 100,
    retryIntervalMs: 50,
    caller: 'index-run',
    sink: options.lockMetricsSink,
  };
  // The run's place is looked at again before every write: a process that was held up for
  // so long that another took over must not go on writing beside it.
  const inStructureLock = <T>(work: () => Promise<T>): Promise<T> =>
    withLock(config.resolved_state_dir, 'structure', lockOptions, () => {
      if (!stillHoldsLock(config.resolved_state_dir, 'run')) throw new LockCompromisedError('run', 'another index run has begun');
      return work();
    });
  // Under the lock, and before the manifest is read below: a run that cannot
  // take the lock fails here with the old index untouched (D127).
  if (mustEmpty) {
    await inStructureLock(() => {
      clearDerivedState(config.resolved_state_dir);
      // An unreadable stamp is left as it is: the next run finds it unreadable
      // again if this one dies.
      if (stamp.kind === 'older') markIndexCleared(config.resolved_state_dir, stamp.meta);
      return Promise.resolve();
    });
  }
  const doExtract = options.extractFileFn ?? extractFile;
  const threads = options.extractFileFn !== undefined ? null : options.parallelExtractor === undefined ? sharedExtractionPool() : options.parallelExtractor;
  const extractInThread = (extractor: ParallelExtractor, path: string): Promise<ExtractOutcome> => extractor.extract({
    path,
    projectRoot: config.resolved_project_root,
    contextLines: config.context_lines,
    chunkSplitThreshold: config.chunk_split_threshold,
    markdownHeadingDepth: config.markdown_heading_depth,
    settingsKey: importSettingsKey(config.resolved_project_root),
  });
  /** What the threads made of a file, thrown or returned as `doExtract` would have. */
  const settled = (outcome: ExtractOutcome): ReturnType<typeof extractFile> => {
    if (!outcome.ok) throw new Error(outcome.error);
    if (outcome.miscased !== undefined) getImportResolver(config.resolved_project_root).addMiscased(outcome.miscased);
    return outcome.result;
  };

  // Opening the db handle is connection setup, not a graph/chunk-store
  // mutation — no lock needed.
  const db = openDatabase(config.resolved_state_dir, options.dbOptions ?? {});

  const window = requested.commitAfterMs === undefined || overFinishedIndex ? undefined : new CommitWindow(db, {
    commitAfterMs: requested.commitAfterMs,
    inLock: (work) => inStructureLock(work),
    onCommit: (ms) => { if (options.writeSpans !== undefined) options.writeSpans.commit += ms; },
  });
  if (window !== undefined) onWindow(window);
  const hasFileRows =
    mustEmpty || (await db.selectFrom('files').select('path').limit(1).executeTakeFirst()) !== undefined;
  const notice = rebuildNotice(stamp, hasFileRows);
  if (notice !== null) process.stderr.write(`[mast] ${notice}\n`);

  // M1 (eval/GITNEXUS_COMPARISON.md §15.1): chunks live in graph.db's
  // `chunks` table by default — `SqliteChunkStore` wraps the same `db`
  // connection every write below already uses. `chunkStoreOverride` (test
  // DI, §4.4) substitutes a fake for write-failure tests; see its docstring
  // on `IndexOptions` and `graph/populate.ts`'s `ChunkWriter`.
  const chunkStore: ChunkStore = options.chunkStoreOverride ?? new SqliteChunkStore(db);
  const chunkWriter = options.chunkStoreOverride
    ? options.chunkStoreOverride.replaceChunksForFile.bind(options.chunkStoreOverride)
    : undefined;

  // Built with conditional spreads for the same reason `index-cmd.ts` builds
  // `dbOptions` that way: `exactOptionalPropertyTypes` distinguishes an absent
  // property from one explicitly set to undefined, and the production path
  // depends on `spans` being genuinely absent so `populateFile` never takes a
  // clock reading at all.
  const populateOptions: PopulateFileOptions = {
    ...(chunkWriter !== undefined ? { chunkWriter } : {}),
    ...(options.writeSpans !== undefined ? { spans: options.writeSpans } : {}),
    ...(options.unsafeSkipFtsDeletes === true ? { skipFtsDeletes: true } : {}),
  };

  // Load previous manifest for incremental comparison.
  const manifestPath = join(config.resolved_state_dir, 'file_manifest.json');
  const prevManifest: Record<string, number> = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, number>)
    : {};

  const { files: currentFiles, settingsFiles } = options.walked ?? await walkWithSettings(config);
  const { stale, added, deleted } = diffManifest(currentFiles, prevManifest);

  let chunksRemoved = 0;
  let checkerEdgesRemoved = 0;
  let checkerVerdictsRemoved = 0;
  const countCheckerResultsRemoved = (removed: CheckerResultCounts): void => {
    checkerEdgesRemoved += removed.edges;
    checkerVerdictsRemoved += removed.verdicts;
  };

  // Deleted-file cleanup — cascade removes symbols/edges/imports/chunks from
  // the graph (one transaction, `removeDeletedFiles`). Its own short lock
  // acquisition, separate from pass 1's per-batch locks.
  // What the deletes and re-writes below are about to destroy and pass 2 needs:
  // which other files hold an edge into each file, and what each exported
  // (D081, D084). A full run re-writes every file, so it collects nothing.
  const resumed = options.incremental ? await stillUnfinished(db, options.resume) : undefined;
  const repairMemo = resumed?.memo ?? newEdgeRepairMemo();
  // Rows the purge below removes; edge repair treats them as deleted (D224).
  let outOfWalk: string[] = [];
  // The files about to lose edges go on the waiting list before the rows go, so
  // a query during this run is told its answer may be short, and a run that
  // stops here leaves a list the next one finishes (D327). The links into a file
  // of `keeping` are put back by its write, so nobody waits for those.
  const rememberAndRecord = async (paths: readonly string[], keeping?: Awaited<ReturnType<typeof filesKeepingLinks>>): Promise<void> => {
    await markEdgeRepairsPending(db, await rememberBeforeRemoval(db, repairMemo, paths, keeping));
  };

  await inStructureLock(async () => {
    if (options.incremental) {
      await rememberAndRecord(deleted);
      // Recorded now, because a run that gives way writes the manifest: the next
      // one is not told of the deletion, and an importer that got no edge from
      // the file is found by nothing else.
      await markEdgeRepairsPending(db, await findImportersOfFiles(db, deleted));
    }
    // A full run cuts every edge and puts them back at its end. Over an index
    // that has them, that is recorded for all files at once, for the same two
    // reasons (D328). Without a stamp the next run is full whatever happens.
    else if (overFinishedIndex) await markAllUnannounced(db);
    // A file that is gone changes what calls resolve to as much as one that
    // was edited. Counted before the delete, whose cascade takes some of them.
    if (deleted.length > 0) countCheckerResultsRemoved(await removeCheckerResults(db));
    chunksRemoved += await removeDeletedFiles(db, deleted);

    // Also purge rows for files no longer in the current walk (e.g. dist/ files
    // left over from a configuration that predates the current exclude_patterns).
    // The manifest diff above cannot see them when file_manifest.json does not
    // list them. This ran on full runs only until D224: `measureFreshness` counts
    // such a row deleted from the rows alone, so an index holding one never read
    // fresh however often it was incrementally reindexed.
    const currentPaths = new Set(currentFiles.map((e) => e.relativePath));
    const dbRows = await db.selectFrom('files').select('path').execute();
    outOfWalk = dbRows.map((r) => r.path).filter((p) => !currentPaths.has(p));
    if (outOfWalk.length > 0) {
      if (options.incremental) await rememberAndRecord(outOfWalk);
      countCheckerResultsRemoved(await removeCheckerResults(db));
      chunksRemoved += await removeDeletedFiles(db, outOfWalk);
    }
  });

  const importSettings = readImportSettings(config.resolved_project_root, settingsFiles);
  if (options.incremental) {
    const before = storedImportSettings(config.resolved_state_dir);
    if (!sameImportSettings(before, importSettings)) {
      options.keptRecords?.clear();
      await inStructureLock(async () => {
        await markFilesToResolveAgain(db, config.resolved_project_root, before, importSettings);
        // Last, so that a run stopped before it finds the change again.
        storeImportSettings(config.resolved_state_dir, importSettings);
      });
    }
  }

  // An incremental run's work set is the manifest diff PLUS any walked file
  // with no `files` row. The manifest alone is not sufficient: a run that
  // failed on a file before 2026-08-20 recorded it as up to date anyway
  // (D034), so the diff reports it unchanged forever and the file never comes
  // back. Without this, `mast_status` would correctly report such an index
  // stale (`measureFreshness` reads the `files` stamps too) and every
  // incremental run would do nothing about it — a state that never converges.
  // On a full run every file is reindexed regardless, so this is scoped to the
  // incremental path and costs one indexed `path` scan.
  //
  // The same reasoning covers a row that exists but is stamped older than the
  // file on disk while the manifest is current (D072): `measureFreshness`
  // counts it, the manifest diff does not. Queueing it here is what makes the
  // work set equal to what the status surfaces call stale, so a state they
  // report is always one an incremental run acts on.
  //
  // Read on a full run too: these are the stamps this run looked at, which is
  // what lets a write replace a row with an older-stamped file (D323).
  const rows = new Map(
    (await db.selectFrom('files').select(['path', 'mtime', 'ctime', 'size', 'content_hash', 'written_by']).execute()).map((r) => [r.path, r]),
  );
  let toIndex: readonly FileEntry[];
  if (options.incremental) {
    const queued = new Set([...stale, ...added].map((e) => e.relativePath));
    const behindOrMissing = currentFiles.filter((e) => {
      if (queued.has(e.relativePath)) return false;
      const row = rows.get(e.relativePath);
      // A row another schema version wrote is behind whatever its mtime says:
      // a running server of that version refreshes a file in its own shape
      // and leaves `index.json` alone (D142).
      return row === undefined || !sameStamp(e, row) || row.written_by !== CURRENT_SCHEMA_VERSION;
    });
    // A file that holds the bytes its row was made from needs a new stamp and
    // nothing else: a checkout that went away and back, a `touch`, a `chmod`.
    const moved = [...stale, ...added, ...behindOrMissing];
    const blobs = moved.length >= MIN_FILES_TO_ASK_GIT ? await unmodifiedBlobs(config.resolved_project_root) : new Map<string, string>();
    const restamped: { readonly path: string; readonly stamp: RowStamp; readonly content_hash: string; readonly size: number }[] = [];
    toIndex = moved.filter((e) => {
      const row = rows.get(e.relativePath);
      if (row === undefined || row.written_by !== CURRENT_SCHEMA_VERSION) return true;
      // With the walk's stamp, which is older than git's answer: an edit made
      // since is then a difference the next run sees.
      if (row.content_hash !== null && row.size === e.size && blobs.get(e.relativePath) === row.content_hash) {
        restamped.push({ path: e.relativePath, stamp: rowStamp(e), content_hash: row.content_hash, size: e.size });
        return false;
      }
      // Read before the content, so it cannot be newer than what was compared.
      const disk = readStampOr(e);
      if (row.content_hash === null || !hasStoredContent(e.path, row)) return true;
      restamped.push({ path: e.relativePath, stamp: rowStamp(disk), content_hash: row.content_hash, size: disk.size });
      return false;
    });
    if (restamped.length > 0) {
      await inStructureLock(() => db.transaction().execute(async (trx) => {
        for (const { path, stamp, content_hash, size } of restamped) {
          // Only the row that was compared: another writer may have replaced it since.
          await trx.updateTable('files').set({ ...stamp, size }).where('path', '=', path).where('content_hash', '=', content_hash).execute();
        }
      }));
    }
  } else {
    toIndex = currentFiles;
  }

  let filesIndexed = 0;
  /**
   * Files parsed and queued for a write. NOT `filesIndexed` — a queued file
   * whose write then fails never lands, and conflating the two is what made
   * `files: N indexed` and `files_indexed: N` overstate the index (D038).
   * Kept solely so `onProgress` still advances during the parse phase, which
   * is where the wall-clock is spent on a large batch.
   */
  let filesQueued = 0;
  let parseErrors = 0;
  let writeErrors = 0;
  let staleWriteRejections = 0;
  let chunksAdded = 0;
  let filesStable = 0;
  /**
   * Relative paths this run attempted and did not get into the index — a parse
   * that threw, or a write that failed. They are withheld from the manifest at
   * finalise, so the next run's `diffManifest` sees them as new and retries
   * them. Recording them as up-to-date is what made one transient failure a
   * permanent hole (`docs/defects/LEDGER.md` D034).
   */
  const failedPaths = new Set<string>();

  // Pass 1: parse, then write (chunks + graph + FTS together via
  // populateFile), processed in batches so a batch's worth of parse results
  // doesn't sit in memory indefinitely. SQLite writes are sequential —
  // better-sqlite3 serialises internally, and M1 (§15.1) removed the
  // separate concurrent chunk-store write phase that existed only because
  // the spike's chunk store was a different file/connection from graph.db.
  // F1: `structure.lock` now wraps only the write half of each batch (below),
  // not the parse phase and not the whole loop — see the runIndex WHY-comment.
  const LANCE_BATCH = 16;
  type ParsedItem = { entry: FileEntry; result: ExtractResult; stamp: RowStamp };
  const edgeDataByFile = new Map<string, ReturnType<typeof extractFile>>();

  // Phase accumulators. Summed across batches rather than sampled, because the parse/write
  // interleave runs once per 16-file batch and a single stamp would capture only one of them.
  const phase = { walk: 0, parse: 0, write: 0, edges: 0, finalise: 0 };
  // Everything from `startMs` to here is the walk and manifest diff.
  phase.walk = Date.now() - startMs;

  // Files handed to threads ahead of the batch that needs them, so they are
  // extracted while this thread writes. Results are still used in `toIndex`
  // order. A file is stat'd before it is handed over, which keeps F12's rule
  // below: an edit that lands while the result waits leaves an older stamp, and
  // the next run sees it.
  const ahead = areWorthThreads(toIndex.map((entry) => entry.size)) ? threads : null;
  const started = new Map<string, { readonly stamp: RowStamp; readonly outcome: Promise<ExtractOutcome> }>();

  for (let i = 0; i < toIndex.length; i += LANCE_BATCH) {
    await options.betweenBatches?.();
    const batch = toIndex.slice(i, i + LANCE_BATCH);
    const batchParseStart = Date.now();
    if (ahead !== null) {
      for (const entry of toIndex.slice(i, i + THREAD_READ_AHEAD)) {
        if (started.has(entry.relativePath)) continue;
        const stamp = rowStamp(readStampOr(entry));
        started.set(entry.relativePath, { stamp, outcome: extractInThread(ahead, entry.path) });
      }
    }

    // Parse phase — does not touch the graph db / chunk store, so it runs
    // UNLOCKED. This is exactly the window in which a concurrent JIT
    // re-parse of a not-yet-reached file can acquire structure.lock.
    const parsed: ParsedItem[] = [];
    // Files the stability skip passed over, with the stamp their parse was
    // read at. Nothing is re-written for them, but the stamp still has to move
    // — see the `UPDATE` in the write phase below (D072).
    const stable: { readonly relativePath: string; readonly stamp: RowStamp; readonly result: ExtractResult }[] = [];
    for (const entry of batch) {
      try {
        // F12: stat IMMEDIATELY BEFORE doExtract, not after — mirrors
        // mcp/staleness.ts's JIT path (which has always stat'd before
        // parsing). This is invariant 1 from the runIndex WHY-comment:
        // `stamp <= mtime-at-content-read`. Stat'ing AFTER doExtract (the
        // prior ordering) let a concurrent edit land in between, stamping
        // this row with a mtime NEWER than the content that was actually
        // parsed — permanently disarming staleness detection for the file
        // (F12), and no lock can fix that ordering because editors never
        // take structure.lock.
        const inThread = started.get(entry.relativePath);
        started.delete(entry.relativePath);
        const stamp = inThread?.stamp ?? rowStamp(readStampOr(entry));
        const result = inThread !== undefined
          ? settled(await inThread.outcome)
          : doExtract(entry.path, config.resolved_project_root, config.context_lines, config.chunk_split_threshold, config.markdown_heading_depth);
        // §7.1 stability skip: a file whose mtime changed but whose chunked
        // content is identical (e.g. `git checkout` rewriting the same bytes)
        // is re-parsed but need not be re-written. Incremental only; the
        // check is conservative and bails to a full rewrite on any doubt.
        if (options.incremental && await isFileUnchanged(db, chunkStore, entry.relativePath, result)) {
          filesStable++;
          stable.push({ relativePath: entry.relativePath, stamp, result });
        } else {
          parsed.push({ entry, result, stamp });
          // `filesIndexed` / `chunksAdded` are NOT incremented here. Both are
          // counted in the write loop below, once `populateFile` reports the
          // write actually landed — see D038.
          filesQueued++;
        }
      } catch (err) {
        process.stderr.write(`[mast] WARN: parse error in ${entry.path}: ${String(err)}\n`);
        parseErrors++;
        failedPaths.add(entry.relativePath);
      }
      options.onProgress?.(filesQueued + filesStable + parseErrors, toIndex.length);
    }

    phase.parse += Date.now() - batchParseStart;
    const batchWriteStart = Date.now();
    // E1-FTS `lock` span — see WriteSpansMs.lock. Acquisition is timed from
    // here to the first statement of the callback, release from the callback's
    // last statement to `withLock`'s return; both directly, neither derived.
    const lockAcquireStart = options.writeSpans === undefined ? 0 : performance.now();
    let lockBodyEnd = 0;

    // Write phase — LOCKED, scoped to this batch only (F1). Bounds how long
    // any caller (including a concurrent JIT re-parse) can be starved to
    // roughly one batch's writes, not the whole run. A build from scratch has no
    // such caller to answer to, and `window` holds the lock over several batches.
    const writeBatch = async (): Promise<void> => {
      if (options.writeSpans !== undefined) {
        options.writeSpans.lock += performance.now() - lockAcquireStart;
      }
      // populateFile now writes chunks + symbols + edges + imports + FTS in
      // ONE per-file transaction (M1, §15.1) — a failure anywhere in it rolls
      // back everything for that file, so there is no separate "chunk store
      // write" step to run before this loop any more.
      //
      // A write failure is counted as `writeErrors`, NEVER `parseErrors` — the
      // file parsed correctly; only its storage failed. Conflating the two
      // (the original defect, GITNEXUS_COMPARISON.md §15.3 item 3) hid a
      // storage failure behind a "parse error" label, which is the wrong
      // diagnosis for anyone debugging it. Logged at ERROR (not WARN): the
      // file's chunks/symbols/edges/imports/FTS rows are skipped entirely —
      // this is not a soft warning.
      //
      // Deliberately NOT aborted and NOT quarantined per-chunk: one
      // pathological file must not turn a monorepo index into a total outage,
      // and partial-chunk recovery is out of scope for this fix. The file
      // still fails to index — it just fails loudly and is correctly
      // classified, instead of silently amputating the file under a WARN and
      // a miscounted `parseErrors`.
      const faces = new Map(parsed.map((item) => [item.entry.relativePath, faceOf(item.result)]));
      const keeping = options.incremental
        ? await filesKeepingLinks(db, faces)
        : new Map<string, never>();
      if (options.incremental) {
        await rememberAndRecord(parsed.map((item) => item.entry.relativePath), keeping);
      }
      const toWrite = parsed.map(({ entry, result, stamp }) => {
        // `stamp` is the PRE-parse stamp captured in the parse loop above
        // (F12 invariant 1) — carried through untouched, NOT re-stat'd here.
        // Re-statting at this point (the prior ordering) is exactly the bug:
        // it reads disk state AFTER doExtract already read the content, so a
        // concurrent edit landing in between gets stamped as newer-than-content.
        const data: FileToPopulate['data'] = {
          filePath: entry.relativePath,
          language: result.language,
          mtime: stamp.mtime,
          ctime: stamp.ctime,
          size: result.size,
          contentHash: result.contentHash,
          partlyRead: result.partlyRead,
          chunks: result.chunks,
          imports: result.imports,
          symbols: result.symbols,
          identifierRows: result.identifierRows,
        };
        const fileOptions: FileToPopulate['options'] = {
          ...populateOptions,
          face: { text: faces.get(entry.relativePath) ?? faceOf(result), keepsLinks: keeping.get(entry.relativePath) },
          replacesMtime: rows.get(entry.relativePath)?.mtime,
          // Its own edges go in only once every file is written.
          ...(overFinishedIndex ? { pendingEdgeRepairs: [entry.relativePath] } : {}),
        };
        return { entry, result, data, options: fileOptions };
      });
      // One savepoint for the batch and not one for each file: FTS5 writes what it has
      // gathered at every savepoint. When a file fails, the batch is undone and the loop
      // below writes each by itself, which names the one that failed and keeps the rest.
      const together = await window?.run(async () => {
        const results: PopulateFileResult[] = [];
        for (const { data, options: fileOptions } of toWrite) results.push(await populateFileInTransaction(db, data, fileOptions));
        return results;
      }).catch((err: unknown) => {
        if (err instanceof CommitWindowLostError) throw err;
        return undefined;
      });
      for (const [i, { entry, result, data, options: fileOptions }] of toWrite.entries()) {
        try {
          const { chunksRemoved: removed, written, checkerResultsRemoved: checkerRows } =
            together?.[i] ?? (window === undefined
              ? await populateFile(db, data, fileOptions)
              : await window.run(() => populateFileInTransaction(db, data, fileOptions)));
          if (!written) {
            // Monotonic write-guard (F12 invariant 2, graph/populate.ts)
            // rejected this write: some other writer — a concurrent JIT
            // refresh, or a later batch in this same run reprocessing the
            // file — already stamped a NEWER mtime. The DB row is already at
            // least as fresh as what this parse would have written, so this
            // is correct behaviour, not a failure, but it must stay visible
            // rather than look like an ordinary successful write (the
            // `writeErrors` precedent).
            staleWriteRejections++;
            continue;
          }
          chunksRemoved += removed;
          countCheckerResultsRemoved(checkerRows);
          // Counted HERE, not in the parse loop: this is the first point at
          // which the file is known to be in the index (D038). A stale-write
          // rejection `continue`s above and a write failure `continue`s below,
          // so neither reaches this line.
          filesIndexed++;
          chunksAdded += result.chunks.length;
        } catch (err) {
          // Files counted as stored went with it: this run has nothing to finish.
          if (err instanceof CommitWindowLostError) throw err;
          process.stderr.write(`[mast] ERROR: chunk store write failed for ${entry.path} — file will be absent from the index: ${String(err)}\n`);
          writeErrors++;
          failedPaths.add(entry.relativePath);
          continue;
        }
        edgeDataByFile.set(entry.relativePath, result);
      }
      // A skipped file's stored content is what is on disk now, so its row may
      // carry the newer stamp. Without this the row keeps the old one while the
      // finalise phase gives the manifest the new one: `measureFreshness` (disk
      // newer than either record) then reports the file changed, `diffManifest`
      // (manifest only) never queues it again, and no incremental run can clear
      // the count (D072). The condition is the same guard `populateFile` applies:
      // a concurrent JIT refresh that already stamped a newer value wins, and a row
      // still at the stamp this run looked at takes an older one (D323).
      for (const { relativePath, stamp: { mtime, ctime }, result } of stable) {
        await db
          .updateTable('files')
          .set({ mtime, ctime, size: result.size, content_hash: result.contentHash })
          .where('path', '=', relativePath)
          .where((eb) => eb.or([eb('mtime', '<', mtime), eb('mtime', '=', rows.get(relativePath)?.mtime ?? mtime)]))
          .execute();
      }
      lockBodyEnd = performance.now();
    };
    if (window === undefined) {
      await inStructureLock(writeBatch);
    } else {
      await writeBatch();
      await window.commitIfDue();
    }
    if (options.writeSpans !== undefined) {
      options.writeSpans.lock += performance.now() - lockBodyEnd;
    }
    phase.write += Date.now() - batchWriteStart;
  }

  // Pass 2: star re-export rows, then named re-export edges, then every other
  // edge, now that all files' symbols and file rows exist. The staging is what
  // makes the result independent of walk order — see `insertGraphEdges`.
  // Batched the same way as pass 1 and for the same reason (F1) — each batch
  // gets its own short lock instead of one lock spanning every file's edges.
  // Safe because ALL of pass 1 (every batch above) has already completed by
  // the time this starts, so every cross-file edge target this run could
  // produce already exists, independent of how pass 2's own lock acquisitions
  // are chunked.
  await window?.commit();
  const edgesStart = Date.now();
  const inLock = async <T>(work: () => Promise<T>): Promise<T> => {
    await options.betweenBatches?.();
    return inStructureLock(work);
  };
  await inLock(() => {
    markFilesWritten(config.resolved_state_dir);
    return Promise.resolve();
  });
  options.onFilesWritten?.();
  const edgeData: FileEdgeData[] = [...edgeDataByFile].map(([filePath, data]) => ({
    filePath,
    edges: data.edges,
    starReExports: data.starReExports,
  }));

  let edgeRepairsPending = 0;
  let filesReResolved = 0;
  let unfinished: UnfinishedLinking | undefined;
  if (options.incremental) {
    // A file this run wrote has its records in `edgeData` already; one it
    // failed on will be retried whole.
    const walkedByPath = new Map(currentFiles.map((entry) => [entry.relativePath, entry]));
    if (added.length + deleted.length + outOfWalk.length > 0) options.keptRecords?.clear();
    const keptFor = (entry: FileEntry): ReResolveRecords | undefined => {
      if (options.keptRecords === undefined) return undefined;
      try {
        return options.keptRecords.get(entry.relativePath, gitBlobHash(readFileSync(entry.path)));
      } catch {
        return undefined; // Reading it again below reports why.
      }
    };
    const allDeleted = [...new Set([...(resumed?.deleted ?? []), ...deleted, ...outOfWalk])].filter((path) => !edgeDataByFile.has(path));
    const repaired = await repairEdgesAfterWrites(db, {
      memo: repairMemo,
      written: edgeData,
      deleted: allDeleted,
      canReResolve: (path) => walkedByPath.has(path) && !failedPaths.has(path),
      projectRoot: config.resolved_project_root,
      ...(threads === null ? {} : { readAhead: THREAD_READ_AHEAD }),
      readRecords: async (paths) => {
        const read = new Map<string, ReResolveRecords>();
        await options.keptRecords?.clearIfFilesDiffer(db);
        const entries = paths.flatMap((path) => walkedByPath.get(path) ?? []).filter((entry) => {
          const records = keptFor(entry);
          if (records !== undefined) read.set(entry.relativePath, records);
          return records === undefined;
        });
        const generation = options.keptRecords?.generation;
        // As each is read, not once all are: a run that gives way leaves without them.
        const keep = (path: string, result: ExtractResult): void => {
          if (options.keptRecords?.generation === generation) options.keptRecords?.put(path, result.contentHash, result.size, result);
        };
        const inThreads = threads !== null && areWorthThreads(entries.map((entry) => entry.size))
          ? await Promise.all(entries.map(async (entry) => {
            const outcome = await extractInThread(threads, entry.path);
            if (outcome.ok) keep(entry.relativePath, outcome.result);
            return outcome;
          }))
          : undefined;
        for (const [i, entry] of entries.entries()) {
          try {
            const outcome = inThreads?.[i];
            const result = outcome !== undefined
              ? settled(outcome)
              : doExtract(entry.path, config.resolved_project_root, config.context_lines, config.chunk_split_threshold, config.markdown_heading_depth);
            if (outcome === undefined) keep(entry.relativePath, result);
            read.set(entry.relativePath, result);
          } catch (err) {
            // Its stored edges into files this run did not touch are still right,
            // so they are left in place; only the affected ones stay missing.
            process.stderr.write(`[mast] WARN: could not re-read ${entry.path} to restore its edges: ${String(err)}\n`);
          }
        }
        return read;
      },
      budgetMs: options.edgeRepairBudgetMs,
      inLock,
      ...(options.giveWay === undefined ? {} : { giveWay: options.giveWay }),
    }).catch(async (err: unknown) => {
      if (!(err instanceof GaveWay)) throw err;
      unfinished = { memo: repairMemo, deleted: allDeleted };
      return { filesReResolved: 0, pending: await countPendingEdgeRepairs(db) };
    });
    edgeRepairsPending = repaired.pending;
    filesReResolved = repaired.filesReResolved;
  } else {
    if (window !== undefined) {
      await insertGraphEdges(db, edgeData, async (work) => {
        // No savepoint: a batch of links that fails fails the run, and all of it is undone.
        await window.begin();
        const result = await work();
        await window.commitIfDue();
        return result;
      });
      await window.commit();
    } else {
      await insertGraphEdges(db, edgeData, inLock);
    }
    // A file this run failed on stays recorded: the edges it held into the others are gone.
    await inLock(() => clearEdgeRepairsPending(db, edgeData.map((file) => file.filePath)));
  }

  phase.edges = Date.now() - edgesStart;
  const finaliseStart = Date.now();

  // Final phase — manifest + index.json, under one more short lock. See
  // invariant 2 in the runIndex WHY-comment for why this re-stats every file
  // instead of reusing `currentFiles`' run-start walk snapshot, and why it
  // needs the lock at all (to not race a JIT write that is already in flight).
  await inStructureLock(async () => {
    // Files this run failed on are withheld: a manifest entry asserts "the
    // index reflects this file at this mtime", which is false for them. Leaving
    // the entry out makes the next run see the file as new and retry it, and —
    // because a file with no manifest entry is also what `measureFreshness`
    // counts as unindexed — keeps both status surfaces honest in the meantime.
    // A file that was never attempted (unchanged on an incremental run) is not
    // in `failedPaths` and keeps its entry, as it should.
    const freshEntries: FileEntry[] = currentFiles
      .filter((entry) => !failedPaths.has(entry.relativePath))
      .map((entry) => ({
        ...entry,
        ...readStampOr(entry),
      }));
    const newManifest = buildManifest(freshEntries);
    replaceJsonFile(manifestPath, newManifest);

    // Counting reads an index the size of the project (0.2 s for the 240,000
    // chunks of VS Code), after every edit. So an incremental run adds up what
    // it wrote. A file read again outside of a run is not in the sum: whoever
    // reports the number counts (`mast status`, `mast_status`).
    const chunkCount = options.incremental && stamp.kind === 'current'
      ? Math.max(0, stamp.meta.chunk_count + chunksAdded - chunksRemoved)
      : await chunkStore.chunkCount();
    const meta: IndexMeta = {
      schema_version: CURRENT_SCHEMA_VERSION,
      // The same constant the writer lease records as its identity, so the two
      // surfaces that name a build cannot drift apart (S-05).
      mast_version: CLI_VERSION,
      last_indexed: new Date().toISOString(),
      file_count: currentFiles.length,
      chunk_count: chunkCount,
      parse_errors: parseErrors > 0 ? parseErrors : undefined,
      write_errors: writeErrors > 0 ? writeErrors : undefined,
    };
    storeImportSettings(config.resolved_state_dir, importSettings);
    replaceJsonFile(join(config.resolved_state_dir, 'index.json'), meta);
  });

  phase.finalise = Date.now() - finaliseStart;

  // Read the tuning pragmas back BEFORE the connection closes — they are
  // connection-scoped state, not file state, and are unrecoverable afterwards.
  const appliedPragmas = {
    cache_size: readPragmaValue(
      'cache_size',
      (await sql<Record<string, unknown>>`PRAGMA cache_size`.execute(db)).rows,
    ),
    mmap_size: readPragmaValue(
      'mmap_size',
      (await sql<Record<string, unknown>>`PRAGMA mmap_size`.execute(db)).rows,
    ),
  };

  await db.destroy();
  // SqliteChunkStore (default path) wraps this same `db` connection (§15.1) —
  // no separate handle to close. `chunkStoreOverride`, when supplied, is
  // owned by the caller regardless.

  return {
    // Files skipped = never-parsed (mtime unchanged) + parsed-but-stable.
    filesIndexed,
    filesSkipped: currentFiles.length - toIndex.length + filesStable,
    chunksAdded,
    chunksRemoved,
    parseErrors,
    writeErrors,
    staleWriteRejections,
    // Drained, not read: the resolver is cached for the process lifetime and
    // serves every run, so each run must clear what it reported.
    miscasedImports: getImportResolver(config.resolved_project_root).drainMiscased(),
    edgeRepairsPending,
    ...(unfinished === undefined ? {} : { unfinished }),
    filesReResolved,
    checkerResultsRemoved: { edges: checkerEdgesRemoved, verdicts: checkerVerdictsRemoved },
    durationMs: Date.now() - startMs,
    phaseMs: phase,
    appliedPragmas,
  };
}

/**
 * `left`, unless something else has linked one of its files since: a tool that
 * refreshed the file, or another process. Then what importers last saw is newer
 * than what `left` says, and a name gained and lost again since would be missed.
 */
async function stillUnfinished(db: Db, left: UnfinishedLinking | undefined): Promise<UnfinishedLinking | undefined> {
  if (left === undefined) return undefined;
  const unannounced = new Set(await listUnannouncedFiles(db));
  const gone = new Set(left.deleted);
  return [...left.memo.lookedAt].every((path) => unannounced.has(path) || gone.has(path)) ? left : undefined;
}

/**
 * True when `result` is equivalent to what is already stored for `filePath`, so
 * re-writing it would be redundant (§7.1). Conservative:
 *
 *  - bails (returns false) if the file has any `block` chunk, whose content is
 *    not captured by a symbol hash and so cannot be verified here;
 *  - requires the exact same set of chunk ids (catches additions, removals, and
 *    declarations that moved to a different line);
 *  - requires every stored chunk's CONTENT to match byte-for-byte;
 *  - requires every symbol's declaration_hash AND body_hash to match the stored
 *    symbol of the same name+line;
 *  - requires the stored `imports` rows to match module-for-module.
 *
 * Any mismatch — or any uncertainty — falls through to a full rewrite.
 *
 * D030 — WHY THE LAST TWO CHECKS EXIST. This function decides that a write can
 * be skipped, so its equivalence check must cover everything the write covers.
 * It originally compared chunk IDs and symbol hashes only, and neither moves
 * when an edit lands OUTSIDE every symbol body. An `import` statement always
 * does. `populateFile` writes the `imports` table, and a skipped file is also
 * never added to `edgeDataByFile`, so pass 2 never re-resolves its edges —
 * which made an import-only edit invisible in both places at once. It never
 * self-healed: the finalise phase stamps the manifest from a fresh re-stat of
 * EVERY walked file, written or not, so the next run did not see the file as
 * stale either. Measured: after moving a declaration and repointing its
 * importer, `mast index --incremental` reported `0 indexed, 2 skipped`, the
 * `imports` row still read `./alpha.js` after that path had stopped existing,
 * and `mast_callers` returned `verified_callers: []` for a function with a
 * live caller.
 *
 * Chunk IDs deliberately do NOT change on a content edit (`dedupeChunkIds`,
 * ast/extract.ts — `vectorKey` depends on that), so ID equality can never
 * stand in for content equality here.
 */
async function isFileUnchanged(
  db: ReturnType<typeof openDatabase>,
  chunkStore: ChunkStore,
  filePath: string,
  result: ReturnType<typeof extractFile>,
): Promise<boolean> {
  // `block` chunks carry no symbol hash, and `doc` chunks carry no symbols at
  // all — neither can be content-verified here, so both bail to a full rewrite.
  if (result.chunks.some((c) => c.chunk_type === 'block' || c.chunk_type === 'doc')) return false;

  // No row means nothing is stored to be equal to. A file that extracts to
  // nothing at all (a barrel of `export *` lines, a `.d.ts` holding one
  // reference directive) would otherwise pass every comparison below as
  // empty-against-empty, and a run that met it for the first time would never
  // write it (D079).
  const fileRow = await db
    .selectFrom('files')
    .select(['id', 'written_by'])
    .where('path', '=', filePath)
    .executeTakeFirst();
  if (fileRow === undefined) return false;

  // Rows another schema version wrote are not compared at all: the checks
  // below cover what this version knows can differ, and another version may
  // store differently something they do not read (D142).
  if (fileRow.written_by !== CURRENT_SCHEMA_VERSION) return false;

  // Star re-exports are written by the run (`insertReExportFiles`) and appear
  // in no chunk, symbol or import, so nothing below can see one change. They
  // are not compared, because the stored form is a resolved file id and the
  // parsed form is a specifier: a file that has any, or had any, is re-written.
  // Such files are barrels, so the write this gives up is a small one.
  if (result.starReExports.length > 0) return false;
  const storedReExport = await db
    .selectFrom('re_export_files')
    .select('to_file_id')
    .where('from_file_id', '=', fileRow.id)
    .limit(1)
    .executeTakeFirst();
  if (storedReExport !== undefined) return false;
  // A star that resolved to no file has no row above; it is recorded on its
  // own, and removing the statement has to remove that record (D133).
  const storedUnresolvedStar = await db
    .selectFrom('star_reexport_unresolved')
    .select('module')
    .where('file_id', '=', fileRow.id)
    .limit(1)
    .executeTakeFirst();
  if (storedUnresolvedStar !== undefined) return false;

  // Named re-exports, for the same reason (D089). `export { x } from './a.js'`
  // leaves a symbol with no hash, no chunk and no import row, so re-pointing it
  // at `./b.js` changes nothing compared below. Where it points lives only in
  // the edge it produces, which is written in pass 2 and only for a file that
  // was re-written.
  if (result.symbols.some((s) => s.kind === 'export')) return false;
  const storedMarker = await db
    .selectFrom('symbols')
    .select('id')
    .where('file_id', '=', fileRow.id)
    .where('kind', '=', 'export')
    .limit(1)
    .executeTakeFirst();
  if (storedMarker !== undefined) return false;

  // Structure: identical set of chunk ids, each carrying identical content.
  // The content comparison is what catches an edit outside every symbol body
  // — the import line, a top-level comment, a re-export (D030).
  const storedChunks = await chunkStore.getChunksByFilePath(filePath);
  if (storedChunks.length !== result.chunks.length) return false;
  const storedContentById = new Map(storedChunks.map((c) => [c.chunk_id, c.content]));
  if (!result.chunks.every((c) => storedContentById.get(c.chunk_id) === c.content)) return false;

  // Content: identical symbol hash signature.
  const storedSymbols = await db
    .selectFrom('symbols as s')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['s.name', 's.line', 's.declaration_hash', 's.body_hash', 's.is_exported'])
    .where('f.path', '=', filePath)
    .execute();

  if (symbolSignature(result.symbols) !== symbolSignature(storedSymbols)) return false;

  // Imports: an import statement can sit outside every chunk entirely (a file
  // whose only chunks are its declarations, with `context_lines: 0`), so the
  // chunk-content check above does not subsume this one.
  const storedImports = await db
    .selectFrom('imports as i')
    .innerJoin('files as f', 'f.id', 'i.file_id')
    .select(['i.module', 'i.symbols', 'i.aliases', 'i.exported_as', 'i.is_external', 'i.resolved_path'])
    .where('f.path', '=', filePath)
    .execute();

  return importSignature(result.imports) === importSignature(storedImports);
}

/**
 * Order-independent signature of a file's import set, over exactly the columns
 * `populateFile` writes to `imports`. The extracted and stored shapes differ
 * (camelCase vs snake_case, boolean vs 0/1, array vs JSON text), so both are
 * normalised to one canonical string rather than compared field by field.
 */
function importSignature(
  imports: readonly {
    module: string;
    symbols?: readonly string[] | string;
    aliases?: Readonly<Record<string, string>> | string | null;
    exportedAs?: readonly string[];
    exported_as?: string | null;
    isExternal?: boolean;
    is_external?: number;
    resolvedPath?: string | null;
    resolved_path?: string | null;
  }[],
): string {
  return imports
    .map((i) => {
      const symbols = typeof i.symbols === 'string' ? i.symbols : JSON.stringify(i.symbols ?? []);
      // Local names are part of the row: `{ a as b }` to `{ a as c }` changes
      // no exported name and, far from any declaration, no chunk.
      const aliases = typeof i.aliases === 'string' ? i.aliases : JSON.stringify(i.aliases ?? null);
      // So is what the file exports the module as: `export { ns };` names no
      // declaration and can sit outside every chunk.
      const exportedAs = i.exported_as ?? (i.exportedAs === undefined ? '' : JSON.stringify(i.exportedAs));
      const external = i.isExternal ?? i.is_external === 1;
      const resolved = i.resolvedPath ?? i.resolved_path ?? '';
      return `${i.module}|${symbols}|${aliases === 'null' ? '' : aliases}|${exportedAs}|${external ? 1 : 0}|${resolved}`;
    })
    .sort()
    .join('\n');
}

/**
 * Order-independent signature of a symbol set's identity + stability hashes.
 * The export flag is part of it: `export { foo };` can sit far below `foo`,
 * outside its chunk and its hashes, and still decides the flag (D132).
 */
function symbolSignature(
  symbols: readonly { name: string; line: number; declarationHash?: string | null; declaration_hash?: string | null; bodyHash?: string | null; body_hash?: string | null; isExported?: boolean; is_exported?: number }[],
): string {
  return symbols
    .map((s) => {
      const decl = s.declarationHash ?? s.declaration_hash ?? '';
      const body = s.bodyHash ?? s.body_hash ?? '';
      const exported = s.isExported ?? s.is_exported === 1;
      return `${s.name}|${s.line}|${decl}|${body}|${exported ? 1 : 0}`;
    })
    .sort()
    .join('\n');
}

// ---------------------------------------------------------------------------
// Freshness diagnostics (mast_status, `mast status`)
// ---------------------------------------------------------------------------

/**
 * Derive the `freshness_cause` discriminator (§9 mast_status) from the measured
 * freshness. Stage 7.2 (IMPLEMENTATION_PLAN.md "Stage 7: Vector-store
 * deletion") dropped the second parameter this used to take
 * (`pendingEmbeddings`) along with the `'embedding_backlog'`/`'both'` cases —
 * the Phase 2 embedder that could produce a backlog distinct from Phase 1
 * staleness was excised in Stage 7.1, so a two-cause signature asserted a
 * distinction the code could no longer draw.
 *
 * It took the bare total from then until 2026-09-01 (D049), which asserted the
 * opposite error: `'phase1_stale'` for any non-zero count, including counts
 * with no stale file in them at all. It now takes the whole measurement,
 * because every distinction it draws is one `measureFreshness` already counted.
 *
 * `root_mismatch` is tested first and is the only compound condition. Let
 * `matched` be the files on disk the index actually knows (`walked -
 * unindexed`); the index describes a different tree when it disagrees with this
 * one in *both* directions more than it agrees in either — more unknown files
 * here than known ones, and more files listed that are absent than known ones.
 *
 * Both halves are load-bearing, and each excludes a different neighbour:
 * dropping the `unindexed` half would call a mass deletion a root mismatch
 * (many `deleted`, but every remaining file still matches); dropping the
 * `deleted` half would call a never-indexed project one (everything unknown,
 * but the index claims no files elsewhere).
 *
 * Stated as strict majorities against `matched` rather than as a ratio against
 * a tuned constant, and deliberately NOT as `unindexed === walked`: that was the
 * first form, and on the 1822-file index this was written for it did not fire,
 * because exactly one walked path coincidentally matched an indexed one and
 * `1569 === 1570` is false. A guard that a single accidental collision defeats
 * is the shape this ledger calls S-02.
 *
 * It is decided from counted content rather than by comparing the project root
 * against the one in the persisted state config: that path is recorded from a
 * previous process and is meaningless under the shared-volume mounts
 * `pickStateConfigCustomization` exists to survive.
 *
 * The remaining three are ordered by what a caller should do about them, not by
 * size: `phase1_stale` first because it is the one JIT re-parse silently
 * corrects on read, so it is the least alarming reading of a mixed count. The
 * exact split always travels beside it in `stale_breakdown`.
 */
export function freshnessCause(freshness: IndexFreshness): FreshnessCause {
  // Last in order of alarm: every file is indexed and current, and only
  // answers drawn from edges are affected.
  if (freshness.total === 0) return freshness.pendingEdgeRepairs > 0 ? 'edge_repair_pending' : null;
  const matched = freshness.walked - freshness.unindexed;
  if (freshness.unindexed > matched && freshness.deleted > matched) return 'root_mismatch';
  if (freshness.stale > 0) return 'phase1_stale';
  if (freshness.unindexed > 0) return 'unindexed_files';
  return 'deleted_files';
}

/**
 * The contents of `index.json`, or null when there is none or it cannot be
 * read. A caller that has to tell those two apart, or to compare the version
 * with this binary's, uses `readIndexStamp`.
 */
export function loadIndexMeta(stateDir: string): IndexMeta | null {
  const stamp = readIndexStamp(stateDir);
  return stamp.kind === 'absent' || stamp.kind === 'unreadable' ? null : stamp.meta;
}

/**
 * Rewrite `index.json` after the index was emptied for a rebuild. It keeps the
 * name of the version that built the old index, so a rebuild that dies is
 * started again by the next run, and it says nothing is indexed, which is
 * true and is what `assertServableIndex` refuses to serve without a reindex.
 *
 * It carries no `mast_version`, deliberately. The schema name is kept for the
 * retry above; a build name would be a claim about an index that has nothing in
 * it, and `mast_status` would report a build beside a zero file count. Absent is
 * what the stamp means: no build wrote what is here.
 */
export function markIndexCleared(stateDir: string, stamped: IndexMeta): void {
  writeIndexMeta(stateDir, {
    schema_version: stamped.schema_version,
    last_indexed: null,
    file_count: 0,
    chunk_count: 0,
  });
}

/** Write `index.json` to the state directory. */
export function writeIndexMeta(stateDir: string, meta: IndexMeta): void {
  replaceJsonFile(join(stateDir, 'index.json'), meta);
}
