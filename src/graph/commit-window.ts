import { sql } from 'kysely';
import type { Db } from './db.js';

export interface CommitWindowOptions {
  /** How long a transaction may stay open before {@link CommitWindow.commitIfDue} commits it. */
  readonly commitAfterMs: number;
  /** Holds the index's write lock for as long as `work` runs. Rejects when it cannot be had. */
  readonly inLock: (work: () => Promise<void>) => Promise<void>;
  /** Milliseconds of a clock that only goes forward. */
  readonly now?: () => number;
  /** Told how long each commit took. */
  readonly onCommit?: (ms: number) => void;
}

/** The transaction ended by itself, and with it work that had already been reported as done. */
export class CommitWindowLostError extends Error {
  constructor(cause: unknown) {
    super(`the index's open transaction was lost: ${String(cause)}`, { cause });
    this.name = 'CommitWindowLostError';
  }
}

/**
 * One transaction kept open over many pieces of work, for a build from scratch (X-32).
 *
 * Every commit writes the pages it touched again, so a full index that commits after each
 * 16 files spends much of its time on that. The limit is a time and not a number of files
 * because of who waits: another process gives up on the write lock after 5 s.
 *
 * Everything done with `db` while a window is open is part of it. So it is only for a
 * process that does nothing else with the index, never for a server.
 */
export class CommitWindow {
  private open: { readonly since: number; readonly release: () => Promise<void> } | undefined;
  private readonly now: () => number;

  constructor(private readonly db: Db, private readonly options: CommitWindowOptions) {
    this.now = options.now ?? (() => performance.now());
  }

  /** Takes the lock and opens a transaction, unless one is open. */
  async begin(): Promise<void> {
    if (this.open !== undefined) return;
    const release = await this.takeLock();
    try {
      await sql`begin immediate`.execute(this.db);
    } catch (err) {
      await release();
      throw err;
    }
    this.open = { since: this.now(), release };
  }

  /**
   * Runs `work`, which must write through the same `db`. When it fails, what it wrote is
   * undone, what was written before it stays, and its error is thrown.
   *
   * @throws CommitWindowLostError when the earlier work could not be kept.
   */
  async run<T>(work: () => Promise<T>): Promise<T> {
    await this.begin();
    await sql`savepoint piece`.execute(this.db);
    try {
      const result = await work();
      await sql`release piece`.execute(this.db);
      return result;
    } catch (err) {
      try {
        await sql`rollback to piece`.execute(this.db);
        await sql`release piece`.execute(this.db);
      } catch {
        // SQLite rolls the whole transaction back by itself on a full disk or a failed
        // read, and there is no savepoint left then.
        throw new CommitWindowLostError(err);
      }
      throw err;
    }
  }

  /**
   * Commits if the window has been open long enough. Apart from {@link run}, so that a commit
   * that fails is not taken for the failure of the last piece of work.
   */
  async commitIfDue(): Promise<void> {
    if (this.open !== undefined && this.now() - this.open.since >= this.options.commitAfterMs) await this.commit();
  }

  /** Commits what is open and lets go of the lock. Does nothing when nothing is open. */
  async commit(): Promise<void> {
    if (this.open === undefined) return;
    const start = performance.now();
    try {
      await sql`commit`.execute(this.db);
    } catch (err) {
      await this.abandon();
      throw err;
    }
    this.options.onCommit?.(performance.now() - start);
    await this.letGo();
  }

  /** Undoes what is open and lets go of the lock. For a run that failed. */
  async abandon(): Promise<void> {
    if (this.open === undefined) return;
    try {
      await sql`rollback`.execute(this.db);
    } catch {
      // Nothing was open any more: see `run`. The error that led here is the one to report.
    }
    await this.letGo();
  }

  private async letGo(): Promise<void> {
    const held = this.open;
    this.open = undefined;
    await held?.release();
  }

  /** Takes the lock, which is held for a callback, and hands back what lets go of it. */
  private takeLock(): Promise<() => Promise<void>> {
    return new Promise((resolve, reject) => {
      const held = this.options.inLock(() => new Promise<void>((done) => {
        resolve(() => { done(); return held; });
      }));
      // Only a lock that was never had gets here first; later the promise is settled already.
      held.catch(reject);
    });
  }
}
