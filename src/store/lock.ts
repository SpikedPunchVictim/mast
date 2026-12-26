import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { createFileLockMetricsSink, type LockMetricsSink } from './lockMetrics.js';
import { ensureStateDir } from './state-dir.js';

/**
 * `structure` is held for one batch of writes at a time, so that others get a turn.
 * `run` is held for a whole index run, so that no two work on one index in turn (D349).
 * A run takes `run` first and `structure` inside it, never the other way round.
 */
export type LockType = 'structure' | 'run';

/**
 * proper-lockfile's staleness window. Exported so the writer lease (ADR 021)
 * judges staleness exactly as the `structure` lock does.
 */
export const STALE_MS = 10_000;

/**
 * Thrown when the lock was taken away while this process still believed it
 * held it — another process judged it stale and stole it, or the lock
 * directory was removed underneath us.
 *
 * It is thrown at RELEASE, not when the compromise is detected, because
 * proper-lockfile detects it inside an `fs.stat` callback on a timer: there is
 * no caller on the stack to receive it there, which is exactly why the
 * library's default handler (`onCompromised: (err) => { throw err; }`,
 * `lib/lockfile.js`) reached the process as an uncaught exception and killed
 * it — measured: `ECOMPROMISED ENOENT`, exit code 7, with no
 * `uncaughtException` handler anywhere in `src`.
 *
 * **What this does and does not fix.** It converts a process kill into a
 * failed operation the caller can retry, and it stops a run that was not
 * exclusive from reporting success. It does NOT stop the work already in
 * flight: by the time the compromise is detected, `fn` is mid-execution and
 * nothing here can interrupt it. Doing that needs an `AbortSignal` threaded
 * through `withLock` and honoured by every write phase, which is a design
 * change, not a patch. The exposure is bounded: SQLite writes go through
 * `populateFile`'s `BEGIN IMMEDIATE` transaction and stay serialised whatever
 * this advisory lock believes, so what is actually at risk is the plain-JSON
 * `file_manifest.json` / `index.json` writes this lock exists to coordinate —
 * and a run that fails here is re-run, which rewrites both.
 */
export class LockCompromisedError extends Error {
  /** The underlying proper-lockfile error (`ECOMPROMISED`). */
  readonly reason: unknown;

  constructor(type: LockType, reason: unknown) {
    super(
      `The ${type} lock was compromised while held — another process took it, so this run was ` +
      `not exclusive and its result must not be trusted. Re-run the operation. Cause: ${String(reason)}`,
    );
    this.name = 'LockCompromisedError';
    this.reason = reason;
  }
}

/** Returns the path of the marker file that proper-lockfile uses as its lock target. */
function markerPath(stateDir: string, type: LockType): string {
  return join(stateDir, type);
}

/**
 * Ensure the marker files required by proper-lockfile exist in `stateDir`.
 * Must be called during `mast init` before any lock can be acquired.
 *
 * The marker is also where the holder records its pid — see
 * {@link writeHolderPid}. Appending an empty string creates the file if it is
 * absent and leaves any pid already in it alone, which is what `mast init` wants:
 * it prepares the directory, and it does not hold the lock.
 */
export function initLockMarkers(stateDir: string): void {
  ensureStateDir(stateDir);
  for (const type of ['structure', 'run'] as const) {
    writeFileSync(markerPath(stateDir, type), '', { flag: 'a' });
  }
}

/**
 * Records this process as the holder, in the marker the lock sits beside.
 *
 * The lock directory itself cannot carry this. proper-lockfile creates it with
 * `mkdir` and takes it over — or removes it — with a plain `rmdir`, so anything
 * written inside it makes the next server's stale take-over fail `ENOTEMPTY`,
 * breaking take-over outright. The marker is a file the library only ever uses
 * to derive the lock directory's path, so its contents are free.
 *
 * Best effort: a marker that cannot be written costs the ownership test below,
 * and a release that cannot prove ownership leaves the lock to go stale rather
 * than risk removing someone else's.
 */
function writeHolderPid(marker: string): void {
  try {
    writeFileSync(marker, String(process.pid));
  } catch {
    // Best effort — see above.
  }
}

/**
 * True while the marker still names this process. Another server is another
 * process, so a marker naming a different pid means that process holds the lock
 * now. A marker that is absent, unreadable or empty answers false: the question
 * is "may I act on this lock", and nothing readable is not permission.
 *
 * A pid is enough here for the same reason as in `writer-lease.ts`, and a recycled
 * one is the case that decides it: the comparison is against this process's own
 * pid, which no other running process holds, and a lock here is reclaimed by the
 * clock (`STALE_MS`) rather than by probing whether an owner is alive — so nothing
 * ever has to interpret a dead pid. See that file's note for the project that
 * probed, and lost an exclusive lease permanently to one recycled pid.
 */
function markerNamesThisProcess(marker: string): boolean {
  try {
    return readFileSync(marker, 'utf-8').trim() === String(process.pid);
  } catch {
    return false;
  }
}

