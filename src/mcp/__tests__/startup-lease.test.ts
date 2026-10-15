// A server that will not watch holds the writer lease only for its startup work
// (D247). serve() itself opens a stdio transport and a real database, so this
// tests the policy it applies, at the layer where it lives (see serve-freshness-wiring.test.ts).
import { describe, it, expect } from 'vitest';
import { lostWriterLeaseMessage, releaseLeaseAfterStartupIfNotWatching } from '../server.js';

/** A promise the test settles by hand, so "before" and "after" the startup run can be asserted. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('releaseLeaseAfterStartupIfNotWatching (D247)', () => {
  it('a server that will not watch releases the lease once its startup run has finished', async () => {
    const startup = deferred();
    let releases = 0;

    releaseLeaseAfterStartupIfNotWatching({
      watch: false,
      startup: startup.promise,
      release: () => { releases++; return Promise.resolve(); },
    });
    const releasesWhileRunning = releases;
    startup.resolve();
    await startup.promise;
    await Promise.resolve();

    expect({ whileRunning: releasesWhileRunning, afterRun: releases }).toEqual({ whileRunning: 0, afterRun: 1 });
  });

  it('a server that will not watch releases the lease even when its startup run fails', async () => {
    let releases = 0;

    releaseLeaseAfterStartupIfNotWatching({
      watch: false,
      startup: Promise.reject(new Error('startup reindex failed')),
      release: () => { releases++; return Promise.resolve(); },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(releases).toBe(1);
  });

  it('a watching server keeps the lease after its startup run', async () => {
    let releases = 0;

    releaseLeaseAfterStartupIfNotWatching({
      watch: true,
      startup: Promise.resolve(),
      release: () => { releases++; return Promise.resolve(); },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(releases).toBe(0);
  });
});

describe('lostWriterLeaseMessage (D260)', () => {
  it('a server that does not watch says it does not wait for the lease again', () => {
    expect(lostWriterLeaseMessage(false)).toBe(
      '[mast] writer: lost the writer lease; this server does not watch, so it does not wait for it again',
    );
  });

  it('a watching server keeps saying it waits for the lease again', () => {
    expect(lostWriterLeaseMessage(true)).toBe(
      '[mast] writer: lost the writer lease, stopped watching and waiting for it again',
    );
  });
});
