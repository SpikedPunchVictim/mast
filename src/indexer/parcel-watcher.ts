import { join } from 'node:path';
import type { FsWatcher, FsWatcherFactory, ReconciliationInput } from './watcher.js';

// ---------------------------------------------------------------------------
// `@parcel/watcher` behind the FsWatcher seam (ADR 023 stage 2)
//
// One subscription over the project root, where chokidar takes one OS watch per
// path: measured at one open file for a 32,760-file tree against 39,965 inotify
// watches for the same tree watched per path in a Linux container
// (`spikes/s4-parcel/linux-probe.mjs`; `probe.mjs` is the macOS instrument).
//
// The API is injected rather than imported by this module. Two reasons, and both
// are the seam's: the module is native, so the states that matter (a module that
// will not load, a subscription closed before it goes live, a batch the delivery
// layer says it dropped) cannot be produced by driving the real thing; and mast
// must degrade to serving without a watch when the native module is absent, which
// is a path only its absence can exercise.
// ---------------------------------------------------------------------------

/**
 * The three members of `@parcel/watcher` this adapter uses, and the argument
 * lists it calls them with. Taken from the module's own `index.d.ts` at 2.6.0;
 * the default loader below is typed as this interface, which is what keeps the
 * two shapes from drifting apart silently.
 */
export interface ParcelWatcherApi {
  subscribe(dir: string, fn: ParcelCallback, opts?: ParcelOptions): Promise<ParcelSubscription>;
  writeSnapshot(dir: string, snapshot: string, opts?: ParcelOptions): Promise<string>;
  getEventsSince(dir: string, snapshot: string, opts?: ParcelOptions): Promise<readonly ParcelEvent[]>;
}

/** `EventType` in the module's types. */
export type ParcelEventType = 'create' | 'update' | 'delete';

export interface ParcelEvent {
  readonly path: string;
  readonly type: ParcelEventType;
}

/**
 * `Options` in the module's types, narrowed to what mast sets. The module also
 * accepts a `backend`, which is deliberately not used: the default for the
 * platform is the one that was measured.
 */
export interface ParcelOptions {
  readonly ignore?: readonly (string | RegExp)[];
}

export interface ParcelSubscription {
  unsubscribe(): Promise<void>;
}

export type ParcelCallback = (err: Error | null, events: readonly ParcelEvent[]) => unknown;

export interface ParcelWatcherDeps {
  /**
   * The snapshot's absolute path, inside the state directory. It is written before
   * the subscription and read once at the reconciliation, and it must not be inside
   * anything the subscription watches — the state directory is pruned, so mast's own
   * snapshot write produces no event (measured, `spikes/s4-parcel/catchup.mjs`,
   * where a snapshot taken inside the tree was itself reported as a change).
   */
  readonly snapshotPath: string;
  /** Absolute directories to prune. See `FsWatcherOptions.prunePaths`. */
  readonly prunePaths?: readonly string[];
  /** How the module is obtained. Production loads it; tests inject it. */
  readonly loadApi?: () => Promise<ParcelWatcherApi>;
}

export interface ParcelWatcherFactoryDeps {
  /** Absolute state directory the snapshot is kept in. */
  readonly stateDir: string;
  /** Test seam; production loads the module from `node_modules`. */
  readonly loadApi?: () => Promise<ParcelWatcherApi>;
}

/**
 * The snapshot's name in the state directory. It holds no index data and is
 * meaningless after a restart — it is the event source's own bookmark, and the
 * next start overwrites it — so nothing prunes or migrates it.
 */
const SNAPSHOT_FILE = 'watch-snapshot';

/** The factory `startWatchMode` uses when `backend: 'parcel'` is selected. */
export function createParcelWatcherFactory(deps: ParcelWatcherFactoryDeps): FsWatcherFactory {
  return (root, options) =>
    createParcelWatcher(root, {
      snapshotPath: join(deps.stateDir, SNAPSHOT_FILE),
      prunePaths: options.prunePaths ?? [],
      ...(deps.loadApi !== undefined ? { loadApi: deps.loadApi } : {}),
    });
}

/** `add` | `change` | `unlink`, the three events the seam delivers. */
type FileEventName = 'add' | 'change' | 'unlink';

/** The module's three event types, mapped onto the seam's. */
const FILE_EVENT: Readonly<Record<ParcelEventType, FileEventName>> = {
  create: 'add',
  update: 'change',
  delete: 'unlink',
};

/**
 * A watch built on one `@parcel/watcher` subscription over `root`.
 *
 * The watch is established asynchronously — `subscribe` returns a promise — so this
 * returns before it is live. Listeners registered in the same tick as the call are
 * therefore in place before anything can be reported: every report below happens
 * after at least one await. `onReady` is what says it is live, and it is not fired
 * when the subscription could not be established, so a caller that never hears it
 * has a watch that is not watching rather than a silence that means three things
 * (D061).
 */
