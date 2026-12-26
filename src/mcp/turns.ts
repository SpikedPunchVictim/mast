/**
 * Who goes first among the checkouts one server indexes (ADR 024, T-11).
 *
 * They share one process, so the files that several worktrees left waiting took
 * the time of a question about another: with 20 of them, the first question in
 * each took a median of 8.4 s where one alone took 2.8 s, and 6 gave up.
 */
export interface Turns {
  /** Runs work a question waits for, at once. */
  awaited<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Runs work nobody waits for: one piece at a time, begun only while no awaited
   * work is under way. `giveWay` is aborted when some begins meanwhile; work that
   * holds a lock a question may need should then end as soon as it can.
   */
  spare<T>(work: (giveWay: AbortSignal) => Promise<T>): Promise<T>;
  /** Resolves once no awaited work is under way, for spare work long enough to pause. Call it holding no lock. */
  quiet(): Promise<void>;
}

export function createTurns(): Turns {
  let awaitedCount = 0;
  let resume: (() => void)[] = [];
  let lastSpare: Promise<unknown> = Promise.resolve();
  let underWay = new AbortController();

  const quiet = async (): Promise<void> => {
    while (awaitedCount > 0) await new Promise<void>((resolve) => { resume.push(resolve); });
  };

  return {
    quiet,
    awaited: async (work) => {
      awaitedCount++;
      underWay.abort();
      try {
        return await work();
      } finally {
        awaitedCount--;
        if (awaitedCount === 0) {
          const waiting = resume;
          resume = [];
          for (const go of waiting) go();
        }
      }
    },
    spare: (work) => {
      const turn = lastSpare.then(quiet).then(() => {
        underWay = new AbortController();
        return work(underWay.signal);
      });
      // The next one's turn comes whether or not this one succeeds; its caller hears of a failure.
      lastSpare = turn.catch(() => undefined);
      return turn;
    },
  };
}
