/** What `leaveWhenWorkIsDone` needs from the process it ends. */
export interface ShutdownDeps {
  /** Stops the watcher's work and releases its subscription. */
  closeWatcher(): Promise<void>;
  /** True while an index run of this process has not returned. */
  isIndexing(): boolean;
  /** Resolves a short while later; how long is the caller's choice. */
  wait(): Promise<void>;
  /**
   * Closes the index database. A process that runs dry closes it and leaves no
   * `graph.db-wal` behind; one ended by `exit` does not, unless it is asked to.
   */
  closeIndex(): Promise<void>;
  /** Told what failed on the way out; the exit goes ahead. */
  warn(message: string): void;
  exit(code: number): void;
}

/**
 * Ends a server whose client has gone: closes the watcher, lets an index run
 * that is under way finish, closes the index, then exits. Never rejects.
 *
 * The runs waited for are the startup run, a watch batch and a `mast_reindex`
 * call. Any other tool call still being answered is cut off: its client is
 * gone, and what it writes to the index is one transaction.
 *
 * The process is ended by `exit`, after the watcher is closed and the index is, so
 * that the order is this function's and the exit code is too. The watcher closing
 * was once the reason on its own: closing one of chokidar's watches left `mast
 * serve` 22 to 25 s behind on nest (D161), so the process left with the watches
 * open. ADR 023 replaced the backend that made that expensive, and they are closed
 * on the first line now — but on a signal the MCP transport is still open, and a
 * process that waits for its last handle does not get to choose its own exit.
 *
 * An index run is waited for, as it was when the process ended by running dry.
 * Cut off, it leaves the index behind the files, or empty after a start that
 * cleared it for a new schema, with exit code 0 (found by review: a client
 * gone 300 ms after the start, while the run was still walking the project).
 */
export async function leaveWhenWorkIsDone(deps: ShutdownDeps): Promise<void> {
  try {
    await deps.closeWatcher();
  } catch (err) {
    deps.warn(`[mast] shutdown: the watcher did not close: ${String(err)}`);
  }
  // Said once, and only when there is something to wait for: an index run on a
  // large repository is minutes of silence otherwise (D259). The second signal
  // is the way out of this wait, so the line names it.
  if (deps.isIndexing()) {
    deps.warn('[mast] shutdown: waiting for the index run under way to finish; a second signal leaves at once');
  }
  while (deps.isIndexing()) await deps.wait();
  try {
    await deps.closeIndex();
  } catch (err) {
    // The next process reads it through the WAL that is left.
    deps.warn(`[mast] shutdown: the index did not close: ${String(err)}`);
  }
  deps.exit(0);
}

/** What {@link leaveNowOnSecondSignal} needs from the process it ends. */
export interface SecondSignalDeps {
  /** Gives the writer lease back. A failure is reported through `warn`, never thrown. */
  releaseLease(): Promise<void>;
  /** Told what happened on the way out; the exit goes ahead. */
  warn(message: string): void;
  exit(code: number): void;
}

/**
 * Ends a server that is already shutting down, because a second signal arrived
 * before {@link leaveWhenWorkIsDone} finished its wait (D259). Never rejects.
 *
 * It exits 1, not 0: the index run under way is cut off, and exit 0 would tell
 * the supervisor the work completed. The lease is released so the next server
 * does not wait out the staleness window. The index database is not closed, so
 * a WAL can be left behind; SQLite recovers from it on the next open.
 */
export async function leaveNowOnSecondSignal(deps: SecondSignalDeps): Promise<void> {
  deps.warn('[mast] shutdown: second signal, leaving now; the index run under way is cut off and the next start reads every file');
  try {
    await deps.releaseLease();
  } catch (err) {
    deps.warn(`[mast] shutdown: releasing the writer lease failed: ${String(err)}`);
  }
  deps.exit(1);
}

/**
 * A SIGTERM/SIGINT listener that runs `first` on the first signal it hears and
 * `second` on every later one (D259). It counts signals only: stdin closing is
 * wired to the orderly leave on its own, so a client that closes stdin and
 * then sends SIGTERM, both asking the server to leave, is still waited for.
 */
export function signalHandler(handlers: { readonly first: () => void; readonly second: () => void }): () => void {
  let heard = false;
  return () => {
    if (heard) {
      handlers.second();
      return;
    }
    heard = true;
    handlers.first();
  };
}
