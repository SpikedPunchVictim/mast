import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../graph/db.js';
import { faceOf, filesKeepingLinks, type StillRight } from '../graph/file-face.js';
import type { ResolvedConfig } from '../store/config.js';
import { extractFile } from '../ast/extract.js';
import { populateFile, withBoundedWriteWait } from '../graph/populate.js';
import { isRetryableBusySnapshot } from '../graph/busy.js';
import { ctimeToStore, hasChanged, readDiskStamp, type DiskStamp } from '../store/file-stamp.js';
import { isStateDirOutsideWorktree, stateDirOutsideWorktreeMessage } from '../store/worktree.js';
import {
  newEdgeRepairMemo,
  rememberBeforeRemoval,
  repairEdgesAfterWrites,
  type ReResolveRecords,
} from '../indexer/edge-repair.js';

// ---------------------------------------------------------------------------
// F13 — SQLITE_BUSY_SNAPSHOT retry classification
// ---------------------------------------------------------------------------

/**
 * Bounded retry count for `populateFile` under a busy snapshot. Chosen small
 * (1 retry = 2 attempts total) because each retry opens a brand-new
 * transaction — either the contention has cleared and the retry succeeds
 * immediately, or the file is under sustained concurrent write pressure and
 * further retries just delay the `busy: true` fallback the TOCTOU policy
 * (§9.0) already exists to handle. No sleep between attempts: a stale
 * `SQLITE_BUSY_SNAPSHOT` needs a fresh transaction, not time, to resolve;
 * `SQLITE_BUSY` already got its own bounded wait inside `populateFile`'s own
 * `busy_timeout` (`IMMEDIATE_WRITE_BUSY_TIMEOUT_MS`, F11) before it ever
 * reaches this retry loop, so adding a second wait here would double-count
 * the same contention.
 */
const MAX_POPULATE_RETRIES = 1;

/**
 * How long one query-time refresh may spend resolving again the files that
 * only import from the refreshed one. Files left over are recorded as waiting
 * and reported on the response (`pending_edge_repairs`).
 *
 * A read tool's answer waits for this, so it is an eighth of what a background
 * run gets (`BACKGROUND_EDGE_REPAIR_BUDGET_MS`). At 3.8 to 6.4 ms per file
 * measured on n8n that is some 40 to 65 files
 * (adr/proposals/incremental-graph-correctness/spikes/s8-importer-repair-validation);
 * a starting value chosen by the user on 2026-10-06, not a measured optimum.
 */
export const QUERY_TIME_EDGE_REPAIR_BUDGET_MS = 250;

export interface StalenessCheckOptions {
  /** Overrides {@link QUERY_TIME_EDGE_REPAIR_BUDGET_MS}. */
  readonly edgeRepairBudgetMs?: number;
}

// ---------------------------------------------------------------------------
// F7 — stat-and-flag staleness for mast_search / mast_implementors (§9.0)
// ---------------------------------------------------------------------------

/**
 * Stat each of `filePaths` (deduplicated by the caller — see below) and
 * compare disk mtime against the `files` table's stored mtime, WITHOUT
 * acquiring `structure.lock` or re-parsing anything.
 *
 * `mast_search` and `mast_implementors` deliberately do NOT get the
 * JIT-refresh treatment `checkAndRefreshIfStale` gives single-file tools
 * (`mast_signature`, `mast_exports`, ...): both can return results spanning
 * dozens of files, and a naive per-result JIT refresh would mean up to ~50
 * `structure.lock` acquisitions on one call PLUS re-parsing files whose
 * content change could invalidate the ranking that already selected these
 * results (a result re-parsed mid-response could shift rank, gain/lose a
 * match, or change chunk boundaries entirely — `eval/GITNEXUS_COMPARISON.md`
 * §13.7). Stat-and-flag reports the discrepancy honestly without paying
 * that cost or contaminating the ranking: the agent is told the coordinates
 * may be off and can decide whether to re-verify.
 *
 * Returns the subset of `filePaths` to flag with `stale: true` (C1 split
 * this signal off the JIT-refresh tools' `file_busy_returning_stale_cache`
 * — no lock is ever taken here, so nothing is ever "busy" in that sense):
 * disk mtime different from the indexed mtime, OR the stat failed (file
 * deleted/renamed — its coordinates are definitely untrustworthy). A path
 * absent from the `files` table is left out of the returned set entirely —
 * there is nothing indexed to be stale against, so no signal is invented.
 */
