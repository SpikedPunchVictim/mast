import { describe, it, expect } from 'vitest';
import {
  createParcelWatcher,
  type ParcelEvent,
  type ParcelOptions,
  type ParcelSubscription,
  type ParcelWatcherApi,
} from '../parcel-watcher.js';
import type { FsWatcher } from '../watcher.js';

// ---------------------------------------------------------------------------
// The parcel-backed FsWatcher (ADR 023 stage 2), against an injected API.
//
// The API is a dependency here rather than an import, for two reasons that are
// both about the seam: a native module cannot be driven through the states that
// matter (a subscription closed before it goes live, a batch the delivery layer
// says it dropped), and mast must degrade to serving without a watch when the
// module is absent — a path a test can only reach by injecting its absence.
//
// That the injected shape is the module's own shape is not asserted here: the
// default loader is typed as this interface, so `tsc` checks it (see the
// assignability note in `parcel-watcher.ts`).
// ---------------------------------------------------------------------------

const ROOT = '/project';
const SNAPSHOT = '/project/.mast/watch-snapshot';

/** The three calls the adapter makes, and the order it makes them in. */
class FakeParcelApi implements ParcelWatcherApi {
  readonly calls: string[] = [];
  readonly snapshots: Array<{ dir: string; snapshot: string; ignore: readonly (string | RegExp)[] }> = [];
  readonly subscriptions: Array<{ dir: string; ignore: readonly (string | RegExp)[] }> = [];
  readonly since: Array<{ dir: string; snapshot: string }> = [];
  /** Events `getEventsSince` answers with; empty means nothing changed. */
  eventsSince: readonly ParcelEvent[] = [];
  /** Set to make `getEventsSince` reject, as a missing or unreadable snapshot does. */
  sinceError: Error | null = null;
  /** Set to make `writeSnapshot` reject, as a state directory that cannot be written does. */
  snapshotError: Error | null = null;
  unsubscribeCount = 0;
  loadError: Error | null = null;

  private callback: ParcelCallback | null = null;

  /** Set to hold `subscribe` open, so a close can land while it is in flight. */
  subscribeGate: Promise<void> | null = null;
  /** Set to hold the module load open, so a close can land before anything is called. */
  loadGate: Promise<void> | null = null;

  async writeSnapshot(dir: string, snapshot: string, opts?: ParcelOptions): Promise<string> {
    this.calls.push('writeSnapshot');
    if (this.snapshotError !== null) throw this.snapshotError;
    this.snapshots.push({ dir, snapshot, ignore: opts?.ignore ?? [] });
    return snapshot;
  }

  async subscribe(dir: string, fn: ParcelCallback, opts?: ParcelOptions): Promise<ParcelSubscription> {
    this.calls.push('subscribe');
    if (this.subscribeGate !== null) await this.subscribeGate;
    this.callback = fn;
    this.subscriptions.push({ dir, ignore: opts?.ignore ?? [] });
    return { unsubscribe: async () => { this.unsubscribeCount++; } };
  }

  async getEventsSince(dir: string, snapshot: string): Promise<readonly ParcelEvent[]> {
    this.calls.push('getEventsSince');
    this.since.push({ dir, snapshot });
    if (this.sinceError !== null) throw this.sinceError;
    return this.eventsSince;
  }

  /** Deliver a batch, or a delivery-layer error, as the native callback would. */
  deliver(err: Error | null, events: readonly ParcelEvent[] = []): void {
    if (this.callback === null) throw new Error('nothing subscribed yet');
    this.callback(err, events);
  }

  hasSubscribed(): boolean {
    return this.callback !== null;
  }
}

type ParcelCallback = (err: Error | null, events: readonly ParcelEvent[]) => unknown;

interface WatcherHarness {
  readonly api: FakeParcelApi;
  readonly watcher: FsWatcher;
  readonly events: string[];
  readonly errors: string[];
  readonly gaps: string[];
  readyCount(): number;
}