/**
 * For the holder of a lock, between two pieces of work: whether the lock is still its own.
 * Seen at once, where the library notices a take-over only at its next refresh.
 */
export function stillHoldsLock(stateDir: string, type: LockType): boolean {
  return markerNamesThisProcess(markerPath(stateDir, type));
}

/** Withdraws this process's claim, leaving the marker present and empty. */
function clearHolderPid(marker: string): void {
  try {
    writeFileSync(marker, '');
  } catch {
    // Best effort — see {@link writeHolderPid}.
  }
}

export interface AcquireOptions {
  /**
   * Number of additional retries after the first attempt (default: 5). `Infinity` waits
   * for as long as another holds the lock; any other failure is then thrown at once.
   */
  maxRetries?: number;
  /** Milliseconds between retries (default: 1000). */
  retryIntervalMs?: number;
  /** Called once, when the lock turns out to be held by another. */
  onWait?: () => void;
  /** Aborted to stop waiting for the lock: its reason is thrown. Does nothing once the lock is held. */
  signal?: AbortSignal;
  /**
   * Label identifying the calling workflow in lock metrics (e.g.
   * `'index-run'`, `'jit-staleness'`) — the signal that distinguishes a
   * whole-run hold from a per-file JIT re-parse. Defaults to `'unknown'`.
   */
  caller?: string;
  /**
   * Injection seam (§4.4) for lock metrics — tests pass an in-memory fake so
   * they can assert on recorded events without touching the filesystem.
   * Production call sites omit this and get the default JSONL sink for
   * `stateDir` (see {@link createFileLockMetricsSink}).
   */
  sink?: LockMetricsSink;
  /**
   * Override the staleness window (default {@link STALE_MS}). proper-lockfile
   * derives its refresh interval as `stale / 2`, so this is the only way to
   * make a compromise observable inside a test's patience — production call
   * sites never set it.
   */
  staleMs?: number;
}

/**
 * Acquire an advisory write lock for the given lock type.
 *
 * Returns a release function. Always `await release()` in a finally block.
 * The returned function is wrapped to record hold-duration lock metrics on
 * release — this covers direct callers as well as callers that go through
 * {@link withLock}.
 *
 * Per spec §7.6:
 * - CLI commands: maxRetries=1, retryIntervalMs=2000 (2s total)
 * - mast_reindex / mast serve startup: maxRetries=5, retryIntervalMs=1000
 *
 * **F11 (`IMPLEMENTATION_PLAN.md` "Replace fail-fast advisory locking")
 * narrowed this lock's role**: the JIT re-parse path (`mcp/staleness.ts`'s
 * `checkAndRefreshIfStale`) no longer calls `acquireLock` at all — it relies
 * on `populateFile`'s own `BEGIN IMMEDIATE` transaction
 * (`graph/populate.ts`) plus a dedicated short `busy_timeout` instead. This
 * lock is now acquired only by coarse writers: `mast index` / the startup
 * reindex, `mast_reindex`, and the manifest/`index.json` phase (plain-JSON
 * `writeFileSync`, which SQLite can never coordinate) — see `populateFile`'s
 * doc comment for the full design rationale.
 *
 * @throws if the lock cannot be acquired after all retries.
 */
export async function acquireLock(
  stateDir: string,
  type: LockType,
  options: AcquireOptions = {},
): Promise<() => Promise<void>> {
  const {
    maxRetries = 5,
    retryIntervalMs = 1_000,
    caller = 'unknown',
    sink = createFileLockMetricsSink(stateDir),
    staleMs = STALE_MS,
    onWait,
    signal,
  } = options;
  const marker = markerPath(stateDir, type);
  const attemptStartMs = Date.now();

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      // `onCompromised` must RECORD, never throw. The library invokes it from
      // an `fs.stat` callback with no caller on the stack, so its default
      // (rethrow) becomes an uncaught exception — see {@link LockCompromisedError}.
      let compromise: unknown = null;
      const release = await lockfile.lock(marker, {
        stale: staleMs,
        retries: 0,
        onCompromised: (err: unknown) => { compromise = err; },
      });
      sink.record({ kind: 'acquired', type, caller, waitMs: Date.now() - attemptStartMs, timestamp: Date.now() });
      writeHolderPid(marker);

      const acquiredAtMs = Date.now();
      return async () => {
        // proper-lockfile marks a compromised lock released and drops it from
        // its registry BEFORE calling the handler (`setLockAsCompromised`), so
        // calling `release()` now only yields `ERELEASED` — there is nothing
        // left of ours to release.
        //
        // That reasoning does not cover the window BEFORE the handler runs, and
        // this is where that window bites: `onCompromised` fires from the
        // library's refresh timer (`stale / 2`), so a caller can release a lock
        // another process has already taken. Releasing it removes that process's
        // directory — `unlock` removes whatever sits at the path, not the lock
        // the handle came from — and a third caller then holds a lock whose only
        // job is to keep it out. Measured with a stale take-over: the next
        // `acquireLock` returned successfully while the successor still held it.
        //
        // So the marker decides, and it decides first: a release that cannot
        // prove the lock is still ours leaves the directory alone, to go stale
        // on its own.
        const mine = markerNamesThisProcess(marker);
        if (mine) clearHolderPid(marker);
        if (compromise === null && mine) await release();
        // Recorded either way: the hold duration is real, and losing it would
        // make the metrics under-report exactly the runs worth looking at.
        sink.record({ kind: 'released', type, caller, holdMs: Date.now() - acquiredAtMs, timestamp: Date.now() });
        if (compromise !== null) throw new LockCompromisedError(type, compromise);
      };
    } catch (err) {
      lastError = err;
      if (maxRetries === Infinity && (err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
      if (attempt === 0) onWait?.();
      if (attempt < maxRetries) {
        await new Promise<void>((res) => setTimeout(res, retryIntervalMs));
        signal?.throwIfAborted();
      }
    }
  }

  sink.record({ kind: 'failed', type, caller, waitMs: Date.now() - attemptStartMs, timestamp: Date.now() });
  throw new Error(
    `Could not acquire ${type} lock after ${maxRetries + 1} attempt(s): ${String(lastError)}`,
  );
}

