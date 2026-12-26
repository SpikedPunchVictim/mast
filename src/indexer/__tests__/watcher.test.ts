import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { resolveConfig } from '../../store/config.js';
import {
  WatchScheduler, shouldWatchPath, isFolderInScope, startWatchMode, findFilesInScope, isIgnoredPath, watchPathFilter,
  type WatchPathFilter, type WatchHandle, type StartWatchModeOptions,
  type FsWatcher, type ListedEntry, type ReconciliationInput,
} from '../watcher.js';

// ---------------------------------------------------------------------------
// WatchScheduler — debounce / coalesce / single-flight (fake timers, no backend)
// ---------------------------------------------------------------------------

const DEBOUNCE = 500;

/**
 * A temp directory, canonicalised, because `watchPathFilter` canonicalises the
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

  it('accepts the files that decide where imports lead (D351)', () => {
    for (const name of ['tsconfig.json', 'tsconfig.base.json', 'packages/a/package.json', 'pnpm-workspace.yaml']) {
      expect(shouldWatchPath(filter, `/proj/${name}`)).toBe(true);
    }
  });

  it('accepts an extension with two dots', () => {
    expect(shouldWatchPath({ ...filter, extensions: ['.d.ts'] }, '/proj/src/index.d.ts')).toBe(true);
  });

  describe('a path that may be a folder (D368)', () => {
    it.each([
      ['/proj/src/gone', true],
      ['/proj/src/v1.2', true],
      ['/proj/out.log', false],
      ['/proj/node_modules/pkg', false],
      ['/proj/.git/refs', false],
      ['/proj/.mast/tmp', false],
      ['/elsewhere/src', false],
      ['/proj', false],
    ])('%s, which is not on disk: %s', (path, isFolder) => {
      expect(isFolderInScope(filter, path)).toBe(isFolder);
    });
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
// watchPathFilter — the config read once, in one spelling
// ---------------------------------------------------------------------------

describe('watchPathFilter', () => {
  let dir: string;

  beforeEach(() => {
    dir = tempProjectDir('mast-watch-filter-');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('spells the project root and the state directory canonically', () => {
    const real = join(dir, 'real-root');
    mkdirSync(real);
    const link = join(dir, 'link-root');
    symlinkSync(real, link);

    const filter = watchPathFilter(resolveConfig({ projectRoot: link }));

    // One spelling of the project for every path compared later, and it is not the
    // one the user typed when a symlink is involved. The scope rules decide "inside
    // the project" by string comparison, and `@parcel/watcher` reports the canonical
    // path whatever it was subscribed with (D282).
    expect({
      projectRoot: filter.projectRoot,
      stateDirIsUnderTheRoot: filter.stateDir.startsWith(`${filter.projectRoot}/`),
    }).toEqual({ projectRoot: real, stateDirIsUnderTheRoot: true });
  });
});

// ---------------------------------------------------------------------------
// isIgnoredPath — the rules the walk applies to what it finds
// ---------------------------------------------------------------------------

describe('isIgnoredPath', () => {
  let dir: string;

  beforeEach(() => {
    dir = tempProjectDir('mast-watch-dot-');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** The filter as `startWatchMode` builds it, from a config written to disk. */
  function filterFor(includeDotDirs: readonly string[], otherConfig: Record<string, unknown> = {}): WatchPathFilter {
    writeFileSync(join(dir, 'mast.config.json'), JSON.stringify({ include_dot_dirs: includeDotDirs, ...otherConfig }));
    return watchPathFilter(resolveConfig({ projectRoot: dir }));
  }

  it('ignores a dot directory that include_dot_dirs does not name', () => {
    const filter = filterFor(['.agents']);

    expect(isIgnoredPath(filter, join(dir, '.git'), false)).toBe(true);
  });

  it('descends into a dot directory that include_dot_dirs names', () => {
    const filter = filterFor(['.agents']);

    expect(isIgnoredPath(filter, join(dir, '.agents'), false)).toBe(false);
    expect(isIgnoredPath(filter, join(dir, '.agents', 'notes', 'plan.md'), true)).toBe(false);
  });

  it('descends into the dot-leading parent of a named subdirectory', () => {
    const filter = filterFor(['.github/workflows']);

    expect(isIgnoredPath(filter, join(dir, '.github'), false)).toBe(false);
    expect(isIgnoredPath(filter, join(dir, '.github', 'actions'), false)).toBe(true);
  });

  it('descends into a named directory whose name starts with two dots', () => {
    const filter = filterFor(['..scratch']);

    expect(isIgnoredPath(filter, join(dir, '..scratch'), false)).toBe(false);
  });

  it('ignores a directory whose name starts with two dots when it is not named', () => {
    const filter = filterFor([]);

    expect(isIgnoredPath(filter, join(dir, '..scratch'), false)).toBe(true);
  });

  it('descends into the project when the state directory is the project root', () => {
    const filter = filterFor([], { state_dir: '.' });

    expect(isIgnoredPath(filter, join(dir, 'src'), false)).toBe(false);
  });

  it('ignores a state directory below the root whose name has no leading dot', () => {
    const filter = filterFor([], { state_dir: 'mast-state' });

    expect(isIgnoredPath(filter, join(dir, 'mast-state'), false)).toBe(true);
  });

  it('ignores a file whose extension is not indexed', () => {
    const filter = filterFor([]);

    expect(isIgnoredPath(filter, join(dir, 'src', 'logo.png'), true)).toBe(true);
  });

  it('watches a file whose extension is indexed', () => {
    const filter = filterFor([]);

    expect(isIgnoredPath(filter, join(dir, 'src', 'index.ts'), true)).toBe(false);
  });

  it('descends into a directory whose name ends like a file that is not indexed', () => {
    const filter = filterFor([]);

    // The reason the predicate is told which entries are files: a directory named
    // `icons.png` is not a `.png` file, and pruning it would cost every event of
    // every file inside it.
    expect(isIgnoredPath(filter, join(dir, 'icons.png'), false)).toBe(false);
  });

  // D160's guard is not here: a link is not a scope question, and the walk skips one
  // before it asks (`findFilesInScope`, pinned in that block). What this function decides
  // is what mast indexes, and a link is never indexed by either the walker or the watch.

  it('does not ignore the project itself when its root is reached through a link', () => {
    const real = join(dir, 'real-root');
    mkdirSync(join(real, 'src'), { recursive: true });
    const link = join(dir, 'link-root');
    symlinkSync(real, link);
    const filter = watchPathFilter(resolveConfig({ projectRoot: link }));

    // `watchPathFilter` gives the canonical spelling, so the root under these rules is
    // the directory the link points at, and neither it nor a child of it is ignored.
    // That is what makes a symlinked project watchable at all (D282). Links *inside*
    // the tree never reach this function: the walk skips them before it asks.
    expect([
      isIgnoredPath(filter, filter.projectRoot, false),
      isIgnoredPath(filter, join(filter.projectRoot, 'src'), false),
    ]).toEqual([false, false]);
  });

  it('still descends into ordinary directories', () => {
    const filter = filterFor([]);

    expect(isIgnoredPath(filter, join(dir, 'src'), false)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// findFilesInScope — the walk behind the re-scan (D067, ADR 023)
// ---------------------------------------------------------------------------

describe('findFilesInScope', () => {
  const root = '/proj';

  /** In-memory disk: directory -> entries. A missing key rejects like ENOENT. */
  function fakeDisk(tree: Record<string, readonly ListedEntry[]>) {
    return async (directory: string): Promise<readonly ListedEntry[]> => {
      const entries = tree[directory];
      if (entries === undefined) throw new Error(`ENOENT: ${directory}`);
      return entries;
    };
  }
  const file = (name: string): ListedEntry => ({ name, isDirectory: false, isFile: true, isSymbolicLink: false });
  const dir = (name: string): ListedEntry => ({ name, isDirectory: true, isFile: false, isSymbolicLink: false });
  const link = (name: string): ListedEntry => ({ name, isDirectory: false, isFile: false, isSymbolicLink: true });
  const notIgnored = (): boolean => false;

  it('reports every file under the root, at any depth', async () => {
    const result = await findFilesInScope({
      projectRoot: root,
      listDirectory: fakeDisk({
        '/proj': [file('a.ts'), dir('src')],
        '/proj/src': [file('b.ts'), dir('deep')],
        '/proj/src/deep': [file('c.ts')],
      }),
      isIgnored: notIgnored,
    });

    expect(result.files).toEqual(['/proj/a.ts', '/proj/src/b.ts', '/proj/src/deep/c.ts']);
  });

  it('tells the predicate which entries are files, so a file can be ignored by its name alone', async () => {
    const result = await findFilesInScope({
      projectRoot: root,
      listDirectory: fakeDisk({
        '/proj': [file('logo.png'), dir('icons.png'), link('link.png')],
        '/proj/icons.png': [file('inside.ts')],
      }),
      isIgnored: (p, isFile) => isFile && p.endsWith('.png'),
    });

    // `logo.png` is a file and goes; `icons.png` is a directory of the same name and is
    // walked into — a rule that read extensions without the type would prune it and cost
    // every event beneath it. `link.png` is a link, and is not reported at all.
    expect(result.files).toEqual(['/proj/icons.png/inside.ts']);
  });

  it('skips a symbolic link, whether it points at a file or at a directory', async () => {
    const result = await findFilesInScope({
      projectRoot: root,
      listDirectory: fakeDisk({
        '/proj': [link('link.ts'), link('linked'), file('real.ts')],
        // No entry for /proj/linked: descending into it would reject and be recorded as a
        // failure, which is how this test would notice the walk following a link.
      }),
      isIgnored: notIgnored,
    });

    // The indexer's own rule, measured: `mast index` on a project of one `.ts` file, a
    // link to a directory of eight outside it and a link to a `.ts` file indexes one file
    // (`walk-links.mjs`). The recovery reports the same set, so what it queues names
    // nothing the run will not index — which is the whole content of D160's guard.
    expect({ files: result.files, failures: result.failures.length }).toEqual({
      files: ['/proj/real.ts'],
      failures: 0,
    });
  });

  it('skips ignored entries, and does not descend into an ignored directory', async () => {
    const result = await findFilesInScope({
      projectRoot: root,
      listDirectory: fakeDisk({
        '/proj': [dir('node_modules'), file('skip.ts'), file('keep.ts')],
        // No entry for node_modules: descending would reject and be recorded as a failure.
      }),
      isIgnored: (p) => p === '/proj/node_modules' || p === '/proj/skip.ts',
    });

    expect({ files: result.files, failures: result.failures.length }).toEqual({
      files: ['/proj/keep.ts'],
      failures: 0,
    });
  });

  it('records a directory that cannot be listed and still reports what the others held', async () => {
    const result = await findFilesInScope({
      projectRoot: root,
      listDirectory: fakeDisk({ '/proj': [dir('gone'), file('kept.ts')] }),
      isIgnored: notIgnored,
    });

    expect({ files: result.files, failed: result.failures.map((f) => f.directory) }).toEqual({
      files: ['/proj/kept.ts'],
      failed: ['/proj/gone'],
    });
  });

  it('lists nothing once its signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let listed = 0;

    await findFilesInScope({
      projectRoot: root,
      listDirectory: async () => { listed++; return []; },
      isIgnored: notIgnored,
      signal: controller.signal,
    });

    expect(listed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// startWatchMode — the wiring itself (D061)
// ---------------------------------------------------------------------------

/**
 * Until now this function had no test: `WatchScheduler` and `shouldWatchPath`
 * above are pure and were covered, and everything that made them a *watcher*
 * was not. D061 lived in that gap — the watcher starts after `serve` accepts
 * connections and the backend's initial scan (`ignoreInitial: true`) announced
 * readiness to nobody, so a file created inside that window is treated as
 * pre-existing and fires no event at all. Silence covered three different
 * states: watching, not watching yet, and failed to start.
 */
describe('startWatchMode', () => {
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
    // The backend keeps its snapshot in the state directory, which a real server has
    // by the time it watches — `bootstrapState` runs before the watcher. Created here
    // rather than by the adapter: the state directory belongs to the store, and a
    // watcher that made one would be making a directory it does not own.
    mkdirSync(config.resolved_state_dir, { recursive: true });
    const handle = startWatchMode({
      config,
      runBatch: async () => {},
      onWarn: () => {},
      debounceMs: 20,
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
  // machine stopped being able to open files. This is that number, and it is one
  // because the whole tree is one subscription (ADR 023 decision 1).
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

      // Not the count of paths beneath it — those are the walk's number, and the tree
      // here holds five. What is counted is what the watch is responsible for at the
      // OS level, which is one subscription however large the tree is.
      expect(handle.watchedPathCount()).toBe(1);
    }, 20_000);

    it('counts nothing after the watch is closed', async () => {
      const ready = new Promise<void>((resolve) => {
        start({ onReady: () => { resolve(); } });
      });
      const handle = handles[handles.length - 1] as WatchHandle;
      await ready;

      await handle.close();

      // Null, not 0: the handle no longer holds a watch, and a zero would read as a
      // watch holding nothing (D293).
      expect(handle.watchedPathCount()).toBeNull();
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
    // 3/3 alone: 98 forked test processes starve a watcher callback for longer than seems
    // plausible, and a flaky pin on a defect fix is worse than none, because the first
    // response to it is to re-run rather than to read (LEDGER D064).
    await vi.waitFor(() => {
      expect(batches.flat().some((p) => p.endsWith('created-after-ready.ts'))).toBe(true);
    }, { timeout: 45_000, interval: 50 });
  }, 60_000);

  /** A folder moved or renamed is one event, with none for the files in it (D368). */
  it.each([
    ['renamed', 'src/new'],
    ['given a dotted name', 'src/v1.2'],
    ['moved out of the project', '../moved-out'],
  ])('asks for a run when a folder is %s', async (_label, to) => {
    const project = join(dir, 'project');
    mkdirSync(join(project, 'src', 'old'), { recursive: true });
    writeFileSync(join(project, 'src', 'old', 'a.ts'), 'export const a = 1;\n');
    dir = project;
    const batches: string[][] = [];
    await new Promise<void>((resolve) => {
      start({ onReady: resolve, runBatch: async (paths) => { batches.push([...paths]); } });
    });
    batches.length = 0;

    renameSync(join(project, 'src', 'old'), join(project, to));

    await vi.waitFor(() => { expect(batches.length).toBeGreaterThan(0); }, { timeout: 45_000, interval: 50 });
  }, 60_000);

  /**
   * The spelling hazard, pinned. A project root may be reached through a symbolic
   * link, and the backend reports the canonical path *whatever* it was subscribed
   * with — measured, `spikes/s4-parcel/path-spelling.mjs`. Before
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
    // than measured here: this test's own observation is a delivery in the tens of
    // milliseconds, and the reason the budget is far larger than that is D064's — a
    // limit tight enough to fail under load asserts a latency the test never meant to.
    // It is a deliberate copy, not a default (S-12).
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
 * D067: a backend's readiness fires before its OS watch delivers events, so a file
 * created just after it can produce no event at all. A real subscription loses that
 * race often enough to matter under load, which no test can pin. This fake answers
 * the reconciliation with what it is told, so the pass's behaviour is deterministic.
 *
 * The answer it gives by default is the one a subscription over a directory can give
 * — what changed since it was built. `none` is a state a test asks for explicitly,
 * because "nothing changed" and "nothing is watching" are not the same answer and the
 * pass must not conflate them (A1 in the review of `df27550`).
 */
class FakeWatcher implements FsWatcher {
  changed: string[] = [];
  closeCount = 0;
  private readyListeners: Array<() => void> = [];
  private gapListeners: Array<(message: string) => void> = [];

  onFileEvent(): void {}
  onError(): void {}
  onGap(listener: (message: string) => void): void { this.gapListeners.push(listener); }
  onReady(listener: () => void): void { this.readyListeners.push(listener); }
  reconciliation = async (): Promise<ReconciliationInput> => ({ kind: 'changed', paths: this.changed });
  /** One, because that is what the backend behind this seam reports: one subscription. */
  watchedPathCount(): number { return 1; }
  async close(): Promise<void> { this.closeCount++; }
  emitReady(): void { for (const l of this.readyListeners) l(); }
  /** As `@parcel/watcher` reports lost events, through its subscribe callback. */
  emitGap(message: string): void { for (const l of this.gapListeners) l(message); }
}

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

  // D161: closing a chokidar watch of a large tree blocked for 23 to 59 s, so the
  // handle had two ways out — one that left the watches open and one that closed
  // them. The backend holds one subscription and releases it in milliseconds, so
  // there is one way out: end the work, wait for it, release the watch.
  it('close() waits for the batch in flight, then releases the watch', async () => {
    const fake = new FakeWatcher();
    const batch = deferred();
    const started = deferred();
    const handle = startWithFake(fake, {
      settleMs: 0,
      runBatch: async () => { started.resolve(); await batch.promise; },
    });
    fake.changed = [join(dir, 'changed.ts')];
    fake.emitReady();
    await started.promise;
    let closed = false;
    const closing = handle.close().then(() => { closed = true; });

    await new Promise((resolve) => setTimeout(resolve, 30));
    // Nothing is released while a run is still reading the tree it reports on.
    const whileRunning = { closed, releases: fake.closeCount };
    batch.resolve();
    await closing;

    expect({ whileRunning, closed, releases: fake.closeCount }).toEqual({
      whileRunning: { closed: false, releases: 0 },
      closed: true,
      releases: 1,
    });
  });

  it('close() starts no batch for a change that was waiting', async () => {
    const fake = new FakeWatcher();
    let batches = 0;
    const handle = startWithFake(fake, { settleMs: 0, debounceMs: 40, runBatch: async () => { batches++; } });
    const ready = deferred();
    fake.onReady(() => { setTimeout(ready.resolve, 20); });
    fake.changed = [join(dir, 'changed.ts')];
    fake.emitReady();
    await ready.promise;

    await handle.close();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(batches).toBe(0);
  });

  it('close() cancels the readiness announcement', async () => {
    const fake = new FakeWatcher();
    let announced = false;
    const handle = startWithFake(fake, { settleMs: 30, onReady: () => { announced = true; } });
    fake.emitReady();

    await handle.close();
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(announced).toBe(false);
  });

  it('reports a watch that cannot be released, and does not reject', async () => {
    const fake = new FakeWatcher();
    fake.close = async () => { throw new Error('the subscription could not be released'); };
    const warnings: string[] = [];
    const handle = startWithFake(fake, { settleMs: 0, onWarn: (m) => warnings.push(m) });

    // `serve` reaches this from a floating promise — `void stopWatcher()` when the
    // writer lease is lost — so a rejection here ends the process by unhandled
    // rejection rather than being reported. The sink is `onWarn`, as it is for
    // every other watcher failure.
    await expect(handle.close()).resolves.toBeUndefined();
    expect(warnings.join('\n')).toContain('the subscription could not be released');
  });

  it('does not announce readiness before settleMs has elapsed', async () => {
    const fake = new FakeWatcher();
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
    const batches: string[][] = [];
    let readyCount = 0;
    const handle = startWithFake(fake, {
      settleMs: 100,
      runBatch: async (paths) => { batches.push([...paths]); },
      onReady: () => { readyCount++; },
    });

    // A change is waiting, so a batch that ran would be visible: the assertion is
    // that none did, not that none happened to be pending.
    fake.changed = [join(dir, 'changed.ts')];
    fake.emitReady();
    await handle.close();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect({ readyCount, batches }).toEqual({ readyCount: 0, batches: [] });
  });

  it('warns and still announces readiness when the reconciliation fails', async () => {
    const fake = new FakeWatcher();
    fake.reconciliation = async () => { throw new Error('the snapshot could not be read'); };
    const warnings: string[] = [];
    const ready = new Promise<void>((resolve) => {
      startWithFake(fake, { onWarn: (m) => warnings.push(m), onReady: resolve });
    });

    fake.emitReady();
    await ready;

    // `onReady` is not "the watch is healthy" — it is "everything that existed when
    // the pass ran has been accounted for", and a pass that failed to run has to say
    // so rather than keeping a server waiting for a signal that never comes.
    expect(warnings.some((w) => w.includes('the snapshot could not be read'))).toBe(true);
  });
});

describe('startWatchMode — the catch-up, when the backend reports what changed', () => {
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
  async function batchesAfterReconcile(fake: FakeWatcher): Promise<string[][]> {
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
    const fake = new FakeWatcher();
    // The window D067's pass exists for, answered by the event source instead of by
    // an account of what the watch holds: a file written between the snapshot and
    // the subscription going live arrives as a change nobody watched happen.
    fake.changed = [join(dir, 'in-the-window.ts')];

    const batches = await batchesAfterReconcile(fake);

    expect(batches.flat().map((p) => basename(p))).toEqual(['in-the-window.ts']);
  });

  it('queues only what is in scope, whatever the backend reported', async () => {
    const fake = new FakeWatcher();
    // The backend reports every path its event source touched, directories and
    // other extensions included. A directory counts: it may be one renamed, whose
    // files have no event of their own (D368). The backend reports all of it, and it is not asked to pre-filter: which of these mast
    // indexes is decided by the same rule the events go through.
    fake.changed = [
      join(dir, 'src', 'a.ts'),
      join(dir, 'logo.png'),
      join(dir, '.git', 'config.ts'),
      join(dir, 'src'),
    ];

    const batches = await batchesAfterReconcile(fake);

    expect(batches.flat().map((p) => basename(p))).toEqual(['a.ts', 'src']);
  });

  it('drops the state directory from it, so the catch-up cannot trigger itself', async () => {
    const fake = new FakeWatcher();
    fake.changed = [join(resolveConfig({ projectRoot: dir }).resolved_state_dir, 'index.ts')];

    const batches = await batchesAfterReconcile(fake);

    expect(batches).toEqual([]);
  });

  it('has run the catch-up before it announces readiness', async () => {
    const fake = new FakeWatcher();
    let release = (): void => {};
    fake.reconciliation = (): Promise<ReconciliationInput> =>
      new Promise((resolve) => { release = () => { resolve({ kind: 'changed', paths: [] }); }; });
    let announced = false;
    startWith(fake, { settleMs: 0, onReady: () => { announced = true; } });

    fake.emitReady();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const announcedWhileReconciling = announced;
    release();
    await vi.waitFor(() => { expect(announced).toBe(true); }, { timeout: 3_000, interval: 10 });

    // The ordering, not just the fact: a caller told "accounted for" while the pass
    // is still running has been told something that is not yet true.
    expect(announcedWhileReconciling).toBe(false);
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

  it('reports a re-walk that cannot read the project rather than going quiet', async () => {
    const { fake, warnings, batches } = await started();
    // A project root that has gone. The walk records the unreadable directory rather
    // than answering empty, and a lost batch plus a recovery that read nothing is not
    // a state to leave unreported.
    rmSync(dir, { recursive: true, force: true });

    fake.emitGap('dropped');

    await vi.waitFor(() => {
      // The message the *recording* path emits, not `re-walk` on its own: the outer
      // catch on the re-walk says "re-walk after lost events failed", so a bare
      // substring is satisfied by a walk that throws and distinguishes nothing (D283).
      expect(warnings.join('\n')).toContain('re-walk could not list');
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
});