function makeWatcher(overrides: { loadError?: Error; prunePaths?: readonly string[] } = {}): WatcherHarness {
  const api = new FakeParcelApi();
  api.loadError = overrides.loadError ?? null;
  const errors: string[] = [];
  const gaps: string[] = [];
  const events: string[] = [];
  let ready = 0;

  const watcher = createParcelWatcher(ROOT, {
    snapshotPath: SNAPSHOT,
    prunePaths: overrides.prunePaths ?? [],
    loadApi: async () => {
      if (api.loadGate !== null) await api.loadGate;
      if (api.loadError !== null) throw api.loadError;
      return api;
    },
  });

  // Registered synchronously, as `startWatchMode` registers them: the init is
  // async, so nothing can be reported before the caller has had its turn.
  watcher.onReady(() => { ready++; });
  watcher.onError((err) => { errors.push(String(err)); });
  watcher.onGap((message) => { gaps.push(message); });
  watcher.onFileEvent('add', (p) => { events.push(`add ${p}`); });
  watcher.onFileEvent('change', (p) => { events.push(`change ${p}`); });
  watcher.onFileEvent('unlink', (p) => { events.push(`unlink ${p}`); });

  return { api, watcher, events, errors, gaps, readyCount: () => ready };
}

/** Lets the adapter's init run to completion (it awaits only injected promises). */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('createParcelWatcher — the order it establishes the watch in', () => {
  it('snapshots before it subscribes, which is what makes the catch-up possible', async () => {
    const h = makeWatcher();

    await flush();

    // Order is the design. Anything changed after the snapshot is what
    // `getEventsSince` reports as the window no event can cover, and the window is
    // real: measured, a file written between the snapshot and the subscription
    // going live produced no event at all, and was reported by the snapshot pair
    // on both runs (`spikes/s4-parcel/catchup.mjs`).
    expect(h.api.calls).toEqual(['writeSnapshot', 'subscribe']);
  });

  it('fires ready once the subscription is live, and not before', async () => {
    const h = makeWatcher();

    expect(h.readyCount()).toBe(0);
    await flush();

    expect(h.readyCount()).toBe(1);
  });

  it('subscribes to the root, with the prune paths and nothing else', async () => {
    const h = makeWatcher({ prunePaths: ['/project/.git', '/project/.mast'] });

    await flush();

    expect(h.api.subscriptions).toEqual([{ dir: ROOT, ignore: ['/project/.git', '/project/.mast'] }]);
    expect(h.api.snapshots).toEqual([
      { dir: ROOT, snapshot: SNAPSHOT, ignore: ['/project/.git', '/project/.mast'] },
    ]);
  });

  it('reports how many subscriptions it holds, which is the whole tree', async () => {
    const h = makeWatcher();
    // D293. Before the subscription is live the answer is null — this process holds
    // no watch yet — and it said 0, which MAST_SPEC reserves for "a watch holding
    // nothing". The server's handle exists before `subscribe` resolves.
    expect(h.watcher.watchedPathCount()).toBeNull();

    await flush();

    // Not the count of paths beneath it. On macOS the whole tree is one FSEvents
    // stream, and the field exists to say what could fill the file table (D158);
    // the paths beneath it are what the walk counts, and are reported elsewhere.
    expect(h.watcher.watchedPathCount()).toBe(1);
  });
});

describe('createParcelWatcher — the event mapping', () => {
  it('maps create, update and delete onto add, change and unlink', async () => {
    const h = makeWatcher();
    await flush();

    h.api.deliver(null, [
      { path: '/project/src/a.ts', type: 'create' },
      { path: '/project/src/a.ts', type: 'update' },
      { path: '/project/src/gone.ts', type: 'delete' },
    ]);

    expect(h.events).toEqual([
      'add /project/src/a.ts',
      'change /project/src/a.ts',
      'unlink /project/src/gone.ts',
    ]);
  });

  it('delivers a batch as it arrives, duplicates and all', async () => {
    const h = makeWatcher();
    await flush();

    // Coalescing is the scheduler's job, not the backend's: a backend that
    // deduplicated differently would change what the debounce window sees.
    h.api.deliver(null, [
      { path: '/project/a.ts', type: 'update' },
      { path: '/project/a.ts', type: 'update' },
    ]);

    expect(h.events).toEqual(['change /project/a.ts', 'change /project/a.ts']);
  });

  it('ignores a batch delivered after close', async () => {
    const h = makeWatcher();
    await flush();

    await h.watcher.close();
    h.api.deliver(null, [{ path: '/project/late.ts', type: 'create' }]);

    expect(h.events).toEqual([]);
  });
});

