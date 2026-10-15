// Who writes in the background (ADR 021, decisions 2 to 4). The role decides
// when this server starts and stops its writer work, and is tested with a fake
// lease and fake hooks: the lease's real behaviour is pinned in
// store/__tests__/writer-lease.test.ts, and serve()'s wiring is not driven here
// because it opens a stdio transport.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WriterLease } from '../../store/writer-lease.js';
import { createWriterRole } from '../writer-role.js';

const RETRY_MS = 5_000;

/** A lease another server can hold or leave free, that this test can take away. */
class FakeLease implements WriterLease {
  /** Whether the lock is free for this process to take. */
  available = false;
  /** Whether this process holds it. */
  held = false;
  attempts = 0;
  releases = 0;
  /** When set, the next tryAcquire rejects with this error. */
  failWith: Error | null = null;
  /** When set, tryAcquire waits for it before answering: used to race stop() against a poll. */
  gate: Promise<void> | null = null;
  private readonly lostCallbacks: Array<() => void> = [];

  async tryAcquire(): Promise<boolean> {
    this.attempts++;
    if (this.failWith !== null) throw this.failWith;
    if (this.gate !== null) await this.gate;
    if (this.available || this.held) {
      this.held = true;
      return true;
    }
    return false;
  }

  async release(): Promise<void> {
    if (!this.held) return;
    this.held = false;
    this.releases++;
  }

  onLost(callback: () => void): void {
    this.lostCallbacks.push(callback);
  }

  /** What another server does when it takes the lock away from this one. */
  loseIt(): void {
    this.held = false;
    for (const callback of this.lostCallbacks) callback();
  }
}

interface Harness {
  readonly lease: FakeLease;
  /** Each writer start, in order: 'startup' or 'takeover'. */
  readonly starts: string[];
  /** How many times the writer work was stopped because the lease was lost. */
  readonly counts: { stops: number };
  readonly warnings: string[];
  readonly role: ReturnType<typeof createWriterRole>;
}

function harness(options: { readonly acquireOnce?: boolean } = {}): Harness {
  const lease = new FakeLease();
  const starts: string[] = [];
  const warnings: string[] = [];
  const counts = { stops: 0 };
  const role = createWriterRole({
    lease,
    retryMs: RETRY_MS,
    acquireOnce: options.acquireOnce === true,
    onWriterStart: (source) => { starts.push(source); },
    onWriterStop: () => { counts.stops++; },
    warn: (message) => { warnings.push(message); },
  });
  return { lease, starts, counts, warnings, role };
}

describe('writer role', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('a server that does not hold the lease at startup starts no writer work', async () => {
    const h = harness();

    await h.role.start();

    expect(h.starts).toEqual([]);
  });

  it('a server that holds the lease at startup starts as the writer and does not poll', async () => {
    const h = harness();
    h.lease.available = true;

    await h.role.start();
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

    expect({ starts: h.starts, attempts: h.lease.attempts }).toEqual({ starts: ['startup'], attempts: 1 });
  });

  it('a server that does not hold the lease takes over on the first poll that finds it free', async () => {
    const h = harness();
    await h.role.start();

    h.lease.available = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS);

    expect(h.starts).toEqual(['takeover']);
  });

  it('stops polling once it has taken over', async () => {
    const h = harness();
    await h.role.start();
    h.lease.available = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    const attemptsAtTakeover = h.lease.attempts;

    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

    expect(h.lease.attempts).toBe(attemptsAtTakeover);
  });

  it('stops its writer work when the lease is taken away', async () => {
    const h = harness();
    h.lease.available = true;
    await h.role.start();

    h.lease.loseIt();

    expect(h.counts.stops).toBe(1);
  });

  it('takes the lease back by polling after it was taken away', async () => {
    const h = harness();
    h.lease.available = true;
    await h.role.start();
    h.lease.loseIt();
    h.lease.available = true;

    await vi.advanceTimersByTimeAsync(RETRY_MS);

    expect(h.starts).toEqual(['startup', 'takeover']);
  });

  it('stop() ends polling, so a free lease is not taken afterwards', async () => {
    const h = harness();
    await h.role.start();
    h.role.stop();

    h.lease.available = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

    expect({ starts: h.starts, attempts: h.lease.attempts }).toEqual({ starts: [], attempts: 1 });
  });

  it('release() gives back a lease this server holds', async () => {
    const h = harness();
    h.lease.available = true;
    await h.role.start();

    await h.role.release();

    expect(h.lease.releases).toBe(1);
  });

  it('reports a failed attempt and keeps polling', async () => {
    const h = harness();
    h.lease.failWith = new Error('EIO: disk gone');
    await h.role.start();

    h.lease.failWith = null;
    h.lease.available = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS);

    expect({ starts: h.starts, warned: h.warnings.some((w) => w.includes('EIO')) })
      .toEqual({ starts: ['takeover'], warned: true });
  });

  // D247: a server that will not watch calls stop() before start(). It must make
  // its one attempt and then never poll, or a later takeover would hold the lease
  // with no watcher.
  it('a server stopped before start() makes one attempt and never polls', async () => {
    const h = harness();
    h.role.stop();

    await h.role.start();
    h.lease.available = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

    expect({ starts: h.starts, attempts: h.lease.attempts }).toEqual({ starts: [], attempts: 1 });
  });

  it('gives back a lease that a poll acquires after stop() was called', async () => {
    const h = harness();
    await h.role.start();
    let openGate: () => void = () => {};
    h.lease.gate = new Promise<void>((resolve) => { openGate = resolve; });
    h.lease.available = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS);

    h.role.stop();
    openGate();
    await vi.advanceTimersByTimeAsync(0);

    expect({ starts: h.starts, releases: h.lease.releases }).toEqual({ starts: [], releases: 1 });
  });

  // D258, D260: a server that does not watch polls until it has held the lease
  // once. It then never polls and never re-acquires, so a lone --no-watch server
  // that finds the lease held by a killed writer still runs its startup work.
  describe('when it does not watch (acquireOnce)', () => {
    it('acquires on a later poll after a failed first attempt, and starts as a startup', async () => {
      const h = harness({ acquireOnce: true });
      await h.role.start();

      h.lease.available = true;
      await vi.advanceTimersByTimeAsync(RETRY_MS);

      expect(h.starts).toEqual(['startup']);
    });

    it('after it has held the lease once, never polls or re-acquires', async () => {
      const h = harness({ acquireOnce: true });
      await h.role.start();
      h.lease.available = true;
      await vi.advanceTimersByTimeAsync(RETRY_MS);
      const attemptsAtHold = h.lease.attempts;

      await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

      expect({ starts: h.starts, attempts: h.lease.attempts }).toEqual({ starts: ['startup'], attempts: attemptsAtHold });
    });

    it('a lost lease stops its writer work and is not polled for again', async () => {
      const h = harness({ acquireOnce: true });
      h.lease.available = true;
      await h.role.start();
      h.lease.loseIt();
      const attemptsAtLoss = h.lease.attempts;
      h.lease.available = true;

      await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

      expect({ starts: h.starts, stops: h.counts.stops, attempts: h.lease.attempts })
        .toEqual({ starts: ['startup'], stops: 1, attempts: attemptsAtLoss });
    });

    it('stop() before a poll succeeds prevents any later acquisition', async () => {
      const h = harness({ acquireOnce: true });
      await h.role.start();
      h.role.stop();

      h.lease.available = true;
      await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

      expect({ starts: h.starts, attempts: h.lease.attempts }).toEqual({ starts: [], attempts: 1 });
    });
  });
});