/** A lock this process acquired, with the marker that says whether it still holds it. */
interface HeldLock {
  /** The file proper-lockfile was pointed at; its contents name the holder. */
  readonly marker: string;
  /** The directory proper-lockfile created beside that marker. */
  readonly dir: string;
}

// Locks currently held by this process. A single signal handler removes ALL of
// them on shutdown — a per-`withLock` handler would race if more than one lock
// were held at once, because the first handler's `process.exit` pre-empts the
// others, leaking the second lock until its stale timeout. One registry + one
// handler also avoids piling up signal listeners.
const heldLocks = new Set<HeldLock>();
let signalHandlerInstalled = false;

// Set by an owner that ends the process itself after releasing its locks in
// order (`mast serve`, via `deferSignalExitToOwner`).
let signalExitDeferred = false;

/**
 * Hands SIGTERM/SIGINT shutdown to an owner that releases its locks in order
 * and then ends the process. Call it before the owner's signal listener can
 * fire; `mast serve` calls it when it registers its own.
 *
 * Why an explicit flag and not `process.listenerCount(signal)`: this module's
 * handler is a `process.once`, so it removes itself before it runs. Whether
 * or not an owner exists, the count it would see is then decided by the
 * owner's listener alone, and nothing else in the process tells the two cases
 * apart reliably.
 */
export function deferSignalExitToOwner(): void {
  signalExitDeferred = true;
}

function installSignalHandlerOnce(): void {
  if (signalHandlerInstalled) return;
  signalHandlerInstalled = true;
  const onSignal = (): void => {
    // An owner is ending the process and will release these locks itself. A
    // synchronous exit here would pre-empt it, and removing the directories
    // would leave its run with no lock while it still writes.
    if (signalExitDeferred) return;
    // release() is async and can't be awaited in a signal handler, so remove
    // every held lock directory synchronously as a best-effort fallback.
    //
    // The ownership test is the same one release() applies, and it is here for
    // the same reason: after a stale take-over the directory at this path is the
    // successor's, and removing it leaves two processes writing while each
    // believes it is exclusive. A lock this process can no longer prove it holds
    // is left to go stale on its own.
    for (const held of heldLocks) {
      if (!markerNamesThisProcess(held.marker)) continue;
      try { rmSync(held.dir, { recursive: true, force: true }); } catch { /* already gone */ }
    }
    process.exit(1);
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
}

/**
 * Run `fn` while holding the given lock.
 *
 * The lock's directory is tracked in a process-wide registry that a single
 * SIGTERM/SIGINT handler cleans up on shutdown, so an interrupted process does
 * not leave `<type>.lock` behind for every lock it held.
 *
 * @throws {LockCompromisedError} if the lock was taken away while `fn` ran.
 *   `fn` still completed — see that error's doc for what is and is not
 *   guaranteed. If `fn` itself threw, that error is thrown instead.
 */
export async function withLock<T>(
  stateDir: string,
  type: LockType,
  options: AcquireOptions,
  fn: () => Promise<T>,
): Promise<T> {
  const release = await acquireLock(stateDir, type, options);

  const marker = markerPath(stateDir, type);
  const held: HeldLock = { marker, dir: `${marker}.lock` };
  heldLocks.add(held);
  installSignalHandlerOnce();

  // `release` can now throw ({@link LockCompromisedError}), so it cannot sit in
  // a bare `finally` — a throw there would mask a failure `fn` itself raised,
  // and `fn`'s own error is the better diagnosis when both happen.
  type Outcome = { ok: true; value: T } | { ok: false; error: unknown };
  let outcome: Outcome;
  try {
    outcome = { ok: true, value: await fn() };
  } catch (error) {
    outcome = { ok: false, error };
  }

  heldLocks.delete(held);
  try {
    await release();
  } catch (releaseError) {
    if (!outcome.ok) throw outcome.error;
    throw releaseError;
  }

  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
