import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { resolveConfig } from '../../store/config.js';
import {
  WatchScheduler, shouldWatchPath, startWatchMode, findUnwatchedEntries, countWatchedPaths,
  type WatchPathFilter, type WatchHandle, type StartWatchModeOptions,
  type FsWatcher, type FsWatcherOptions, type ListedEntry, type ReconciliationInput,
} from '../watcher.js';

// ---------------------------------------------------------------------------
// WatchScheduler — debounce / coalesce / single-flight (fake timers, no chokidar)
// ---------------------------------------------------------------------------

const DEBOUNCE = 500;

/**
 * A temp directory, canonicalised, because `startWatchMode` canonicalises the
 * project root it is given. On macOS `tmpdir()` is under `/var`, a symlink to
 * `/private/var`, so a fixture left unresolved is a different string from the root
 * the watcher actually watches and every path built from it would read as outside
 * the project. That is the spelling hazard the canonicalisation exists for
 * (`store/paths.ts`), and a fixture must not be the thing that trips it.
 */
function tempProjectDir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** A promise and the function that resolves it. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve = (): void => {};
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

interface Harness {
  /**
   * Assigned immediately after the literal, never reassigned afterwards — so it is
   * mutable for one reason only: `WatchScheduler`'s `onBatch` closes over the harness,
   * so the harness has to exist before the scheduler does. Declaring it `readonly`
   * made `makeHarness` a type error that nothing reported, because test files were
   * outside `tsc`'s view until `tsconfig.test.json`.
   */
  scheduler: WatchScheduler;
  readonly batches: string[][];
  readonly warnings: string[];
  /** Resolvers for in-flight onBatch promises, in call order. */
  readonly resolvers: Array<{ resolve: () => void; reject: (err: Error) => void }>;
  /** Number of onBatch calls currently in flight. */
  inFlight: number;
  maxInFlight: number;
}

/** Scheduler wired to a manually-resolvable onBatch so runs can be held open. */
function makeHarness(opts: { autoResolve?: boolean; maxConsecutiveFailures?: number } = {}): Harness {
  const h: Harness = {
    scheduler: undefined as unknown as WatchScheduler,
    batches: [],
    warnings: [],
    resolvers: [],
    inFlight: 0,
    maxInFlight: 0,
  };
  h.scheduler = new WatchScheduler({
    debounceMs: DEBOUNCE,
    ...(opts.maxConsecutiveFailures !== undefined
      ? { maxConsecutiveFailures: opts.maxConsecutiveFailures }
      : {}),
    onWarn: (m) => h.warnings.push(m),
    onBatch: (paths) => {
      h.batches.push([...paths]);
      h.inFlight++;
      h.maxInFlight = Math.max(h.maxInFlight, h.inFlight);
      return new Promise<void>((resolve, reject) => {
        if (opts.autoResolve !== false) {
          h.inFlight--;
          resolve();
          return;
        }
        h.resolvers.push({
          resolve: () => { h.inFlight--; resolve(); },
          reject: (err) => { h.inFlight--; reject(err); },
        });
      });
    },
  });
  return h;
}

