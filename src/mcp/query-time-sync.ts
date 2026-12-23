import type { IndexReads } from '../store/index-stamp.js';

/**
 * Brings an index up to date when a question is asked, for a checkout nothing
 * watches (ADR 024, T-9).
 */
export interface QueryTimeSync {
  /**
   * Resolves once the index is as current as the working tree was when this was
   * called, or the wait is over. False means the answer may miss a change: the
   * round took longer, or failed. Never rejects.
   *
   * @param reads `files` waits only until every file is written, not until they are linked.
   */
  beforeQuery(reads?: IndexReads): Promise<boolean>;
  /** Starts no further round. Resolves once the one in progress is done. */
  stop(): Promise<void>;
}

export interface QueryTimeSyncOptions {
  /** Looks for changes and indexes them. */
  readonly round: (filesWritten: () => void) => Promise<void>;
  /** The longest a question waits. The round goes on without it. */
  readonly waitMs: number;
  readonly onWarn: (message: string) => void;
}

interface Round {
  readonly startedAt: number;
  /** Set once it has begun to look: a later edit may be one it has passed. */
  begun: boolean;
  readonly done: Promise<boolean>;
  /** As `done`, or sooner: once every file is written. */
  readonly files: Promise<boolean>;
}

export function createQueryTimeSync(options: QueryTimeSyncOptions): QueryTimeSync {
  let current: Round | null = null;
  let next: Promise<Round | null> | null = null;
  let stopped = false;

  const start = (): Round | null => {
    if (stopped) return null;
    let filesWritten: () => void = () => {};
    const written = new Promise<boolean>((resolve) => { filesWritten = () => { resolve(true); }; });
    // One turn later, so questions that arrive in one go share it.
    const done = Promise.resolve().then(async () => {
        await new Promise((resolve) => setImmediate(resolve));
        round.begun = true;
        await options.round(filesWritten);
        return true;
      }).catch((err: unknown) => {
        options.onWarn(`[mast] could not bring the index up to date, answering from what is stored: ${String(err)}`);
        return false;
      }).finally(() => {
        current = null;
      });
    const round: Round = { startedAt: Date.now(), begun: false, done, files: Promise.race([written, done]) };
    current = round;
    return round;
  };

  return {
    beforeQuery: async (reads = 'links') => {
      const ready = (round: Round | null): Promise<boolean> =>
        round === null ? Promise.resolve(false) : reads === 'files' ? round.files : round.done;
      if (stopped) return false;
      if (current === null) return within(options.waitMs, ready(start()));
      if (!current.begun) return within(options.waitMs, ready(current));
      // It has outlasted a question already. Waiting again would hold up every
      // question of a long catch-up, not only the first.
      if (Date.now() - current.startedAt >= options.waitMs) return false;
      next ??= current.done.then(() => {
        next = null;
        return start();
      });
      return within(options.waitMs, next.then(ready));
    },
    stop: async () => {
      stopped = true;
      await current?.done;
    },
  };
}

async function within(ms: number, work: Promise<boolean>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<boolean>((resolve) => { timer = setTimeout(() => { resolve(false); }, ms); })]);
  } finally {
    clearTimeout(timer);
  }
}
