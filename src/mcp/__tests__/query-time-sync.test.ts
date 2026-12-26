import { describe, expect, it, vi } from 'vitest';
import { createQueryTimeSync } from '../query-time-sync.js';

/** A round of work the test ends itself. */
function gate(): { readonly promise: Promise<void>; readonly open: () => void } {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

const WAIT_MS = 40;

describe('bringing an index up to date before a question is answered', () => {
  it('looks once for questions that arrive together', async () => {
    const round = vi.fn(() => Promise.resolve());
    const sync = createQueryTimeSync({ round, waitMs: WAIT_MS, onWarn: () => undefined });

    await Promise.all([sync.beforeQuery(), sync.beforeQuery(), sync.beforeQuery()]);

    expect(round).toHaveBeenCalledTimes(1);
  });

  it('looks again for a question that arrives while it is looking, which may have missed the edit before it', async () => {
    const first = gate();
    const round = vi.fn(() => Promise.resolve()).mockReturnValueOnce(first.promise);
    const sync = createQueryTimeSync({ round, waitMs: 5_000, onWarn: () => undefined });
    const early = sync.beforeQuery();
    await vi.waitFor(() => { expect(round).toHaveBeenCalledTimes(1); });
    const late = sync.beforeQuery();

    first.open();
    await Promise.all([early, late]);

    expect(round).toHaveBeenCalledTimes(2);
  });

  it('lets a question go once it has waited its time, and the next one at once', async () => {
    const slow = gate();
    const sync = createQueryTimeSync({ round: () => slow.promise, waitMs: WAIT_MS, onWarn: () => undefined });

    // On a clock that stands still, a second question that waited would never be let go.
    vi.useFakeTimers();
    try {
      const asked = sync.beforeQuery();
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      const first = await asked;
      const second = await sync.beforeQuery();

      expect([first, second]).toEqual([false, false]);
    } finally {
      vi.useRealTimers();
      slow.open();
    }
  });

  it('announces the first question once, and not the preparing before it', async () => {
    const onFirstQuestion = vi.fn();
    const sync = createQueryTimeSync({ round: () => Promise.resolve(), waitMs: WAIT_MS, onWarn: () => undefined, onFirstQuestion });

    await sync.prepare();
    expect(onFirstQuestion).not.toHaveBeenCalled();
    await sync.beforeQuery();
    await sync.beforeQuery();

    expect(onFirstQuestion).toHaveBeenCalledTimes(1);
  });

  it('answers from the stored index when a round fails, and says so', async () => {
    const warnings: string[] = [];
    const sync = createQueryTimeSync({ round: () => Promise.reject(new Error('locked')), waitMs: WAIT_MS, onWarn: (m) => warnings.push(m) });

    await expect(sync.beforeQuery()).resolves.toBe(false);

    expect(warnings.join()).toContain('locked');
  });

  it('waits for the round in progress when it is stopped, and starts no other', async () => {
    const slow = gate();
    const round = vi.fn(() => slow.promise);
    const sync = createQueryTimeSync({ round, waitMs: WAIT_MS, onWarn: () => undefined });
    await sync.beforeQuery();

    const stopped = sync.stop();
    slow.open();
    await stopped;
    await sync.beforeQuery();

    expect(round).toHaveBeenCalledTimes(1);
  });

  it('lets a question that needs only the files go before the links are made', async () => {
    const links = gate();
    const sync = createQueryTimeSync({ round: (filesWritten) => { filesWritten(); return links.promise; }, waitMs: 5_000, onWarn: () => undefined });
    let linked = false;
    const callers = sync.beforeQuery('links').then((current) => { linked = true; return current; });

    await expect(sync.beforeQuery('files')).resolves.toBe(true);
    expect(linked).toBe(false);

    links.open();
    await expect(callers).resolves.toBe(true);
  });

  it('says a question that needs only the files may be behind when the round fails before writing them', async () => {
    const sync = createQueryTimeSync({ round: () => Promise.reject(new Error('locked')), waitMs: 5_000, onWarn: () => undefined });

    await expect(sync.beforeQuery('files')).resolves.toBe(false);
  });

  it('prepares without a question, and gives one that arrives meanwhile its full wait', async () => {
    const slow = gate();
    const kinds: boolean[] = [];
    const sync = createQueryTimeSync({ round: (_, wanted) => { kinds.push(wanted !== null); return kinds.length === 1 ? slow.promise : Promise.resolve(); }, waitMs: 200, onWarn: () => undefined });
    const prepared = sync.prepare();
    // Longer than a question waits: nobody has waited yet.
    await new Promise((resolve) => { setTimeout(resolve, 250); });

    const asked = sync.beforeQuery();
    setTimeout(slow.open, 20);

    await expect(asked).resolves.toBe(true);
    await prepared;
    expect(kinds).toEqual([true, false]);
  });

  describe('asking the round in progress to give way', () => {
    /** A round that has written its files and links until it is told to stop or the test ends it. */
    async function linking(first: 'files' | 'links'): Promise<{ sync: ReturnType<typeof createQueryTimeSync>; signal: () => AbortSignal; finish: () => void; started: Promise<boolean> }> {
      const signals: AbortSignal[] = [];
      const slow = gate();
      const sync = createQueryTimeSync({
        round: async (filesWritten, _wanted, giveWay) => {
          signals.push(giveWay);
          filesWritten();
          if (signals.length === 1) await slow.promise;
        },
        waitMs: 5_000,
        onWarn: () => undefined,
      });
      const started = sync.beforeQuery(first);
      await vi.waitFor(() => { expect(signals).toHaveLength(1); });
      return { sync, signal: () => signals[0] ?? new AbortController().signal, finish: slow.open, started };
    }

    it('does so for a question that needs only files, once those it writes are written', async () => {
      const { sync, signal, finish } = await linking('files');

      const asked = sync.beforeQuery('files');
      await vi.waitFor(() => { expect(signal().aborted).toBe(true); });

      finish();
      await asked;
    });

    it('does not for a question that needs the links, which would only get them later', async () => {
      const { sync, signal, finish } = await linking('files');

      const asked = sync.beforeQuery('links');
      await new Promise((resolve) => setImmediate(resolve));
      const aborted = signal().aborted;

      finish();
      await asked;
      expect(aborted).toBe(false);
    });

    it('does not while a question waits for the links of this round', async () => {
      const { sync, signal, finish, started } = await linking('links');

      const asked = sync.beforeQuery('files');
      await new Promise((resolve) => setImmediate(resolve));
      const aborted = signal().aborted;

      finish();
      await Promise.all([asked, started]);
      expect(aborted).toBe(false);
    });

    it('does not before the files are written, which the question needs too', async () => {
      const writing = gate();
      const signals: AbortSignal[] = [];
      let write = (): void => undefined;
      const sync = createQueryTimeSync({
        round: async (filesWritten, _wanted, giveWay) => {
          signals.push(giveWay);
          write = filesWritten;
          if (signals.length === 1) await writing.promise;
        },
        waitMs: 5_000,
        onWarn: () => undefined,
      });
      const first = sync.beforeQuery('files');
      await vi.waitFor(() => { expect(signals).toHaveLength(1); });
      const asked = sync.beforeQuery('files');
      await new Promise((resolve) => setImmediate(resolve));
      const early = signals[0]?.aborted;

      write();
      await vi.waitFor(() => { expect(signals[0]?.aborted).toBe(true); });

      writing.open();
      await Promise.all([first, asked]);
      expect(early).toBe(false);
    });
  });
});