describe('WatchScheduler', () => {
  // Scoped here, not file-wide: `startWatchMode` now waits on a real settle timer
  // before announcing readiness, and a test awaiting `onReady` hangs under fake timers.
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces rapid events on the same file into one batch entry', async () => {
    const h = makeHarness();

    h.scheduler.notify('a.ts');
    await vi.advanceTimersByTimeAsync(100);
    h.scheduler.notify('a.ts');
    h.scheduler.notify('a.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE);

    expect(h.batches).toEqual([['a.ts']]);
  });

  it('batches distinct files arriving within the debounce window', async () => {
    const h = makeHarness();

    h.scheduler.notify('a.ts');
    h.scheduler.notify('b.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE);

    expect(h.batches).toEqual([['a.ts', 'b.ts']]);
  });

  it('each new event resets the debounce timer', async () => {
    const h = makeHarness();

    h.scheduler.notify('a.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE - 100);
    h.scheduler.notify('b.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE - 100);
    // Neither timer has fully elapsed since its most recent reset.
    expect(h.batches).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(h.batches).toEqual([['a.ts', 'b.ts']]);
  });

  it('queues events arriving mid-run into a follow-up batch (single-flight)', async () => {
    const h = makeHarness({ autoResolve: false });

    h.scheduler.notify('a.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    expect(h.batches).toEqual([['a.ts']]);

    // Run 1 still in flight — new event must not start an overlapping run.
    h.scheduler.notify('b.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    expect(h.batches).toHaveLength(1);
    expect(h.maxInFlight).toBe(1);

    h.resolvers[0]!.resolve();
    await vi.advanceTimersByTimeAsync(DEBOUNCE);

    expect(h.batches).toEqual([['a.ts'], ['b.ts']]);
    expect(h.maxInFlight).toBe(1);
  });

  it('requeues the batch with a warning when onBatch fails, then retries', async () => {
    const h = makeHarness({ autoResolve: false });

    h.scheduler.notify('a.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    h.resolvers[0]!.reject(new Error('structure.lock held'));
    await vi.advanceTimersByTimeAsync(DEBOUNCE);

    // Retry carries the same path; the failure was logged, not silent.
    expect(h.batches).toEqual([['a.ts'], ['a.ts']]);
    expect(h.warnings.some((w) => w.includes('structure.lock held'))).toBe(true);

    h.resolvers[1]!.resolve();
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    expect(h.batches).toHaveLength(2);
  });

  it('drops the batch with a warning after max consecutive failures', async () => {
    const h = makeHarness({ autoResolve: false, maxConsecutiveFailures: 2 });

    h.scheduler.notify('a.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    h.resolvers[0]!.reject(new Error('boom'));
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    h.resolvers[1]!.reject(new Error('boom'));
    await vi.advanceTimersByTimeAsync(DEBOUNCE * 2);

    // Two attempts, then the batch is dropped — never a third run.
    expect(h.batches).toHaveLength(2);
    expect(h.warnings.some((w) => w.includes('dropping'))).toBe(true);
  });

  it('close() cancels a pending debounce and ignores later notifications', async () => {
    const h = makeHarness();

    h.scheduler.notify('a.ts');
    h.scheduler.close();
    h.scheduler.notify('b.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE * 2);

    expect(h.batches).toHaveLength(0);
  });

  it('whenIdle() resolves only once the batch in flight has settled', async () => {
    const h = makeHarness({ autoResolve: false });
    h.scheduler.notify('a.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    let idle = false;
    const waiting = h.scheduler.whenIdle().then(() => { idle = true; });

    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    const idleWhileRunning = idle;
    h.resolvers[0]!.resolve();
    await waiting;

    expect({ idleWhileRunning, idle }).toEqual({ idleWhileRunning: false, idle: true });
  });

  it('whenIdle() resolves once a batch in flight has failed', async () => {
    const h = makeHarness({ autoResolve: false });
    h.scheduler.notify('a.ts');
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    const waiting = h.scheduler.whenIdle();

    h.resolvers[0]!.reject(new Error('boom'));

    await expect(waiting).resolves.toBeUndefined();
  });

  it('whenIdle() resolves at once when nothing is running', async () => {
    const h = makeHarness();

    await expect(h.scheduler.whenIdle()).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// shouldWatchPath — extension / exclude / state-dir filtering
// ---------------------------------------------------------------------------

describe('shouldWatchPath', () => {
  const filter: WatchPathFilter = {
    projectRoot: '/proj',
    stateDir: '/proj/.mast',
    extensions: ['.ts', '.md'],
    excludeRegexes: [/^(.+\/)?node_modules\/.*$/, /^dist\/.*$/],
    dotDirs: ['.agents', '..scratch'],
  };

  it('accepts a source file with a watched extension', () => {
    expect(shouldWatchPath(filter, '/proj/src/index.ts')).toBe(true);
    expect(shouldWatchPath(filter, '/proj/README.md')).toBe(true);
  });

  /**
   * "Inside the state directory" is true of every project file when the state
   * directory is the project root or above it. Read literally, that turned
   * watch mode off without a word; the walker indexes those files regardless.
   */
  it.each([
    ['the project root', '/work/proj'],
    ['a directory above the project root', '/work'],
  ])('accepts a source file when the state directory is %s', (_label, stateDir) => {
    const containing: WatchPathFilter = { ...filter, projectRoot: '/work/proj', stateDir };

    expect(shouldWatchPath(containing, '/work/proj/src/index.ts')).toBe(true);
  });

  it('rejects unwatched extensions', () => {
    expect(shouldWatchPath(filter, '/proj/image.png')).toBe(false);
  });

  it('rejects anything under the state directory (self-trigger loop hazard)', () => {
    expect(shouldWatchPath(filter, '/proj/.mast/graph.db')).toBe(false);
    expect(shouldWatchPath(filter, '/proj/.mast/lance/chunks.ts')).toBe(false);
  });

  it('rejects paths matching exclude patterns', () => {
    expect(shouldWatchPath(filter, '/proj/node_modules/pkg/index.ts')).toBe(false);
    expect(shouldWatchPath(filter, '/proj/dist/out.ts')).toBe(false);
  });

  it('rejects paths outside the project root', () => {
    expect(shouldWatchPath(filter, '/elsewhere/file.ts')).toBe(false);
  });

  it('rejects a file in a dot directory that include_dot_dirs does not name', () => {
    expect(shouldWatchPath(filter, '/proj/.history/src/index.ts')).toBe(false);
  });

  // `relative()` returns `..scratch/note.md` for this path. Reading a leading
  // `..` as "outside the root" dropped every event in such a directory.
  it('accepts a file in a named directory whose name starts with two dots', () => {
    expect(shouldWatchPath(filter, '/proj/..scratch/note.md')).toBe(true);
  });

  it('accepts a file in a dot directory that include_dot_dirs names', () => {
    expect(shouldWatchPath(filter, '/proj/.agents/notes/plan.md')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// findUnwatchedEntries — which on-disk entries chokidar does not know (D067)
// ---------------------------------------------------------------------------

describe('findUnwatchedEntries', () => {
  const root = '/proj';

  /** In-memory disk: directory -> entries. A missing key rejects like ENOENT. */
  function fakeDisk(tree: Record<string, readonly ListedEntry[]>) {
    return async (directory: string): Promise<readonly ListedEntry[]> => {
      const entries = tree[directory];
      if (entries === undefined) throw new Error(`ENOENT: ${directory}`);
      return entries;
    };
  }
  const file = (name: string): ListedEntry => ({ name, isDirectory: false, isFile: true });
  const dir = (name: string): ListedEntry => ({ name, isDirectory: true, isFile: false });
  const notIgnored = (): boolean => false;

  it('reports a file that is on disk but unknown to the watcher', async () => {
    const result = await findUnwatchedEntries({
      watched: { '/proj': ['known.ts'] },
      projectRoot: root,
      listDirectory: fakeDisk({ '/proj': [file('known.ts'), file('missed.ts')] }),
      isIgnored: notIgnored,
    });

    expect(result.files).toEqual(['/proj/missed.ts']);
  });

  it('looks inside a watched directory whose name starts with two dots', async () => {
    const result = await findUnwatchedEntries({
      watched: { '/proj/..scratch': [] },
      projectRoot: root,
      listDirectory: fakeDisk({ '/proj/..scratch': [file('missed.md')] }),
      isIgnored: notIgnored,
    });

    expect(result.files).toEqual(['/proj/..scratch/missed.md']);
  });

  it('does not report a file the watcher already knows', async () => {
    const result = await findUnwatchedEntries({
      watched: { '/proj': ['known.ts'] },
      projectRoot: root,
      listDirectory: fakeDisk({ '/proj': [file('known.ts')] }),
      isIgnored: notIgnored,
    });

    expect(result.files).toEqual([]);
  });

  it('reports an unknown directory and the files inside it, handing only the directory to the watcher', async () => {
    const result = await findUnwatchedEntries({
      watched: { '/proj': [] },
      projectRoot: root,
      listDirectory: fakeDisk({
        '/proj': [dir('newdir')],
        '/proj/newdir': [file('a.ts'), dir('deep')],
        '/proj/newdir/deep': [file('b.ts')],
      }),
      isIgnored: notIgnored,
    });

    expect({ files: result.files, directories: result.directories, roots: result.roots }).toEqual({
      files: ['/proj/newdir/a.ts', '/proj/newdir/deep/b.ts'],
      directories: ['/proj/newdir', '/proj/newdir/deep'],
      roots: ['/proj/newdir'],
    });
  });

  it('tells the predicate which entries are files, so a file can be ignored by its name alone', async () => {
    const result = await findUnwatchedEntries({
      watched: { '/proj': [] },
      projectRoot: root,
      listDirectory: fakeDisk({
        '/proj': [file('logo.png'), dir('icons.png'), { name: 'link.png', isDirectory: false, isFile: false }],
        '/proj/icons.png': [],
      }),
      isIgnored: (p, isFile) => isFile && p.endsWith('.png'),
    });

    expect(result.roots).toEqual(['/proj/icons.png', '/proj/link.png']);
  });

  it('skips ignored entries, and does not descend into an ignored directory', async () => {
    const result = await findUnwatchedEntries({
      watched: { '/proj': [] },
      projectRoot: root,
      listDirectory: fakeDisk({
        '/proj': [dir('node_modules'), file('skip.ts'), file('keep.ts')],
        // No entry for node_modules: descending would reject and surface as a failure.
      }),
      isIgnored: (p) => p === '/proj/node_modules' || p === '/proj/skip.ts',
    });

    expect({ files: result.files, failures: result.failures.length }).toEqual({
      files: ['/proj/keep.ts'],
      failures: 0,
    });
  });

  it('ignores watched directories outside the project root (chokidar tracks the root inside its parent)', async () => {
    const result = await findUnwatchedEntries({
      watched: { '/': ['proj', 'other'], '/proj': [] },
      projectRoot: root,
      listDirectory: fakeDisk({ '/': [dir('proj'), dir('other')], '/proj': [] }),
      isIgnored: notIgnored,
    });

    expect(result.roots).toEqual([]);
  });

  it('records a directory that cannot be listed and still reports what the others held', async () => {
    const result = await findUnwatchedEntries({
      watched: { '/proj': [], '/proj/gone': [] },
      projectRoot: root,
      listDirectory: fakeDisk({ '/proj': [file('missed.ts')] }),
      isIgnored: notIgnored,
    });

    expect({ files: result.files, failed: result.failures.map((f) => f.directory) }).toEqual({
      files: ['/proj/missed.ts'],
      failed: ['/proj/gone'],
    });
  });

  it('lists nothing once its signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let listed = 0;

    await findUnwatchedEntries({
      watched: { '/proj': [] },
      projectRoot: root,
      listDirectory: async () => { listed++; return []; },
      isIgnored: notIgnored,
      signal: controller.signal,
    });

    expect(listed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// startWatchMode — the wiring itself (D061), against both backends
// ---------------------------------------------------------------------------

/**
 * ADR 023 stage 2 puts a second backend behind the seam. Both run through
 * everything below rather than the new one being covered separately, because the
 * question is not "does parcel deliver events" — `spikes/s4-parcel/delivery.mjs`
 * answers that — but "does `startWatchMode` still mean what its `onReady` contract
 * says when the thing underneath it is a different kind of watch". Stage 3 deletes
 * the first.
 */
const BACKENDS = ['chokidar', 'parcel'] as const;
type Backend = (typeof BACKENDS)[number];

/**
 * What `watchedPathCount` reports, and it deliberately differs. chokidar holds one
 * OS watch per file and directory, so the tree is the cost (D158); a subscription
 * over the root holds one whatever the size of the tree, which is the whole point
 * of the backend (ADR 023 decision 1).
 */
const HELD_PATHS: Record<Backend, number> = { chokidar: 5, parcel: 1 };

/**
 * Until now this function had no test: `WatchScheduler` and `shouldWatchPath`
 * above are pure and were covered, and everything that made them a *watcher*
 * was not. D061 lived in that gap — the watcher starts after `serve` accepts
 * connections and chokidar's initial scan (`ignoreInitial: true`) announced
 * readiness to nobody, so a file created inside that window is treated as
 * pre-existing and fires no event at all. Silence covered three different
 * states: watching, not watching yet, and failed to start.
 */
describe.each(BACKENDS)('startWatchMode (%s)', (backend) => {
  let dir: string;
  let handles: WatchHandle[];

  beforeEach(() => {
    dir = tempProjectDir('mast-watch-ready-');
    writeFileSync(join(dir, 'seed.ts'), 'export const seed = 1;\n');
    handles = [];
  });

  afterEach(async () => {
    for (const h of handles) await h.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  function start(options: Partial<StartWatchModeOptions> = {}): WatchHandle {
    const config = resolveConfig({ projectRoot: dir });
    // The parcel backend keeps its snapshot in the state directory, which a real
    // server has by the time it watches — `bootstrapState` runs before the watcher.
    // Created here rather than by the adapter: the state directory belongs to the
    // store, and a watcher that made one would be making a directory it does not own.
    mkdirSync(config.resolved_state_dir, { recursive: true });
    const handle = startWatchMode({
      config,
      runBatch: async () => {},
      onWarn: () => {},
      debounceMs: 20,
      backend,
      ...options,
    });
    handles.push(handle);
    return handle;
  }

  it('announces readiness once the initial scan has finished', async () => {
    let readyCount = 0;
    const ready = new Promise<void>((resolve) => {
      start({ onReady: () => { readyCount++; resolve(); } });
    });

    await expect(ready).resolves.toBeUndefined();
    expect(readyCount).toBe(1);
  }, 20_000);

  // D158. What a watch holds was counted by hand with `lsof` for as long as the
  // hazard has been known, and reported nowhere: six servers of 0.4.0 held 94,528
  // of this machine's 122,880 file handles between them, and every process on the
  // machine stopped being able to open files. On macOS each watched path is one OS
  // watch for the life of the server, so this number is that cost.
  describe('what it holds (D158)', () => {
    it('counts what the watch holds, once the scan has settled', async () => {
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
      writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 1;\n');
      const ready = new Promise<void>((resolve) => {
        start({ onReady: () => { resolve(); } });
      });
      const handle = handles[handles.length - 1] as WatchHandle;

      await ready;

      // chokidar: the root as it records it, `seed.ts`, `src/`, and the two files
      // under it. Directories are in the number rather than subtracted: on this
      // platform each watched path is one OS watch, which is the cost being counted.
      // parcel: one subscription, whatever is beneath it.
      expect(handle.watchedPathCount()).toBe(HELD_PATHS[backend]);
    }, 20_000);

    // The claim the doc makes — that this number is the number of OS watches libuv
    // holds — is measured, not asserted here: `process.getActiveResourcesInfo()` is
    // process-wide, and this file's other tests are closing their own watchers
    // alongside, so the delta is not a stable instrument inside a shared test
    // process. Measured out of band twice with the built watcher: a fixture of 43
    // paths holds 43 `FSEventWrap` resources, and 9 paths hold 9. The script is
    // `spikes/s3-in-process/count.mjs` in the proposal that filed this.
    it('counts nothing after the watch is closed', async () => {
      const ready = new Promise<void>((resolve) => {
        start({ onReady: () => { resolve(); } });
      });
      const handle = handles[handles.length - 1] as WatchHandle;
      await ready;

      await handle.close();

      expect(handle.watchedPathCount()).toBe(0);
    }, 20_000);
  });

  /**
   * The point of the signal, not just its existence: an observer that waits for
   * it can create a file and rely on the event arriving. A readiness callback
   * that fired before the scan completed would satisfy the test above and still
   * leave D061 exactly where it was.
   */
  it('delivers events for files created after readiness was announced', async () => {
    const batches: string[][] = [];
    await new Promise<void>((resolve) => {
      start({
        onReady: resolve,
        runBatch: async (paths) => { batches.push([...paths]); },
      });
    });

    writeFileSync(join(dir, 'created-after-ready.ts'), 'export const later = 2;\n');

    // The budget is deliberately far larger than the latency this ever exhibits (delivery is
    // sub-second in isolation). It is not a claim about speed — the assertion is "eventually
    // delivered", and any bound tight enough to fail under load is asserting a latency the
    // test never meant to. At 10 s this failed once in five full-suite runs while passing
    // 3/3 alone: 98 forked test processes starve a chokidar callback for longer than seems
    // plausible, and a flaky pin on a defect fix is worse than none, because the first
    // response to it is to re-run rather than to read (LEDGER D064).
    await vi.waitFor(() => {
      expect(batches.flat().some((p) => p.endsWith('created-after-ready.ts'))).toBe(true);
    }, { timeout: 45_000, interval: 50 });
  }, 60_000);

  /**
   * The spelling hazard, pinned on both backends. A project root may be reached
   * through a symbolic link, and a backend reports the canonical path *whatever* it
   * was subscribed with — measured, `spikes/s4-parcel/path-spelling.mjs`. Before
   * `startWatchMode` canonicalised the root, every event of such a project failed
   * the scope test as "outside the project": a watch that announced readiness and
   * then delivered nothing, with nothing said (D282).
   */
  it('delivers events for a project root reached through a symbolic link', async () => {
    const real = join(dir, 'real-root');
    mkdirSync(real);
    writeFileSync(join(real, 'seed.ts'), 'export const seed = 1;\n');
    const link = join(dir, 'link-root');
    symlinkSync(real, link);

    const batches: string[][] = [];
    const config = resolveConfig({ projectRoot: link });
    mkdirSync(config.resolved_state_dir, { recursive: true });
    const ready = new Promise<void>((resolve) => {
      const handle = startWatchMode({
        config,
        backend,
        debounceMs: 20,
        runBatch: async (paths) => { batches.push([...paths]); },
        onWarn: () => {},
        onReady: resolve,
      });
      handles.push(handle);
    });
    await ready;

    // Written through the link, which is the spelling a user would use.
    writeFileSync(join(link, 'created-through-the-link.ts'), 'export const l = 1;\n');

    // The 45 s budget is the one the delivery test above argues for, inherited rather
    // than measured here: this test's own observation is a parcel delivery in the
    // tens of milliseconds, and the reason the budget is far larger than that is
    // D064's — a limit tight enough to fail under load asserts a latency the test
    // never meant to. It is a deliberate copy, not a default (S-12).
    await vi.waitFor(() => {
      expect(batches.flat().some((p) => p.endsWith('created-through-the-link.ts'))).toBe(true);
    }, { timeout: 45_000, interval: 50 });
  }, 60_000);

  it('is optional — a caller that does not want the signal still watches', async () => {
    const batches: string[][] = [];
    start({ runBatch: async (paths) => { batches.push([...paths]); } });

    await vi.waitFor(() => {
      writeFileSync(join(dir, 'no-ready-callback.ts'), 'export const x = 3;\n');
      expect(batches.flat().some((p) => p.endsWith('no-ready-callback.ts'))).toBe(true);
    }, { timeout: 10_000, interval: 100 });
  }, 20_000);
});

// ---------------------------------------------------------------------------
// startWatchMode against a fake watcher — the D067 gap, made deterministic
// ---------------------------------------------------------------------------

/**
 * D067: chokidar's `ready` fires before the OS watch delivers events, so a file
 * created just after it can produce no event at all. Real chokidar loses that race
 * about 2% of the time under load, which no test can pin. This fake never emits
 * `add`, i.e. it loses the race every time.
 */
class FakeWatcher implements FsWatcher {
  watched: Record<string, string[]> = {};
  readonly added: string[][] = [];
  closeCount = 0;
  private readyListeners: Array<() => void> = [];
  private gapListeners: Array<(message: string) => void> = [];

  onFileEvent(): void {}
  onError(): void {}
  onGap(listener: (message: string) => void): void { this.gapListeners.push(listener); }
  onReady(listener: () => void): void { this.readyListeners.push(listener); }
  reconciliation = async (): Promise<ReconciliationInput> => ({ kind: 'watched', watched: this.watched });
  add(paths: readonly string[]): void { this.added.push([...paths]); }
  watchedPathCount(): number { return countWatchedPaths(this.watched); }
  async close(): Promise<void> { this.closeCount++; }
  emitReady(): void { for (const l of this.readyListeners) l(); }
  /** As `@parcel/watcher` reports lost events, through its subscribe callback. */
  emitGap(message: string): void { for (const l of this.gapListeners) l(message); }
}

/**
 * A backend that cannot say what it holds, only what changed since it was built —
 * the second of the two answers in `ReconciliationInput`, and the one
 * `createParcelWatcher` gives.
 */
class ChangingFakeWatcher extends FakeWatcher {
  changed: string[] = [];
  override reconciliation = async (): Promise<ReconciliationInput> => ({
    kind: 'changed',
    paths: this.changed,
  });
}

/**
 * The predicate handed to chokidar decides which directories get an OS watch at
 * all. It has to agree with the walker: a directory the walker enters and the
 * watcher prunes is a file that changes without the index hearing about it.
 */
describe('startWatchMode — which directories it asks chokidar to ignore', () => {
  let dir: string;
  let handle: WatchHandle | undefined;

  beforeEach(() => {
    dir = tempProjectDir('mast-watch-dot-');
  });

  afterEach(async () => {
    await handle?.close().catch(() => {});
    handle = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  function ignoredPredicate(
    includeDotDirs: readonly string[],
    otherConfig: Record<string, unknown> = {},
  ): FsWatcherOptions['ignored'] {
    writeFileSync(join(dir, 'mast.config.json'), JSON.stringify({ include_dot_dirs: includeDotDirs, ...otherConfig }));
    let ignored: FsWatcherOptions['ignored'] | undefined;
    handle = startWatchMode({
      config: resolveConfig({ projectRoot: dir }),
      runBatch: async () => {},
      onWarn: () => {},
      watcherFactory: (_root, opts) => { ignored = opts.ignored; return new FakeWatcher(); },
    });
    if (ignored === undefined) throw new Error('the watcher factory was not called');
    return ignored;
  }

  it('ignores a dot directory that include_dot_dirs does not name', () => {
    const ignored = ignoredPredicate(['.agents']);

    expect(ignored(join(dir, '.git'))).toBe(true);
  });

  it('descends into a dot directory that include_dot_dirs names', () => {
    const ignored = ignoredPredicate(['.agents']);

    expect(ignored(join(dir, '.agents'))).toBe(false);
    expect(ignored(join(dir, '.agents', 'notes', 'plan.md'))).toBe(false);
  });

  it('descends into the dot-leading parent of a named subdirectory', () => {
    const ignored = ignoredPredicate(['.github/workflows']);

    expect(ignored(join(dir, '.github'))).toBe(false);
    expect(ignored(join(dir, '.github', 'actions'))).toBe(true);
  });

  it('descends into a named directory whose name starts with two dots', () => {
    const ignored = ignoredPredicate(['..scratch']);

    expect(ignored(join(dir, '..scratch'))).toBe(false);
  });

  it('ignores a directory whose name starts with two dots when it is not named', () => {
    const ignored = ignoredPredicate([]);

    expect(ignored(join(dir, '..scratch'))).toBe(true);
  });

  it('descends into the project when the state directory is the project root', () => {
    const ignored = ignoredPredicate([], { state_dir: '.' });

    expect(ignored(join(dir, 'src'))).toBe(false);
  });

  it('ignores a state directory below the root whose name has no leading dot', () => {
    const ignored = ignoredPredicate([], { state_dir: 'mast-state' });

    expect(ignored(join(dir, 'mast-state'))).toBe(true);
  });

  // D158: chokidar holds one open file per file it is not told to ignore.
  const aFile = { isFile: (): boolean => true };
  const aDirectory = { isFile: (): boolean => false };

  it('ignores a file whose extension is not indexed', () => {
    const ignored = ignoredPredicate([]);

    expect(ignored(join(dir, 'src', 'logo.png'), aFile)).toBe(true);
  });

  it('watches a file whose extension is indexed', () => {
    const ignored = ignoredPredicate([]);

    expect(ignored(join(dir, 'src', 'index.ts'), aFile)).toBe(false);
  });

  it('descends into a directory whose name ends like a file that is not indexed', () => {
    const ignored = ignoredPredicate([]);

    expect(ignored(join(dir, 'icons.png'), aDirectory)).toBe(false);
  });

  it('does not ignore by extension a path it has not been told is a file', () => {
    const ignored = ignoredPredicate([]);

    expect(ignored(join(dir, 'icons.png'))).toBe(false);
  });

  // D160: the walk follows no symbolic link, so nothing reached through one
  // is ever indexed. chokidar follows them unless each is ignored.
  it('ignores a symbolic link to a directory', () => {
    const outside = mkdtempSync(join(tmpdir(), 'mast-watch-outside-'));
    symlinkSync(outside, join(dir, 'linked'));
    const ignored = ignoredPredicate([]);

    expect(ignored(join(dir, 'linked'), aDirectory)).toBe(true);
    rmSync(outside, { recursive: true, force: true });
  });

  it('ignores a symbolic link to a file with an indexed extension', () => {
    writeFileSync(join(dir, 'real.ts'), 'export const a = 1;\n');
    symlinkSync(join(dir, 'real.ts'), join(dir, 'link.ts'));
    const ignored = ignoredPredicate([]);

    expect(ignored(join(dir, 'link.ts'), aFile)).toBe(true);
  });

  it('watches a project whose root is itself a symbolic link', () => {
    const real = join(dir, 'real-root');
    mkdirSync(join(real, 'src'), { recursive: true });
    const link = join(dir, 'link-root');
    symlinkSync(real, link);
    let ignored: FsWatcherOptions['ignored'] | undefined;
    handle = startWatchMode({
      config: resolveConfig({ projectRoot: link }),
      runBatch: async () => {},
      onWarn: () => {},
      watcherFactory: (_root, opts) => { ignored = opts.ignored; return new FakeWatcher(); },
    });

    expect([ignored?.(link, aDirectory), ignored?.(join(link, 'src'), aDirectory)]).toEqual([false, false]);
  });

  it('still descends into ordinary directories', () => {
    const ignored = ignoredPredicate([]);

    expect(ignored(join(dir, 'src'))).toBe(false);
  });
});

describe('startWatchMode with a watcher that loses events', () => {
  let dir: string;
  let handles: WatchHandle[];

  beforeEach(() => {
    dir = tempProjectDir('mast-watch-gap-');
    writeFileSync(join(dir, 'seed.ts'), 'export const seed = 1;\n');
    handles = [];
  });

  afterEach(async () => {
    for (const h of handles) await h.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  function startWithFake(fake: FakeWatcher, options: Partial<StartWatchModeOptions> = {}): WatchHandle {
    const handle = startWatchMode({
      config: resolveConfig({ projectRoot: dir }),
      runBatch: async () => {},
      onWarn: () => {},
      debounceMs: 5,
      settleMs: 100,
      watcherFactory: () => fake,
      ...options,
    });
    handles.push(handle);
    return handle;
  }

  // D161: closing a directory watch blocks for about 45 ms on macOS, so a server
  // that is leaving stops the work and leaves the watches to the exit.
  it('stop() waits for the batch in flight and closes no OS watch', async () => {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts'] };
    const batch = deferred();
    const started = deferred();
    const handle = startWithFake(fake, {
      settleMs: 0,
      runBatch: async () => { started.resolve(); await batch.promise; },
    });
    fake.emitReady();
    writeFileSync(join(dir, 'created-in-gap.ts'), 'export const gap = 1;\n');
    await started.promise;
    let stopped = false;
    const stopping = handle.stop().then(() => { stopped = true; });

    await new Promise((resolve) => setTimeout(resolve, 30));
    const stoppedWhileRunning = stopped;
    batch.resolve();
    await stopping;

    expect({ stoppedWhileRunning, stopped, closed: fake.closeCount }).toEqual({
      stoppedWhileRunning: false, stopped: true, closed: 0,
    });
  });

  it('stop() starts no batch for a change that was waiting', async () => {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts'] };
    let batches = 0;
    const handle = startWithFake(fake, { settleMs: 0, debounceMs: 40, runBatch: async () => { batches++; } });
    const ready = deferred();
    fake.onReady(() => { setTimeout(ready.resolve, 20); });
    writeFileSync(join(dir, 'created-in-gap.ts'), 'export const gap = 1;\n');
    fake.emitReady();
    await ready.promise;

    await handle.stop();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(batches).toBe(0);
  });

  it('stop() cancels the readiness announcement', async () => {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts'] };
    let announced = false;
    const handle = startWithFake(fake, { settleMs: 30, onReady: () => { announced = true; } });
    fake.emitReady();

    await handle.stop();
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(announced).toBe(false);
  });

  it('queues a file created in the gap before announcing readiness', async () => {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts'] };
    const batches: string[][] = [];
    let addedWhenReady: string[][] = [];
    const ready = new Promise<void>((resolve) => {
      startWithFake(fake, {
        runBatch: async (paths) => { batches.push([...paths]); },
        onReady: () => { addedWhenReady = fake.added.map((a) => [...a]); resolve(); },
      });
    });

    fake.emitReady();
    writeFileSync(join(dir, 'created-in-gap.ts'), 'export const gap = 1;\n');
    await ready;

    await vi.waitFor(() => {
      expect(batches.flat().map((p) => p.split('/').pop())).toEqual(['created-in-gap.ts']);
    }, { timeout: 3_000, interval: 10 });
    expect(addedWhenReady.flat().map((p) => p.split('/').pop())).toEqual(['created-in-gap.ts']);
  });

  it('does not announce readiness before settleMs has elapsed', async () => {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts'] };
    let elapsed = -1;
    const ready = new Promise<void>((resolve) => {
      startWithFake(fake, { settleMs: 200, onReady: () => { elapsed = performance.now() - t0; resolve(); } });
    });

    const t0 = performance.now();
    fake.emitReady();
    await ready;

    // 5 ms of slack for timer granularity; lateness (load) only makes elapsed larger.
    expect(elapsed).toBeGreaterThanOrEqual(195);
  });

  it('never announces readiness or queues anything when closed during the settle period', async () => {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts'] };
    const batches: string[][] = [];
    let readyCount = 0;
    const handle = startWithFake(fake, {
      settleMs: 100,
      runBatch: async (paths) => { batches.push([...paths]); },
      onReady: () => { readyCount++; },
    });

    fake.emitReady();
    writeFileSync(join(dir, 'created-in-gap.ts'), 'export const gap = 1;\n');
    await handle.close();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect({ readyCount, batches, added: fake.added }).toEqual({ readyCount: 0, batches: [], added: [] });
  });

  it('warns and still announces readiness when a watched directory cannot be listed', async () => {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts'], [join(dir, 'vanished')]: [] };
    const warnings: string[] = [];
    const ready = new Promise<void>((resolve) => {
      startWithFake(fake, { onWarn: (m) => warnings.push(m), onReady: resolve });
    });

    fake.emitReady();
    await ready;

    expect(warnings.some((w) => w.includes('vanished'))).toBe(true);
  });

  it('hands a directory created in the gap to the watcher and queues the files inside it', async () => {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts'] };
    const batches: string[][] = [];
    const ready = new Promise<void>((resolve) => {
      startWithFake(fake, {
        runBatch: async (paths) => { batches.push([...paths]); },
        onReady: resolve,
      });
    });

    fake.emitReady();
    mkdirSync(join(dir, 'newdir'));
    writeFileSync(join(dir, 'newdir', 'inside.ts'), 'export const inside = 1;\n');
    await ready;

    await vi.waitFor(() => {
      expect(batches.flat().map((p) => p.split('/').pop())).toEqual(['inside.ts']);
    }, { timeout: 3_000, interval: 10 });
    expect(fake.added).toEqual([[join(dir, 'newdir')]]);
  });
});

// ---------------------------------------------------------------------------
// The two questions ADR 023 stage 2 added to the seam: what a backend can say
// about what it missed, and what mast does when it says it lost events
// ---------------------------------------------------------------------------

describe('startWatchMode with a backend that cannot say what it holds', () => {
  let dir: string;
  let handles: WatchHandle[];

  beforeEach(() => {
    dir = tempProjectDir('mast-watch-changed-');
    writeFileSync(join(dir, 'seed.ts'), 'export const seed = 1;\n');
    handles = [];
  });

  afterEach(async () => {
    for (const h of handles) await h.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  function startWith(fake: FakeWatcher, options: Partial<StartWatchModeOptions> = {}): WatchHandle {
    const handle = startWatchMode({
      config: resolveConfig({ projectRoot: dir }),
      runBatch: async () => {},
      onWarn: () => {},
      debounceMs: 5,
      settleMs: 100,
      watcherFactory: () => fake,
      ...options,
    });
    handles.push(handle);
    return handle;
  }

  /** Runs one start, announces readiness, and returns the batches it produced. */
  async function batchesAfterReconcile(fake: ChangingFakeWatcher): Promise<string[][]> {
    const batches: string[][] = [];
    const ready = new Promise<void>((resolve) => {
      startWith(fake, {
        runBatch: async (paths) => { batches.push([...paths]); },
        onReady: resolve,
      });
    });
    fake.emitReady();
    await ready;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return batches;
  }

  it('queues what changed while the watch was being established', async () => {
    const fake = new ChangingFakeWatcher();
    // The window D067's pass exists for, answered by the event source instead of by
    // an account of what the watch holds: a file written between the snapshot and
    // the subscription going live arrives as a change nobody watched happen.
    fake.changed = [join(dir, 'in-the-window.ts')];

    const batches = await batchesAfterReconcile(fake);

    expect(batches.flat().map((p) => basename(p))).toEqual(['in-the-window.ts']);
  });

  it('queues only what is in scope, whatever the backend reported', async () => {
    const fake = new ChangingFakeWatcher();
    // The backend reports every path its event source touched, directories and
    // extensions included, and it is not asked to pre-filter: which of these mast
    // indexes is decided by the same rule the events go through.
    fake.changed = [
      join(dir, 'src', 'a.ts'),
      join(dir, 'logo.png'),
      join(dir, '.git', 'config.ts'),
      join(dir, 'src'),
    ];

    const batches = await batchesAfterReconcile(fake);

    expect(batches.flat().map((p) => basename(p))).toEqual(['a.ts']);
  });

  it('drops the state directory from it, so the catch-up cannot trigger itself', async () => {
    const fake = new ChangingFakeWatcher();
    fake.changed = [join(resolveConfig({ projectRoot: dir }).resolved_state_dir, 'index.ts')];

    const batches = await batchesAfterReconcile(fake);

    expect(batches).toEqual([]);
  });

  it('hands nothing to the watch, and needs nothing handed to it', async () => {
    const fake = new ChangingFakeWatcher();
    fake.changed = [];

    await batchesAfterReconcile(fake);

    // The D067 pass hands chokidar the directories it did not know about, because
    // chokidar watches a directory only once told to. There is no equivalent here:
    // the subscription covers the root, so the pass has nothing to hand over.
    expect(fake.added).toEqual([]);
  });
});

describe('startWatchMode when the backend says it lost events', () => {
  let dir: string;
  let handles: WatchHandle[];

  beforeEach(() => {
    dir = tempProjectDir('mast-watch-lost-');
    writeFileSync(join(dir, 'seed.ts'), 'export const seed = 1;\n');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    handles = [];
  });

  afterEach(async () => {
    for (const h of handles) await h.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  function startWith(fake: FakeWatcher, options: Partial<StartWatchModeOptions> = {}): WatchHandle {
    const handle = startWatchMode({
      config: resolveConfig({ projectRoot: dir }),
      runBatch: async () => {},
      onWarn: () => {},
      debounceMs: 5,
      settleMs: 100,
      watcherFactory: () => fake,
      ...options,
    });
    handles.push(handle);
    return handle;
  }

  /** A started watch, past readiness, with its batches and warnings. */
  async function started(overrides: Partial<StartWatchModeOptions> = {}): Promise<{
    fake: FakeWatcher;
    batches: string[][];
    warnings: string[];
  }> {
    const fake = new FakeWatcher();
    fake.watched = { [dir]: ['seed.ts', 'src'] };
    const batches: string[][] = [];
    const warnings: string[] = [];
    const ready = new Promise<void>((resolve) => {
      startWith(fake, {
        runBatch: async (paths) => { batches.push([...paths]); },
        onWarn: (m) => warnings.push(m),
        onReady: resolve,
        ...overrides,
      });
    });
    fake.emitReady();
    await ready;
    return { fake, batches, warnings };
  }

  it('walks the project and queues every file in scope', async () => {
    const { fake, batches } = await started();

    fake.emitGap('Events were dropped by the FSEvents client. File system must be re-scanned.');

    await vi.waitFor(() => {
      expect(batches.flat().map((p) => basename(p)).sort()).toEqual(['a.ts', 'seed.ts']);
    }, { timeout: 3_000, interval: 10 });
  });

  it('queues a file created while the events were being lost, which no event covers', async () => {
    const { fake, batches } = await started();
    // Written with no event emitted for it at all, which is the state the gap leaves
    // the index in: the only way to find this file is to read the tree.
    writeFileSync(join(dir, 'src', 'during-the-gap.ts'), 'export const g = 1;\n');

    fake.emitGap('the delivery layer reported a dropped batch');

    await vi.waitFor(() => {
      expect(batches.flat().map((p) => basename(p))).toContain('during-the-gap.ts');
    }, { timeout: 3_000, interval: 10 });
  });

  it('queues nothing the scope rules exclude', async () => {
    const { fake, batches } = await started();
    writeFileSync(join(dir, 'src', 'logo.png'), 'not indexed');
    writeFileSync(join(dir, '.env.ts'), 'export const e = 1;\n');

    fake.emitGap('dropped');

    await vi.waitFor(() => {
      expect(batches.flat().map((p) => basename(p)).sort()).toEqual(['a.ts', 'seed.ts']);
    }, { timeout: 3_000, interval: 10 });
  });

  it('warns with what the backend reported', async () => {
    const { fake, warnings } = await started();

    fake.emitGap('Events were dropped by the FSEvents client. File system must be re-scanned.');

    await vi.waitFor(() => {
      expect(warnings.join('\n')).toContain('File system must be re-scanned');
    }, { timeout: 3_000, interval: 10 });
    expect(warnings.join('\n')).toContain('re-walking');
  });

  it('starts no walk and no batch when it is closed before the gap', async () => {
    const { fake, batches } = await started();

    await Promise.all(handles.map((h) => h.close()));
    fake.emitGap('dropped');
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(batches).toEqual([]);
  });

  it('reports a walk that fails rather than going quiet', async () => {
    const { fake, warnings, batches } = await started();
    // A project root that has gone: the walk throws rather than answering empty, and
    // a lost batch plus a failed recovery is not a state to leave unreported.
    rmSync(dir, { recursive: true, force: true });

    fake.emitGap('dropped');

    await vi.waitFor(() => {
      expect(warnings.join('\n')).toContain('re-walk');
    }, { timeout: 3_000, interval: 10 });
    expect(batches).toEqual([]);
  });
});

describe('startWatchMode with a backend that holds no watch', () => {
  let dir: string;
  let handles: WatchHandle[];

  beforeEach(() => {
    dir = tempProjectDir('mast-watch-none-');
    writeFileSync(join(dir, 'seed.ts'), 'export const seed = 1;\n');
    handles = [];
  });

  afterEach(async () => {
    for (const h of handles) await h.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  it('queues nothing, and reads nothing, when the backend says it holds no watch', async () => {
    const fake = new FakeWatcher();
    fake.watched = {};
    fake.reconciliation = async (): Promise<ReconciliationInput> => ({ kind: 'none' });
    const batches: string[][] = [];
    const ready = new Promise<void>((resolve) => {
      handles.push(startWatchMode({
        config: resolveConfig({ projectRoot: dir }),
        runBatch: async (paths) => { batches.push([...paths]); },
        onWarn: () => {},
        debounceMs: 5,
        settleMs: 0,
        watcherFactory: () => fake,
        onReady: resolve,
      }));
    });

    fake.emitReady();
    await ready;
    await new Promise((resolve) => setTimeout(resolve, 50));

    // A backend whose watch failed to start must not be read as a backend that
    // watched and saw nothing: the pass queues nothing either way, but only one of
    // the two means the index is being kept up.
    expect(batches).toEqual([]);
  });

  it('refuses a backend name it does not know rather than choosing one', () => {
    expect(() => startWatchMode({
      config: resolveConfig({ projectRoot: dir }),
      runBatch: async () => {},
      onWarn: () => {},
      // Reachable from JavaScript and from whatever a CLI passes through: a silent
      // fallback would watch with the other backend and look like a working watch.
      backend: 'parcel2' as unknown as 'parcel',
    })).toThrow(/unknown watch backend/);
  });
});