export async function findStaleFiles(
  db: Db,
  config: ResolvedConfig,
  filePaths: readonly string[],
): Promise<ReadonlySet<string>> {
  if (filePaths.length === 0) return new Set();

  const rows = await db
    .selectFrom('files')
    .select(['path', 'mtime', 'ctime', 'size', 'content_hash'])
    .where('path', 'in', filePaths)
    .execute();

  const stale = new Set<string>();
  for (const row of rows) {
    try {
      const absPath = join(config.resolved_project_root, row.path);
      // Different, not newer: a replacement can carry an older mtime (D323).
      if (hasChanged(absPath, readDiskStamp(absPath), row)) stale.add(row.path);
    } catch {
      // File deleted/renamed since indexing — coordinates are definitely
      // untrustworthy, flag rather than silently omit.
      stale.add(row.path);
    }
  }
  return stale;
}

// ---------------------------------------------------------------------------
// JIT staleness detection and re-parse (§9.0)
// ---------------------------------------------------------------------------

export interface StalenessCheckResult {
  /** True if a JIT re-parse was successfully performed. */
  readonly refreshed: boolean;
  /**
   * True when the file was stale but the lock could not be acquired (file is
   * mid-write). Callers should set `file_busy_returning_stale_cache: true` on
   * affected result objects rather than throwing.
   */
  readonly busy: boolean;
}

/**
 * Said once per process. This condition holds for the whole session and this
 * function runs per read, and a line per read is a line nobody reads.
 */
let warnedStateDirOutsideWorktree = false;

function warnStateDirOutsideWorktreeOnce(config: ResolvedConfig): void {
  if (warnedStateDirOutsideWorktree) return;
  warnedStateDirOutsideWorktree = true;
  process.stderr.write(`[mast] not refreshing from disk: ${stateDirOutsideWorktreeMessage(config)}\n`);
}

/**
 * Check `filePath` for staleness by comparing disk mtime against
 * `storedMtime`. If stale, re-parse and persist it via {@link populateFile}
 * (10–50ms per spec §9.0).
 *
 * **F11 (`IMPLEMENTATION_PLAN.md` "Replace fail-fast advisory locking")
 * removed `structure.lock` from this path entirely.** Before F11, this
 * function acquired the lock (`maxRetries: 3, retryIntervalMs: 100`) before
 * re-parsing — but `structure.lock` was a single lock per state dir with no
 * file component (`store/lock.ts`'s `markerPath`), so a JIT re-parse of file
 * A blocked a JIT re-parse of file B despite touching disjoint rows. E7
 * measured this as 35–88.5% JIT failure rates under pure reader-vs-reader
 * concurrency (zero reindex running), which only gets worse as more agents
 * work concurrently. That contention class disappears by construction once
 * this path stops taking a lock at all: two JIT refreshes of different files
 * now run their (dominant-cost, per E7-r2) parse step fully in parallel, and
 * only briefly serialize on `populateFile`'s own short `BEGIN IMMEDIATE`
 * write (see that function's doc comment) — which also correctly governs the
 * ONE thing `structure.lock` was still protecting on this path: real
 * cross-connection SQLite contention (a concurrent reindex batch, or another
 * `mast serve` process). `structure.lock` itself is not deleted — coarse
 * writers (`mast index`, `mast_reindex`, the manifest/`index.json` phase, the
 * checker-resolver flush) still acquire it unchanged, because SQLite cannot
 * coordinate the plain-JSON manifest writes those callers also make.
 *
 * On a genuinely contended write (`populateFile`'s `BEGIN IMMEDIATE` losing
 * its own short `busy_timeout` wait, or a mid-write parse failure) returns
 * `{ busy: true }` so the caller can fall back to the TOCTOU policy — return
 * the stale chunk with `file_busy_returning_stale_cache: true`. Never throws
 * for these expected contention outcomes (§9.0).
 */
