import { describe, it, expect } from 'vitest';
import { leaveNowOnSecondSignal, leaveWhenWorkIsDone, signalHandler } from '../shutdown.js';

/** A promise and the function that resolves it. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve = (): void => {};
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('leaveWhenWorkIsDone', () => {
  it('exits only after the watcher is closed and no index run is left', async () => {
    const events: string[] = [];
    const released = deferred();
    let runs = 2;
    const leaving = leaveWhenWorkIsDone({
      closeWatcher: async () => { await released.promise; events.push('closed'); },
      isIndexing: () => runs > 0,
      wait: async () => { events.push(`waited with ${runs} run(s)`); runs--; },
      closeIndex: async () => { events.push('index closed'); },
      warn: (message) => { events.push(message); },
      exit: (code) => { events.push(`exit ${code}`); },
    });

    await Promise.resolve();
    const beforeClose = [...events];
    released.resolve();
    await leaving;

    expect({ beforeClose, events }).toEqual({
      beforeClose: [],
      events: [
        'closed',
        '[mast] shutdown: waiting for the index run under way to finish; a second signal leaves at once',
        'waited with 2 run(s)',
        'waited with 1 run(s)',
        'index closed',
        'exit 0',
      ],
    });
  });

  it('still exits, and says why, when closing the watcher and the index both fail', async () => {
    const events: string[] = [];

    await leaveWhenWorkIsDone({
      closeWatcher: async () => { throw new Error('release failed'); },
      isIndexing: () => false,
      wait: async () => {},
      closeIndex: async () => { throw new Error('close failed'); },
      warn: (message) => { events.push(message); },
      exit: (code) => { events.push(`exit ${code}`); },
    });

    expect(events).toEqual([
      '[mast] shutdown: the watcher did not close: Error: release failed',
      '[mast] shutdown: the index did not close: Error: close failed',
      'exit 0',
    ]);
  });
});

describe('leaveWhenWorkIsDone: the wait is announced (D259)', () => {
  it('says once that it is waiting when an index run is in flight', async () => {
    const warnings: string[] = [];
    let runs = 3;

    await leaveWhenWorkIsDone({
      closeWatcher: async () => {},
      isIndexing: () => runs > 0,
      wait: async () => { runs--; },
      closeIndex: async () => {},
      warn: (message) => { warnings.push(message); },
      exit: () => {},
    });

    expect(warnings).toEqual([
      '[mast] shutdown: waiting for the index run under way to finish; a second signal leaves at once',
    ]);
  });

  it('says nothing about waiting when no index run is in flight', async () => {
    const warnings: string[] = [];

    await leaveWhenWorkIsDone({
      closeWatcher: async () => {},
      isIndexing: () => false,
      wait: async () => {},
      closeIndex: async () => {},
      warn: (message) => { warnings.push(message); },
      exit: () => {},
    });

    expect(warnings).toEqual([]);
  });
});

describe('leaveNowOnSecondSignal (D259)', () => {
  it('releases the writer lease, then exits 1, because work was cut off', async () => {
    const events: string[] = [];

    await leaveNowOnSecondSignal({
      releaseLease: async () => { events.push('lease released'); },
      warn: (message) => { events.push(message); },
      exit: (code) => { events.push(`exit ${code}`); },
    });

    expect(events).toEqual([
      '[mast] shutdown: second signal, leaving now; the index run under way is cut off and the next start reads every file',
      'lease released',
      'exit 1',
    ]);
  });

  it('still exits 1, and says why, when releasing the lease fails', async () => {
    const events: string[] = [];

    await leaveNowOnSecondSignal({
      releaseLease: async () => { throw new Error('unlink failed'); },
      warn: (message) => { events.push(message); },
      exit: (code) => { events.push(`exit ${code}`); },
    });

    expect(events).toEqual([
      '[mast] shutdown: second signal, leaving now; the index run under way is cut off and the next start reads every file',
      '[mast] shutdown: releasing the writer lease failed: Error: unlink failed',
      'exit 1',
    ]);
  });
});

describe('signalHandler (D259)', () => {
  it('leaves in order on the first signal and leaves at once on the second', () => {
    const calls: string[] = [];
    const onSignal = signalHandler({ first: () => calls.push('first'), second: () => calls.push('second') });

    onSignal();
    onSignal();

    expect(calls).toEqual(['first', 'second']);
  });

  // An MCP client may close stdin and then send SIGTERM. Both ask the server to
  // leave; the signal must not cut off the index run the stdin close is waiting for.
  it('treats a first signal after the stdin close as the first, not the second', () => {
    const calls: string[] = [];
    const onSignal = signalHandler({ first: () => calls.push('first'), second: () => calls.push('second') });

    onSignal();

    expect(calls).toEqual(['first']);
  });
});
