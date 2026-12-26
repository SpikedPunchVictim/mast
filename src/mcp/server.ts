import { isDeepStrictEqual } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CURRENT_SCHEMA_VERSION, type ResolvedConfig } from '../store/config.js';
import { createFileWriterLease, type WriterLease } from '../store/writer-lease.js';
import { createWriterRole } from './writer-role.js';
import { openDatabase } from '../graph/db.js';
import { SqliteChunkStore, type ChunkStore } from '../store/sqliteChunkStore.js';
import { watchIndexFile } from '../store/index-file.js';
import { runIndex, isIndexRunInFlight, stopWaitingForOtherRuns, loadIndexMeta, BACKGROUND_EDGE_REPAIR_BUDGET_MS } from '../indexer/index.js';
import { startWatchMode, type WatchHandle } from '../indexer/watcher.js';
import { leaveNowOnSecondSignal, leaveWhenWorkIsDone, signalHandler } from './shutdown.js';
import { deferSignalExitToOwner } from '../store/lock.js';
import { bootstrapState } from './startup.js';
import { readIndexStamp } from '../store/index-stamp.js';
import type { AppContext } from './context.js';
import { createFreshnessProbe, type FreshnessProbe } from './freshness-probe.js';
import { registerAllTools } from './register-tools.js';
import { createCaptureServer } from './capture-server.js';
import { createIndexDrain, createIndexRecords, createIndexSync, openServedRoot } from './root-index.js';
import { createTurns } from './turns.js';
import { createWorktreePreparer } from './worktree-preparer.js';
import { registerRoutedTools } from './root-routing.js';
import { createServedRoots } from './served-roots.js';
import { CLI_VERSION } from '../cli/version.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';

// ---------------------------------------------------------------------------
// M6 Part A (eval/GITNEXUS_COMPARISON.md §13.8 item 4): refuse to serve only
// where nothing can EVER fill the index — see assertServableIndex below.
// ---------------------------------------------------------------------------

/**
 * Thrown by {@link assertServableIndex} when `mast serve --no-startup-reindex`
 * targets a state directory that has never completed an index run. Extends
 * `Error` per project convention (never throw a plain string/object) —
 * mirrors `cli/query.ts`'s `QueryError` precedent for a typed, CLI-surfaced
 * failure mode.
 */
export class NeverIndexedError extends Error {}

/**
 * Constructs the MCP server with its handshake identity. Split from `serve` so the
 * `initialize` result can be tested without opening SQLite or stdio. The version comes
 * from the manifest, not a literal (shape S-05); `instructions` is what a client shows
 * the model before it has chosen a tool.
 */
