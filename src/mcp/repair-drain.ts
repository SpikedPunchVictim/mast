import { setTimeout as pause } from 'node:timers/promises';

// ---------------------------------------------------------------------------
// Finishing the waiting files in the background (ADR 024, T-5c).
//
// A background run stops resolving importers at its budget and leaves the rest
// on the list. Until this existed nothing took them up again before the next
// change, so every answer from edges kept its warning.
// ---------------------------------------------------------------------------

/** Milliseconds of work before the lock is given back. */
export const DRAIN_SLICE_MS = 1_000;

/** Milliseconds the lock and the process are left to others between slices. */
export const DRAIN_PAUSE_MS = 150;

/** Slices in a row that may do nothing, because another process holds the lock, before giving up until the next start. */
const MAX_IDLE_SLICES = 20;

export interface RepairDrainOptions {
  /** Does one slice of work, or what it can before `giveWay` is aborted, and says how many files still wait. */
  readonly slice: (giveWay: AbortSignal) => Promise<number>;
  /** Runs a slice when its turn comes. At once and undisturbed, unless given. */
  readonly turn?: (run: (giveWay: AbortSignal) => Promise<number>) => Promise<number>;
  readonly onWarn: (message: string) => void;
  readonly pauseMs?: number;
}

export interface RepairDrain {
  /** Starts working through the list. Does nothing while it is already doing so. */
  start(): void;
  /** Resolves once it is not working. Never rejects. */
  settled(): Promise<void>;
  /** Ends after the slice in progress. Resolves once that is done, and never rejects. */
  stop(): Promise<void>;
}

export function createRepairDrain(options: RepairDrainOptions): RepairDrain {
  let running: Promise<void> | null = null;
  let again = false;
  let stopping = false;

  const turn = options.turn ?? ((run) => run(new AbortController().signal));
  // Stopped while it waited for its turn: nothing is left for it to do.
  let interrupted = false;
  const slice = async (giveWay: AbortSignal): Promise<number> => {
    const left = await (stopping ? Promise.resolve(0) : options.slice(giveWay));
    interrupted = giveWay.aborted;
    return left;
  };

  const drain = async (): Promise<void> => {
    let last = Number.POSITIVE_INFINITY;
    for (let idle = 0; !stopping && idle < MAX_IDLE_SLICES; ) {
      const left = await turn(slice);
      if (left === 0) return;
      // One stopped for a question did nothing because it was not let.
      idle = left === last && !interrupted ? idle + 1 : 0;
      last = left;
      await pause(options.pauseMs ?? DRAIN_PAUSE_MS);
    }
  };

  const start = (): void => {
    if (stopping) return;
    // A list that grew just as the last slice found it empty is not missed.
    if (running !== null) {
      again = true;
      return;
    }
    again = false;
    running = drain()
      .catch((err: unknown) => options.onWarn(`[mast] could not bring waiting edges up to date: ${String(err)}`))
      .finally(() => {
        running = null;
        if (again) start();
      });
  };

  return {
    start,
    settled: async () => { while (running !== null) await running; },
    stop: async () => {
      stopping = true;
      await running;
    },
  };
}