describe('createParcelWatcher — a delivery error is a gap', () => {
  it('reports an error and says events may have been lost', async () => {
    const h = makeWatcher();
    await flush();

    // The measured message (`spikes/s4-parcel/aged.mjs`): a subscription made
    // within about half a minute of a large write answers with it.
    h.api.deliver(new Error('Events were dropped by the FSEvents client. File system must be re-scanned.'));

    expect(h.errors).toHaveLength(1);
    expect(h.gaps).toHaveLength(1);
    expect(h.gaps[0]).toContain('must be re-scanned');
  });

  it('treats an unrecognised delivery error as a gap too', async () => {
    const h = makeWatcher();
    await flush();

    // Classifying by message means a string match against a native error, and the
    // two mistakes are not equal: a spurious re-scan costs one walk, a
    // mis-classified lost event costs an index that is quietly stale. So any error
    // from the delivery callback means this batch is not to be trusted.
    h.api.deliver(new Error('EMFILE: too many open files'));

    expect({ errors: h.errors.length, gaps: h.gaps.length }).toEqual({ errors: 1, gaps: 1 });
  });

  it('reports a module that will not load, and never claims a watch', async () => {
    const h = makeWatcher({ loadError: new Error('Cannot find module @parcel/watcher') });

    await flush();

    expect(h.api.calls).toEqual([]);
    expect(h.readyCount()).toBe(0);
    expect(h.errors.join(' ')).toContain('Cannot find module @parcel/watcher');
    // Never a gap: no events were lost, there was never a watch to lose them from.
    expect(h.gaps).toEqual([]);
  });

  it('reports a snapshot that cannot be written, and does not subscribe', async () => {
    const h = makeWatcher();
    h.api.snapshotError = new Error('EACCES: permission denied');

    await flush();

    expect(h.api.calls).toEqual(['writeSnapshot']);
    expect(h.errors.join(' ')).toContain('EACCES');
  });
});

describe('createParcelWatcher — the reconciliation input', () => {
  it('reports what changed since the snapshot, as paths', async () => {
    const h = makeWatcher();
    h.api.eventsSince = [
      { path: '/project/src/in-the-window.ts', type: 'create' },
      { path: '/project/src', type: 'update' },
    ];
    await flush();

    const input = await h.watcher.reconciliation();

    // Directories arrive in this list — the root and every directory touched — and
    // are left in: which of these mast indexes is decided by the same rule the
    // events go through, not by the backend.
    expect(input).toEqual({
      kind: 'changed',
      paths: ['/project/src/in-the-window.ts', '/project/src'],
    });
    expect(h.api.since).toEqual([{ dir: ROOT, snapshot: SNAPSHOT }]);
  });

  it('answers with nothing changed rather than throwing when the snapshot cannot be read', async () => {
    const h = makeWatcher();
    h.api.sinceError = new Error('ENOENT: no such file or directory');
    await flush();

    const input = await h.watcher.reconciliation();

    // Empty, because the snapshot is the only thing that could have answered; and a
    // gap, because a snapshot that cannot be read leaves the window between it and
    // the subscription covered by nothing at all — the same failure the delivery
    // callback reports, answered the same way rather than with a list a caller
    // cannot tell apart from "no changes".
    expect(input).toEqual({ kind: 'changed', paths: [] });
    expect(h.errors.join(' ')).toContain('ENOENT');
    expect(h.gaps).toHaveLength(1);
  });

  it('says there is no watch when the subscription never arrived', async () => {
    const h = makeWatcher();
    h.api.snapshotError = new Error('the state directory is not writable');
    await flush();

    // The module has loaded and there is no subscription, which is the state A1 in
    // the review of `df27550` reported as a set of changes to catch up on. Not the
    // same answer as a watch that saw nothing.
    expect(await h.watcher.reconciliation()).toEqual({ kind: 'none' });
    expect(h.api.since).toEqual([]);
  });

  it('says there is no watch while the subscription is still in flight', async () => {
    const h = makeWatcher();
    let release = (): void => {};
    h.api.subscribeGate = new Promise<void>((resolve) => { release = resolve; });
    await flush();

    expect(await h.watcher.reconciliation()).toEqual({ kind: 'none' });

    release();
    await flush();
    h.api.eventsSince = [{ path: '/project/a.ts', type: 'update' }];
    expect(await h.watcher.reconciliation()).toEqual({ kind: 'changed', paths: ['/project/a.ts'] });
  });

  it('says there is no watch once it has been closed', async () => {
    const h = makeWatcher();
    await flush();

    await h.watcher.close();

    expect(await h.watcher.reconciliation()).toEqual({ kind: 'none' });
  });

  it('makes no call beyond the snapshot and the subscription', async () => {
    const h = makeWatcher();
    await flush();

    // A subscription over the root covers everything beneath it, including
    // directories created later — a write two directories deep in a directory created
    // after `subscribe` arrives like any other (`spikes/s4-parcel/delivery.mjs`) — so
    // there is nothing for the catch-up to hand over and no call to make for it.
    expect(h.api.calls).toEqual(['writeSnapshot', 'subscribe']);
  });
});

