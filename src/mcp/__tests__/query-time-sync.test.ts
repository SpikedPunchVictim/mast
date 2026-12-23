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

    const first = await sync.beforeQuery();
    const asked = Date.now();
    const second = await sync.beforeQuery();

    expect([first, second]).toEqual([false, false]);
    expect(Date.now() - asked).toBeLessThan(WAIT_MS);
    slow.open();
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
});
