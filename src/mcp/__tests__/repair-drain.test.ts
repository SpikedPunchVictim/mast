import { describe, expect, it } from 'vitest';
import { createRepairDrain } from '../repair-drain.js';

/** Work of `size` files, one a slice, and a promise for when it is all done. */
function work(size: number): { slice: () => Promise<number>; done: Promise<void>; slices: () => number } {
  let left = size;
  let count = 0;
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve) => { finish = resolve; });
  return {
    slices: () => count,
    done,
    slice: () => {
      count++;
      left = Math.max(0, left - 1);
      if (left === 0) finish();
      return Promise.resolve(left);
    },
  };
}
const quiet = { onWarn: () => {}, pauseMs: 0 };

describe('finishing the waiting files in the background', () => {
  it('goes on until none are left, then stops asking', async () => {
    const { slice, done, slices } = work(3);
    const drain = createRepairDrain({ ...quiet, slice });

    drain.start();
    await done;
    await drain.stop();

    expect(slices()).toBe(3);
  });

  it('looks once more when started again while it is working', async () => {
    let calls = 0;
    let finish: () => void = () => {};
    const second = new Promise<void>((resolve) => { finish = resolve; });
    const drain = createRepairDrain({ ...quiet, slice: () => {
      if (++calls === 1) drain.start();
      else finish();
      return Promise.resolve(0);
    } });

    drain.start();
    await second;

    expect(calls).toBe(2);
  });

  it('starts no slice after it was stopped', async () => {
    const { slice, slices } = work(100);
    const drain = createRepairDrain({ ...quiet, slice });

    drain.start();
    await drain.stop();
    drain.start();

    expect(slices()).toBe(1);
  });

  it('goes on after any number of slices that were stopped for a question', async () => {
    let calls = 0;
    const drain = createRepairDrain({
      ...quiet,
      turn: (run) => run(calls < 50 ? AbortSignal.abort() : new AbortController().signal),
      slice: () => { calls++; return Promise.resolve(calls > 50 ? 0 : 5); },
    });

    drain.start();
    await drain.settled();

    expect(calls).toBe(51);
  });

  it('gives up when slices keep doing nothing, rather than spinning', async () => {
    let calls = 0;
    let settled = -1;
    const drain = createRepairDrain({ ...quiet, slice: () => { calls++; return Promise.resolve(5); } });

    drain.start();
    while (settled !== calls) {
      settled = calls;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect(calls).toBeLessThan(50);
  });

  it('reports a failure and can be started again', async () => {
    const warnings: string[] = [];
    let fail = true;
    let finish: () => void = () => {};
    const worked = new Promise<void>((resolve) => { finish = resolve; });
    const drain = createRepairDrain({ pauseMs: 0, onWarn: (m) => warnings.push(m), slice: () => {
      if (fail) return Promise.reject(new Error('disk full'));
      finish();
      return Promise.resolve(0);
    } });

    drain.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    fail = false;
    drain.start();
    await worked;

    expect(warnings).toEqual([expect.stringContaining('disk full')]);
  });

  it('gives up a turn it is still waiting for when it is stopped', async () => {
    const { slice, slices } = work(3);
    let giveTurn: () => void = () => {};
    const free = new Promise<void>((resolve) => { giveTurn = resolve; });
    const drain = createRepairDrain({ ...quiet, slice, turn: (run) => free.then(() => run(new AbortController().signal)) });

    drain.start();
    const stopped = drain.stop();
    giveTurn();
    await stopped;

    expect(slices()).toBe(0);
  });
});