describe('createParcelWatcher — closing', () => {
  it('does not subscribe when it is closed while the module is still loading', async () => {
    let releaseLoad = (): void => {};
    const h = makeWatcher();
    h.api.loadGate = new Promise<void>((resolve) => { releaseLoad = resolve; });

    // Closed inside the init's first await, before anything has been called: the
    // earliest a caller can abandon a watch, and it must leave nothing behind.
    await h.watcher.close();
    releaseLoad();
    await flush();

    expect(h.api.calls).toEqual([]);
    expect(h.api.unsubscribeCount).toBe(0);
    expect(h.readyCount()).toBe(0);
  });

  it('unsubscribes once, and reports holding nothing afterwards', async () => {
    const h = makeWatcher();
    await flush();

    await h.watcher.close();

    expect(h.api.unsubscribeCount).toBe(1);
    expect(h.watcher.watchedPathCount()).toBeNull();
  });

  it('unsubscribes a subscription that arrives after close', async () => {
    const h = makeWatcher();
    let release = (): void => {};
    h.api.subscribeGate = new Promise<void>((resolve) => { release = resolve; });
    await flush();

    // Closed while `subscribe` is in flight — a server that leaves during its own
    // startup. The subscription arrives afterwards, and nothing else knows it
    // exists, so it is released here or the process holds a native one forever.
    expect(h.api.hasSubscribed()).toBe(false);
    await h.watcher.close();
    release();
    await flush();

    expect(h.api.unsubscribeCount).toBe(1);
    expect(h.readyCount()).toBe(0);
  });

  it('does no work at all when it is closed before the init has run', async () => {
    const h = makeWatcher();

    // Nothing has been created yet, so there is nothing to release: the init stops
    // at its first closed check rather than snapshotting a tree nobody is watching.
    await h.watcher.close();
    await flush();

    expect(h.api.calls).toEqual([]);
    expect(h.api.unsubscribeCount).toBe(0);
  });

  it('announces no readiness when it was closed before going live', async () => {
    const h = makeWatcher();

    await h.watcher.close();
    await flush();

    expect(h.readyCount()).toBe(0);
  });

  it('closing twice unsubscribes once and does not reject', async () => {
    const h = makeWatcher();
    await flush();

    await h.watcher.close();
    await expect(h.watcher.close()).resolves.toBeUndefined();

    expect(h.api.unsubscribeCount).toBe(1);
  });

  it('closes without a subscription when the module never loaded', async () => {
    const h = makeWatcher({ loadError: new Error('nope') });
    await flush();

    await expect(h.watcher.close()).resolves.toBeUndefined();

    expect(h.api.unsubscribeCount).toBe(0);
  });
});