export function createParcelWatcher(root: string, deps: ParcelWatcherDeps): FsWatcher {
  const fileListeners: Record<FileEventName, Array<(path: string) => void>> = {
    add: [],
    change: [],
    unlink: [],
  };
  const readyListeners: Array<() => void> = [];
  const errorListeners: Array<(err: unknown) => void> = [];
  const gapListeners: Array<(message: string) => void> = [];
  const ignore: readonly (string | RegExp)[] = deps.prunePaths ?? [];

  let api: ParcelWatcherApi | null = null;
  let subscription: ParcelSubscription | null = null;
  let closed = false;
  let unsubscribed = false;

  const report = (err: unknown): void => {
    for (const listener of errorListeners) listener(err);
  };

  const unsubscribe = async (): Promise<void> => {
    const held = subscription;
    if (held === null || unsubscribed) return;
    unsubscribed = true;
    subscription = null;
    try {
      await held.unsubscribe();
    } catch (err) {
      report(new Error(`the watch subscription could not be released: ${String(err)}`));
    }
  };

  const onBatch = (err: Error | null, events: readonly ParcelEvent[]): void => {
    if (closed) return;
    if (err !== null) {
      report(err);
      // Anything parcel reports through this callback means the batch is not to be
      // trusted, and the events are dropped rather than half-delivered: the re-walk
      // the gap listener starts is what supplies the paths, and it reads the tree
      // rather than the batch. Classifying by message would be a string match
      // against a native error, and the two mistakes are not equal — a spurious
      // re-walk costs one walk, a mis-classified lost event costs a stale index.
      for (const listener of gapListeners) listener(err.message);
      return;
    }
    for (const event of events) {
      for (const listener of fileListeners[FILE_EVENT[event.type]]) listener(event.path);
    }
  };

  void (async (): Promise<void> => {
    let loaded: ParcelWatcherApi;
    try {
      loaded = await (deps.loadApi ?? loadParcelWatcherModule)();
    } catch (err) {
      report(new Error(`@parcel/watcher could not be loaded, so nothing is watched: ${String(err)}`));
      return;
    }
    api = loaded;
    if (closed) return;

    const options: ParcelOptions = { ignore: [...ignore] };
    try {
      // Before `subscribe`, and the order is the mechanism: `getEventsSince` at the
      // reconciliation reports what changed after this line, which is the window no
      // event covers — a file written while the subscription was being established
      // produced no event at all, and was reported by this snapshot on both runs.
      await loaded.writeSnapshot(root, deps.snapshotPath, options);
    } catch (err) {
      report(new Error(`the watch snapshot could not be written, so nothing is watched: ${String(err)}`));
      return;
    }
    if (closed) return;

    try {
      const held = await loaded.subscribe(root, onBatch, options);
      // Closed while subscribing: the subscription exists and nothing else knows,
      // so it is released here or the process holds a native one forever.
      if (closed) {
        unsubscribed = true;
        await held.unsubscribe();
        return;
      }
      subscription = held;
    } catch (err) {
      report(new Error(`the project could not be watched: ${String(err)}`));
      return;
    }
    for (const listener of readyListeners) listener();
  })();

  return {
    onFileEvent: (event, listener) => { fileListeners[event].push(listener); },
    onReady: (listener) => { readyListeners.push(listener); },
    onError: (listener) => { errorListeners.push(listener); },
    onGap: (listener) => { gapListeners.push(listener); },

    reconciliation: async (): Promise<ReconciliationInput> => {
      // Gated on the *subscription*, not on the module having loaded: the module
      // arrives before the snapshot is written and before `subscribe` is called, so
      // a watch that failed at either step would otherwise answer this question from
      // a snapshot it does not hold, reporting a stale file set as changes to catch
      // up on (A1 in the review of `df27550`).
      const held = subscription === null || closed ? null : api;
      if (held === null) return { kind: 'none' };
      try {
        // The same `ignore` as the subscription, so the state directory's own churn
        // is not reported as a change to catch up on.
        const events = await held.getEventsSince(root, deps.snapshotPath, { ignore: [...ignore] });
        return { kind: 'changed', paths: events.map((event) => event.path) };
      } catch (err) {
        // A gap, not a quiet nothing. This is the only recovery for the window
        // between the snapshot and the subscription going live, so a snapshot that
        // cannot be read leaves that window covered by nothing at all — the same
        // failure the delivery callback reports, and it gets the same answer (a
        // re-walk) rather than an empty list that a caller cannot tell from "no
        // changes". JIT staleness handling (§9.0) is still the backstop.
        report(new Error(`the watch snapshot could not be read, so no catch-up ran: ${String(err)}`));
        for (const listener of gapListeners) {
          listener(`the watch snapshot could not be read: ${String(err)}`);
        }
        return { kind: 'changed', paths: [] };
      }
    },

    // Nothing to add to. chokidar watches a directory only once told to, which is
    // why the D067 pass hands it the directories it missed; a subscription over the
    // root covers everything beneath it, including directories created later — a
    // write two directories deep in a directory created after `subscribe` arrives
    // like any other (`spikes/s4-parcel/delivery.mjs`).
    add: () => {},

    // One, and it is not the tree: on macOS the whole project is one FSEvents
    // stream, so one is the number that says what this watch could add to the file
    // table. What the tree holds is a different question, answered by the walk.
    watchedPathCount: () => (subscription !== null ? 1 : 0),

    close: async (): Promise<void> => {
      closed = true;
      await unsubscribe();
    },
  };
}

/**
 * The real module, loaded on demand.
 *
 * On demand rather than at import: this is a native addon, and the CLI's startup
 * budget is spent before any watch exists — a `mast search` must not pay for a
 * module only `mast serve` can use.
 */
async function loadParcelWatcherModule(): Promise<ParcelWatcherApi> {
  const mod = await import('@parcel/watcher');
  // Typed as the interface above rather than consumed structurally: this line is
  // where mast's idea of the module meets the module, so a member that is renamed
  // or a signature that moves is a compile error here, not a failure on the first
  // machine that selects this backend.
  const api: ParcelWatcherApi = mod.default;
  return api;
}