export async function checkAndRefreshIfStale(
  db: Db,
  config: ResolvedConfig,
  filePath: string,
  storedMtime: number,
  // Test-only injection point (§4.4 DI), mirroring `populateFile`'s own
  // `ChunkWriter` seam (`graph/populate.ts`) — lets F13's regression tests
  // (`mcp/__tests__/staleness.test.ts`) induce a genuine SQLITE_BUSY_SNAPSHOT
  // via a second real connection instead of mocking `populateFile` wholesale.
  populateFileImpl: typeof populateFile = populateFile,
  options: StalenessCheckOptions = {},
): Promise<StalenessCheckResult> {
  const absPath = join(config.resolved_project_root, filePath);
  let disk: DiskStamp;
  try {
    disk = readDiskStamp(absPath);
  } catch {
    // File deleted — nothing to refresh; callers handle missing results.
    return { refreshed: false, busy: false };
  }

  // Different, not newer: a replacement can carry an older mtime (D323).
  if (disk.mtime === storedMtime) {
    const stored = await db.selectFrom('files').select(['mtime', 'ctime', 'size', 'content_hash']).where('path', '=', filePath).executeTakeFirst();
    if (stored === undefined || !hasChanged(absPath, disk, stored)) return { refreshed: false, busy: false };
  }
  const ctime = ctimeToStore(disk);

  // A worktree writes only its own index (D279). This path bypasses `runIndex` —
  // it writes through `populateFile` directly — so it needs its own guard, or a
  // read that refreshes one file is the write that corrupts another checkout's
  // index. The read itself goes ahead from the stored rows, which is the point of
  // refusing the write rather than the command.
  if (isStateDirOutsideWorktree(config)) {
    warnStateDirOutsideWorktreeOnce(config);
    return { refreshed: false, busy: false };
  }

  // File is stale — re-parse and persist it. No lock acquisition here (F11,
  // see this function's doc comment) — `populateFile`'s own `BEGIN IMMEDIATE`
  // transaction is what now bounds and serializes the write.
  let result: ReturnType<typeof extractFile>;
  try {
    result = extractFile(absPath, config.resolved_project_root, config.context_lines, config.chunk_split_threshold, config.markdown_heading_depth);
  } catch {
    // TOCTOU: file mid-write, first parse attempt failed.
    await new Promise<void>((res) => setTimeout(res, 50));
    try {
      result = extractFile(absPath, config.resolved_project_root, config.context_lines, config.chunk_split_threshold, config.markdown_heading_depth);
    } catch {
      // Second attempt also failed — signal busy to caller.
      return { refreshed: false, busy: true };
    }
  }

  // populateFile writes chunks + FTS5 + graph rows in ONE SQLite transaction
  // (M1, §15.1) — no separate chunk-store call needed here any more (the
  // pre-M1 code wrote chunks to Lance in a step of its own, which — once
  // SQLite became the default chunk store — would have left a JIT refresh's
  // new chunk content invisible to every reader).
  //
  // F13: this call used to be unwrapped, so a SQLITE_BUSY_SNAPSHOT thrown
  // here escaped uncaught — bypassing the busy flag below and violating
  // §9.0's "do not throw" TOCTOU policy (52 real occurrences, E7-r2). F11's
  // `BEGIN IMMEDIATE` (`graph/populate.ts`) eliminates that specific failure
  // class at the source, but this retry-then-map loop stays as the backstop
  // §9.0 requires: `populateFile`'s own short `busy_timeout` can still be
  // legitimately exhausted under real contention, and that must map to
  // `{ busy: true }`, never propagate as a raw throw. A non-busy error is NOT
  // retried and NOT reclassified — it propagates immediately.
  const extract = (path: string): ReturnType<typeof extractFile> =>
    extractFile(join(config.resolved_project_root, path), config.resolved_project_root, config.context_lines, config.chunk_split_threshold, config.markdown_heading_depth);

  // The write below deletes this file's rows and, by cascade, every edge other
  // files hold into them. What is needed to put those back is read first
  // (D080). Read once: a write attempt that fails deletes nothing. When nothing
  // others can see of the file has changed, the write puts their edges back.
  const memo = newEdgeRepairMemo();
  const face = faceOf(result);
  let keeping: ReadonlyMap<string, StillRight> | undefined;
  const totalAttempts = MAX_POPULATE_RETRIES + 1;
  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    try {
      if (keeping === undefined) {
        const kept = await filesKeepingLinks(db, new Map([[filePath, face]]));
        await rememberBeforeRemoval(db, memo, [filePath], kept);
        keeping = kept;
      }
      const { written } = await populateFileImpl(db, {
        filePath,
        language: result.language,
        mtime: disk.mtime,
        ctime,
        size: result.size,
        contentHash: result.contentHash,
        partlyRead: result.partlyRead,
        chunks: result.chunks,
        imports: result.imports,
        symbols: result.symbols,
        identifierRows: result.identifierRows,
      }, {
        // Committed with the write: the file, whose own edges the write
        // deleted, and the files that held edges into it.
        face: { text: face, keepsLinks: keeping.get(filePath) },
        pendingEdgeRepairs: [filePath, ...memo.holders],
        replacesMtime: storedMtime,
      });
      // When the monotonic guard refused the write, another writer already
      // stored something newer, and that writer owns the edges.
      if (written) await repairEdgesOrLeaveThemWaiting(result);
      return { refreshed: true, busy: false };
    } catch (err) {
      if (!isRetryableBusySnapshot(err)) throw err; // not busy — surface distinctly, do not retry
      if (attempt === totalAttempts) return { refreshed: false, busy: true }; // retries exhausted
      // Retries remain — loop immediately, no sleep (see
      // MAX_POPULATE_RETRIES's WHY-comment: a stale snapshot needs a fresh
      // transaction, not time).
    }
  }

  /**
   * The file itself is current once `populateFile` returns, so a write in here
   * that loses to another writer is not a reason to call the refresh failed.
   * Every file not yet resolved is already recorded as waiting, the response
   * says so (`pending_edge_repairs`), and the next index run finishes them.
   */
  async function repairEdgesOrLeaveThemWaiting(records: ReResolveRecords): Promise<void> {
    try {
      // No structure lock on this path (F11), so another process can hold the
      // database; each write waits for it no longer than `populateFile`'s does.
      await withBoundedWriteWait(db, (conn) =>
        repairEdgesAfterWrites(conn, {
          memo,
          written: [{ filePath, edges: records.edges, starReExports: records.starReExports }],
          deleted: [],
          canReResolve: (path) => existsSync(join(config.resolved_project_root, path)),
          projectRoot: config.resolved_project_root,
          readRecords: (paths) => {
            const read = new Map<string, ReResolveRecords>();
            for (const path of paths) {
              try {
                read.set(path, extract(path));
              } catch {
                // mid-write; its edges into other files are left as they are
              }
            }
            return Promise.resolve(read);
          },
          budgetMs: options.edgeRepairBudgetMs ?? QUERY_TIME_EDGE_REPAIR_BUDGET_MS,
          inLock: (work) => work(),
        }));
    } catch (err) {
      if (!isRetryableBusySnapshot(err)) throw err;
    }
  }

  // Unreachable: the loop above always returns or throws on its final
  // iteration. TypeScript can't prove that from a `for` bound by a runtime
  // constant, so an explicit busy fallback keeps `noImplicitReturns`
  // satisfied without an `as never`.
  return { refreshed: false, busy: true };
}