export function createMastServer(): McpServer {
  return new McpServer(
    { name: 'mast', version: CLI_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
}

/**
 * True when `config.resolved_state_dir` has never completed an index run:
 * either `graph.db` itself is absent (nothing has ever opened the database),
 * or `index.json` reports zero chunks AND a null/absent `last_indexed` (the
 * database was opened — e.g. by a prior aborted run — but no index write
 * ever landed). Read via `loadIndexMeta` (`indexer/index.ts`), the same
 * unvalidated `JSON.parse` reader every other `index.json` consumer uses.
 *
 * Deliberately NOT "chunk_count === 0" alone — a state dir indexed over a
 * genuinely empty file set (no matching files) still writes a live
 * `graph.db` and `index.json` with `last_indexed` set. That is Part B's
 * territory
 * (`mcp/tools/_helpers.ts`'s `isIndexEmpty`), not Part A's: the index CAN be
 * queried honestly (with `index_empty: true`), it just has nothing in it.
 * This function only fires for the state that will NEVER produce anything
 * different, because nothing (that this server process controls) is ever
 * going to index it.
 *
 * MUST be called before `openDatabase` runs (`serve()`'s Step 2, below):
 * `openDatabase` creates `graph.db` with an empty schema as a side effect of
 * opening a missing file (`graph/db.ts`), which would flip this check to
 * "not absent" a moment later — the same ordering hazard `cli/query.ts`'s
 * `runQuery` already documents for its own graph.db existence check.
 */
function isNeverIndexed(config: ResolvedConfig): boolean {
  const graphDbPath = join(config.resolved_state_dir, 'graph.db');
  if (!existsSync(graphDbPath)) return true;
  const meta = loadIndexMeta(config.resolved_state_dir);
  return (meta?.chunk_count ?? 0) === 0 && (meta?.last_indexed ?? null) === null;
}

/**
 * Refuse to start serving when nothing can ever fill the index (M6 Part A).
 *
 * A blanket "refuse whenever the state dir is empty" is wrong: §7.4's
 * startup ladder LEGITIMATELY serves from an empty state dir while Step 4's
 * background reindex fills it in — that window is the designed SDD
 * container flow and must keep working untouched. This function is a no-op
 * whenever the startup reindex is enabled (the default) — see the early
 * return below — so it can never gate or delay that path.
 *
 * The refusal fires only for the one combination where an empty index can
 * NEVER be filled by this server process: `--no-startup-reindex` disables
 * the one mechanism that would have filled it, permanently pinning every
 * query at `{"results":[]}` — indistinguishable from "symbol doesn't exist",
 * the exact ambiguity M6 (`eval/GITNEXUS_COMPARISON.md` §13.8 item 4) names.
 * Part B (`mcp/tools/_helpers.ts`'s `isIndexEmpty`, consumed by every read
 * tool) covers the legitimate empty window this function deliberately
 * leaves alone.
 *
 * The same holds for an index an older schema built: nothing at startup
 * empties it (D243), every read refuses it, and nothing would rebuild it.
 *
 * @throws NeverIndexedError naming the state dir and suggesting `mast init`
 * / `mast index`, or dropping `--no-startup-reindex`.
 */
export function assertServableIndex(
  config: ResolvedConfig,
  options: { readonly noStartupReindex?: boolean },
): void {
  if (options.noStartupReindex !== true) return;
  // Startup no longer empties an index another schema built (D243); every read
  // refuses its rows, and with no startup reindex nothing would rebuild it.
  const stamp = readIndexStamp(config.resolved_state_dir);
  if (stamp.kind === 'older') {
    throw new NeverIndexedError(
      `mast serve: the index in state directory "${config.resolved_state_dir}" was built by schema ` +
      `${stamp.meta.schema_version} and this mast reads ${CURRENT_SCHEMA_VERSION}, and --no-startup-reindex ` +
      'disables the startup reindex that would rebuild it. Run `mast index` against this state directory ' +
      'first, or drop --no-startup-reindex.',
    );
  }
  if (!isNeverIndexed(config)) return;
  throw new NeverIndexedError(
    `mast serve: state directory "${config.resolved_state_dir}" has never been indexed, and ` +
    '--no-startup-reindex disables the startup reindex that would normally fill it — every ' +
    'query would return {"results":[]} forever, indistinguishable from "symbol doesn\'t exist". ' +
    'Run `mast init` or `mast index` against this state directory first, or drop --no-startup-reindex.',
  );
}

// ---------------------------------------------------------------------------
// Startup ladder (§7.4)
// ---------------------------------------------------------------------------

/**
 * Run an incremental/full index pass and then correct the cached freshness
 * count, which that pass has just made wrong.
 *
 * Extracted from `serve` because the ordering here is the whole contract and it
 * was previously expressed three times in three closures, one of which got it
 * wrong (D060): the invalidate must be in a `finally`. A reindex that FAILS is
 * the case where the cached count is most likely to be stale and most costly to
 * keep — the watcher only fired because files on disk changed, and `runIndex`
 * losing `structure.lock` to a concurrent writer is an ordinary outcome, not an
 * exceptional one. Invalidating only on success leaves `mast_search` reporting
 * a pre-change count as authoritative for a full TTL, and after
 * `maxConsecutiveFailures` the watcher drops the batch, so nothing retries.
 *
 * Errors propagate deliberately. `WatchScheduler` needs the rejection to
 * requeue the batch, and the startup path wants to warn on its own terms; a
 * function that both corrects the cache and swallows the failure would give
 * neither caller what it needs.
 *
 * @param prime `true` measures immediately (startup, so the first search of the
 *   session has a real answer instead of `null`); `false` leaves the next
 *   `peekUnindexed` to schedule it, which is right for a watch batch that may
 *   be one of many in a burst.
 */
export async function reindexAndRemeasure(
  config: ResolvedConfig,
  freshness: FreshnessProbe,
  options: {
    readonly incremental: boolean;
    readonly prime?: boolean;
    /** §4.4 DI seam: tests drive the failure path without standing up a writer. */
    readonly runIndexFn?: (config: ResolvedConfig, opts: { incremental: boolean; edgeRepairBudgetMs: number }) => Promise<unknown>;
  },
): Promise<void> {
  const run = options.runIndexFn ?? runIndex;
  try {
    // Nobody is waiting on this run, so it stops resolving importers again at
    // the budget and leaves the rest recorded for `mast_reindex`.
    await run(config, { incremental: options.incremental, edgeRepairBudgetMs: BACKGROUND_EDGE_REPAIR_BUDGET_MS });
  } finally {
    freshness.invalidate();
    if (options.prime === true) freshness.refresh();
  }
}

export interface ServeOptions {
  readonly config: ResolvedConfig;
  /**
   * Resolves the settings again, as they are on disk now. Read for each question
   * and each watched change, so an edit of `mast.config.json` needs no restart
   * (D374). Default: the settings never change.
   */
  readonly readSettings?: () => ResolvedConfig;
  /** Skip the startup incremental reindex (not recommended). */
  readonly noStartupReindex?: boolean;
  /**
   * Watch source files and incrementally reindex on change (§11.4).
   *
   * `undefined` means watch. `mast serve` always says: it watches only outside a
   * git repository, or with `--watch` (ADR 024, T-9). A watcher holds one stream
   * on the tree for as long as the session lives, and twenty sessions held
   * twenty; a comparison at each question holds nothing between them.
   *
   * Set `false` and each query brings the index up to date first instead: see
   * {@link refreshesOnQuery}. One or the other is needed. JIT staleness only
   * re-parses files the index already knows, so with neither a file CREATED
   * during a session is invisible to every read tool.
   * Watcher construction failures degrade to serving without it.
   *
   * Only the writer runs the watcher (ADR 021), so this flag is what a writer
   * is allowed to do, not what every server does.
   */
  readonly watch?: boolean;
  /**
   * Answer from the index exactly as it is: no refresh at a question where
   * nothing watches. Only `--no-watch --no-startup-reindex` together ask for it.
   */
  readonly servesIndexAsIs?: boolean;
  /**
   * The writer lease for this state directory (ADR 021). Defaults to the file
   * lease, which only one server per state directory can hold. Injection seam
   * for tests, which pass a fake instead of taking real files.
   */
  readonly writerLease?: WriterLease;
  /**
   * Milliseconds between lease attempts while another server holds the lease.
   * Default {@link DEFAULT_LEASE_RETRY_MS}. Injection seam for tests.
   */
  readonly leaseRetryMs?: number;
}

/** Default interval between writer-lease attempts (ADR 021, decision 3). */
export const DEFAULT_LEASE_RETRY_MS = 5_000;

/**
 * What a server says when it loses the writer lease. A server that does not
 * watch never waits for the lease again (ADR 021, decision 8), so saying it
 * "waits" would be false (D260).
 */
export function lostWriterLeaseMessage(watches: boolean): string {
  return watches
    ? '[mast] writer: lost the writer lease, stopped watching and waiting for it again'
    : '[mast] writer: lost the writer lease; this server does not watch, so it does not wait for it again';
}

/**
 * Reads the settings before a watch batch, which stops the watching if they changed.
 *
 * Settings that cannot be read leave those in force for the batch: every question
 * already reports the broken file, and a batch that fails three times is dropped,
 * so once the file is put back the answers would miss the edits (D396).
 */
export function readSettingsForBatch(readSettings: () => unknown): void {
  try {
    readSettings();
  } catch (err) {
    process.stderr.write(`[mast] watch: going on with the settings in force: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

/** What {@link releaseLeaseAfterStartupIfNotWatching} needs. */
export interface StartupLeaseOptions {
  /** `watch` as serve() resolved it: `false` unless `--watch` was passed. */
  readonly watch: boolean;
  /** The startup work. Must settle whether or not it succeeded. */
  readonly startup: Promise<void>;
  /** Gives the writer lease back for good. Never rejects (see `WriterRole.release`). */
  readonly release: () => Promise<void>;
}

/**
 * A server that will not watch holds the writer lease only for its startup work
 * (D247). The lease is what decides which server watches (ADR 021), so a
 * non-watching server that kept it would stop every later watching server from
 * ever watching, and nothing would index files created after that point.
 *
 * Both outcomes release. `startStartupReindex` reports its own failure, and a
 * failed run is no reason to keep the lease: it is what blocks a watcher. A
 * watching server is untouched and keeps the lease.
 */
export function releaseLeaseAfterStartupIfNotWatching(options: StartupLeaseOptions): void {
  if (options.watch) return;
  void options.startup.then(() => options.release(), () => options.release());
}

/**
 * Whether each question brings the index up to date first (ADR 024, T-9): where
 * nothing watches, unless the index was asked for exactly as it is.
 */
export function refreshesOnQuery(options: Pick<ServeOptions, 'watch' | 'servesIndexAsIs'>): boolean {
  return options.watch === false && options.servesIndexAsIs !== true;
}

/**
 * Run the MAST MCP server.
 *
 * Implements the startup ladder from §7.4 (Step 4's embed half was excised in
 * Stage 7.1, IMPLEMENTATION_PLAN.md "Stage 7: Vector-store deletion"):
 *   Step 1 — bootstrap state directory (< 1s)
 *   Step 2 — schema version check + open DB (< 2s)
 *   Step 3 — open MCP transport, register tools, accept connections (< 1s)
 *   Step 4 — background incremental reindex (async)
 */
export async function serve(options: ServeOptions): Promise<void> {
  const { config } = options;

  // ── Steps 1–2: bootstrap state dir + schema-version guard ─────────────────
  // On a schema-version change this asks for a full reindex, which the writer's
  // run makes after emptying the index under the lock (D243). Any orphaned
  // lance/embed_cache/ left by a pre-Stage-7 state dir is removed here. See §7.4.

  const { needsFullReindex } = await bootstrapState(config, { seedWorktree: options.noStartupReindex !== true });

  // M6 Part A: refuse before openDatabase (which would create graph.db as a
  // side effect and mask the never-indexed state this check exists to catch)
  // — see assertServableIndex's docstring above for the full ordering hazard.
  assertServableIndex(config, { noStartupReindex: options.noStartupReindex });

  const db = openDatabase(config.resolved_state_dir);
  const isOnDisk = watchIndexFile(config.resolved_state_dir);

  // M1 (eval/GITNEXUS_COMPARISON.md §15.1): chunks live in graph.db's
  // `chunks` table — `SqliteChunkStore` wraps the same `db` connection every
  // tool below already uses.
  const chunkStore: ChunkStore = new SqliteChunkStore(db);

  // ── Step 3: open MCP transport and register tools ─────────────────────────

  // Freshness signal for `mast_search`'s `unindexed_files` warning. Created
  // before the tools are registered because handlers capture `ctx` at
  // registration; primed below so the first search of a session already has a
  // real answer rather than `null`.
  const freshness = createFreshnessProbe(config, db);

  // Declared here rather than beside the watcher below because `ctx` reads it: what
  // a watch holds is only knowable while one is held, and `mast_status` asks at call
  // time (D158).
  let watchHandle: WatchHandle | null = null;

  const keptRecords = createIndexRecords();
  const ctx: AppContext = {
    db,
    chunkStore,
    config,
    sessionId: randomUUID(),
    freshness,
    keptRecords,
    refreshesOnQuery: refreshesOnQuery(options),
    watch: { watchedPathCount: () => watchHandle?.watchedPathCount() ?? null },
  };

  // A background run leaves the files it had no time for on the waiting list.
  const turns = createTurns();
  const repairDrain = createIndexDrain(config, turns, keptRecords);

  const sync = refreshesOnQuery(options)
    ? createIndexSync(config, db, freshness, repairDrain, turns, () => startupRun, keptRecords)
    : null;
  let startupRun = Promise.resolve();
  const capture = createCaptureServer();
  registerAllTools(capture.server, ctx);
  const others = createServedRoots((other) => openServedRoot(other, turns, {
    // The home index, made again since: the user asked for that one to be served as it is.
    servesAsIs: options.servesIndexAsIs === true && other.resolved_project_root === config.resolved_project_root,
  }));
  const preparer = sync === null
    ? null
    : createWorktreePreparer({ homeConfig: config, others, turns, onWarn: (message) => { process.stderr.write(`${message}\n`); } });

  // Set once the settings differ from those this server started with. Its own
  // index and watcher are then done: what they do would undo the new settings,
  // and `others` serves this checkout from then on (D374).
  let isRetired = false;
  const readSettings = (): ResolvedConfig => {
    const now = options.readSettings?.() ?? config;
    if (!isRetired && !isDeepStrictEqual(now, config)) {
      isRetired = true;
      if (watchHandle !== null) {
        process.stderr.write('[mast] watch: the settings changed, so watching stopped; each question now compares the files on disk with the index\n');
        void stopWatcher();
      }
    }
    return now;
  };

  const server = createMastServer();
  registerRoutedTools(server, {
    home: {
      tools: capture.tools,
      beforeQuery: (reads) => sync === null ? Promise.resolve(true) : turns.awaited(() => sync.beforeQuery(reads)),
      prepare: () => sync?.prepare() ?? Promise.resolve(),
      isOnDisk: () => !isRetired && isOnDisk(),
      close: () => Promise.resolve(),
    },
    homeConfig: config,
    readSettings,
    others,
    turns,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // ── Optional --watch mode (§11.4) ──────────────────────────────────────────
  // Started after the transport so a watcher failure can never block serving.
  // Each batch is one incremental Phase 1 (same structure.lock path as
  // mast_reindex). JIT staleness handling (§9.0) already guarantees read
  // correctness; watch mode only keeps the FTS/graph index fresh between reads.
  // Only the writer runs it (ADR 021): see the writer role below.


  // Set once shutdown has begun, so a writer step that finishes late starts no watcher.
  let leaving = false;
  const startWatcher = (): void => {
    if (options.watch === false || leaving || isRetired || watchHandle !== null) return;
    try {
      watchHandle = startWatchMode({
        config,
        runBatch: async (paths) => {
          readSettingsForBatch(readSettings);
          if (isRetired) return;
          process.stderr.write(`[mast] watch: reindexing after ${paths.length} change(s)\n`);
          // Not primed: a burst of saves produces a burst of batches, and the
          // next `peekUnindexed` will schedule one measurement for all of them.
          await reindexAndRemeasure(config, freshness, { incremental: true });
          repairDrain.start();
        },
        onWarn: (message) => process.stderr.write(`${message}\n`),
        // The success path now announces itself, because the failure path
        // always did: `startWatchMode`'s EMFILE degradation writes a warning,
        // so before this line silence meant "watching", "not watching yet" and
        // "watcher failed to start" alike, and an operator could not tell which
        // (D061). Emitted once, after the backend's subscription goes live, a settle
        // period and a reconciliation pass (D067): files changed before the pass are
        // queued for reindex, and the OS watch has had the settle period to go
        // live. It is not a guarantee: a watch that goes live later than that is
        // still a gap, and nothing proves liveness.
        onReady: () => process.stderr.write('[mast] watch: watching for changes\n'),
      });
    } catch (err) {
      // Degrade gracefully (EMFILE, permissions, …) — serve without watch.
      process.stderr.write(`[mast] watch: failed to start watcher, continuing without --watch: ${String(err)}\n`);
    }
  };

  const stopWatcher = async (): Promise<void> => {
    const handle = watchHandle;
    if (handle === null) return;
    watchHandle = null;
    // `close` never rejects (see `WatchHandle.close`), so this cannot end serving.
    await handle.close();
  };

  // ── Step 4: background reindex ────────────────────────────────────────────

  // Resolves once the run has finished, and never rejects: a failure is reported here.
  const startStartupReindex = async (): Promise<void> => {
    try {
      // Measured AFTER the reindex, in the same background task: a probe run
      // before it would race the indexer and cache a count that the very next
      // moment invalidates. On the failure path the correction is the more
      // important half — the index is behind and nothing else will say so —
      // which is why it lives in `reindexAndRemeasure`'s `finally`.
      await reindexAndRemeasure(config, freshness, { incremental: !needsFullReindex, prime: true });
      repairDrain.start();
    } catch (err) {
      process.stderr.write(`[mast] startup indexing failed: ${String(err)}\n`);
    }
  };

  // The startup work of a server that did not take over: the reindex, or
  // under --no-startup-reindex only a measurement of the drift the user chose to keep.
  const startStartup = (): Promise<void> => {
    if (options.noStartupReindex) {
      freshness.refresh();
      return Promise.resolve();
    }
    startupRun = startStartupReindex();
    return startupRun;
  };

  // A server that takes the lease after startup missed every change made while
  // another server watched, so it catches up before its watcher starts (ADR 021,
  // decision 3). Failure is reported and the watcher starts anyway: the watcher
  // is what keeps the index moving from here on.
  const catchUpAfterTakeover = async (): Promise<void> => {
    try {
      await reindexAndRemeasure(config, freshness, { incremental: true, prime: true });
      repairDrain.start();
    } catch (err) {
      process.stderr.write(`[mast] writer takeover: catch-up reindex failed: ${String(err)}\n`);
    }
  };

  // ── Writer role (ADR 021) ─────────────────────────────────────────────────
  // One server per state directory writes in the background. The role holds
  // the lease, or polls for it, and calls these hooks when it becomes or stops
  // being the writer. Every server answers reads whatever its role.

  const writerRole = createWriterRole({
    lease: options.writerLease ?? createFileWriterLease({
      stateDir: config.resolved_state_dir,
      identity: { mast_version: CLI_VERSION, schema_version: CURRENT_SCHEMA_VERSION },
    }),
    retryMs: options.leaseRetryMs ?? DEFAULT_LEASE_RETRY_MS,
    // A server that does not watch polls only until its one hold (D258), and it
    // is not a takeover when it gets the lease from a poll: that hold is its startup work.
    acquireOnce: options.watch === false,
    onWriterStart: async (source) => {
      if (source === 'takeover') {
        process.stderr.write('[mast] writer: took the writer lease, catching up before watching\n');
        await catchUpAfterTakeover();
      } else {
        const startup = startStartup();
        // Worktrees are copied from this checkout's index, so its own run goes first.
        void startup.then(() => preparer?.start());
        releaseLeaseAfterStartupIfNotWatching({
          watch: options.watch !== false,
          startup,
          release: () => writerRole.release(),
        });
      }
      startWatcher();
    },
    onWriterStop: () => {
      process.stderr.write(`${lostWriterLeaseMessage(options.watch !== false)}\n`);
      void stopWatcher();
    },
    warn: (message) => process.stderr.write(`${message}\n`),
  });

  // Once the client is gone (stdin close) or a signal arrives, the process is ended
  // in order: the watcher is closed, an index run in flight is waited for, the index
  // is closed, and then `process.exit`. The exit is explicit rather than left to the
  // event loop — on a signal the MCP transport is still open. See
  // `leaveWhenWorkIsDone`.
  // Attached once, here, rather than when a watcher starts: a takeover's catch-up
  // reindex can be running before any watcher exists, and a client that leaves
  // then must still be waited for, not left to a process that never exits.
  // Attached whether or not the server watches: its startup run is writer work
  // too, and it must end the same way (D246).
  let leaveStarted = false;
  const leave = (): void => {
    if (leaveStarted) return;
    leaveStarted = true;
    leaving = true;
    // Before anything waits for this server's runs: one may be in line behind another process's.
    stopWaitingForOtherRuns();
    void leaveWhenWorkIsDone({
      // The role stops polling first, so no attempt takes the lease during the
      // wait for an index run. The lease is released last, in `closeIndex`, so
      // no other server starts writing while this one's run is still in flight.
      closeWatcher: async () => {
        writerRole.stop();
        await stopWatcher();
        await sync?.stop();
        // Told first, so it opens none after the rest are closed; closing them ends what it waits for.
        const preparerStopped = preparer?.stop();
        await others.closeAll();
        await preparerStopped;
        await repairDrain.stop();
      },
      isIndexing: isIndexRunInFlight,
      wait: () => new Promise((resolve) => { setTimeout(resolve, 50); }),
      closeIndex: async () => {
        await writerRole.release();
        await db.destroy();
      },
      warn: (message) => process.stderr.write(`${message}\n`),
      exit: (code) => process.exit(code),
    });
  };
  // This leave ends the process in order, so the signal handler in lock.ts must
  // not exit it first (D246).
  deferSignalExitToOwner();
  process.stdin.on('close', leave);
  // `on`, not `once`: a second signal must still reach this handler. It was
  // `once`, so the second one fell through to signal-exit, which killed the
  // process by the signal and left writer.json and a WAL behind (D259).
  const onSignal = signalHandler({
    first: leave,
    second: () => {
      void leaveNowOnSecondSignal({
        releaseLease: () => writerRole.release(),
        warn: (message) => process.stderr.write(`${message}\n`),
        exit: (code) => process.exit(code),
      });
    },
  });
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);

  // A server that does not watch polls for the lease until it has held it once
  // (acquireOnce, D258). stop() before start() is not used: that would make its
  // one attempt the only one.
  await writerRole.start();
}
