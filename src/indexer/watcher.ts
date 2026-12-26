import { lstatSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, extname, join, relative, resolve } from 'node:path';
import { createParcelWatcherFactory } from './parcel-watcher.js';
import { canonicalPath } from '../store/paths.js';
import type { ResolvedConfig } from '../store/config.js';
import { globToRegex } from './walker.js';
import { isDirectoryInDotScope, isFileInDotScope, stateDirBelowRoot } from './scope.js';

// ---------------------------------------------------------------------------
// Debounced single-flight batch scheduler (backend-free — unit-testable)
// ---------------------------------------------------------------------------

export interface WatchSchedulerOptions {
  /** Quiet period after the last event before a batch runs (~500ms in prod). */
  readonly debounceMs: number;
  /**
   * Runs one reindex batch. `paths` is the coalesced set of changed files —
   * informational only, since the incremental index run rescans the manifest.
   * A rejection requeues the batch (see `maxConsecutiveFailures`).
   */
  readonly onBatch: (paths: readonly string[]) => Promise<void>;
  /** Warning sink — watcher problems must never crash the MCP server. */
  readonly onWarn: (message: string) => void;
  /**
   * Consecutive failed runs before the batch is dropped (with a warning, never
   * silently). Bounded so a persistently held lock or a broken index cannot
   * retry forever. Default 3, per the repo's three-attempts rule.
   */
  readonly maxConsecutiveFailures?: number;
}

/**
 * Debounce + coalesce + single-flight orchestration for watch mode.
 *
 * - Events within the debounce window collapse into one pending set (a Set,
 *   so rapid saves of the same file are one entry).
 * - Only one `onBatch` runs at a time; events arriving mid-run accumulate and
 *   trigger a follow-up run after the current one settles.
 * - A failed run requeues its paths and warns; after `maxConsecutiveFailures`
 *   the batch is dropped with a warning. JIT staleness handling (§9.0) still
 *   guarantees read correctness, so dropping only delays ranking freshness.
 */
export class WatchScheduler {
  private readonly pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private idleWaiters: Array<() => void> = [];
  private closed = false;
  private consecutiveFailures = 0;
  private readonly maxConsecutiveFailures: number;

  constructor(private readonly options: WatchSchedulerOptions) {
    this.maxConsecutiveFailures = options.maxConsecutiveFailures ?? 3;
  }

  /** Record a changed path and (re)arm the debounce timer. */
  notify(path: string): void {
    if (this.closed) return;
    this.pending.add(path);
    this.armTimer();
  }

  /** Cancel any pending run; the scheduler accepts no further notifications. */
  close(): void {
    this.closed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Resolves when no `onBatch` is running; at once if none is. */
  whenIdle(): Promise<void> {
    if (!this.running) return Promise.resolve();
    return new Promise((resolve) => { this.idleWaiters.push(resolve); });
  }

  private armTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, this.options.debounceMs);
  }

  private async run(): Promise<void> {
    // `running` guard = single-flight: a timer firing mid-run is a no-op; the
    // in-flight run re-arms in `finally` when anything is still pending.
    if (this.running || this.closed || this.pending.size === 0) return;
    this.running = true;

    const batch = [...this.pending];
    this.pending.clear();

    try {
      await this.options.onBatch(batch);
      this.consecutiveFailures = 0;
    } catch (err) {
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
        this.options.onWarn(
          `[mast] watch: dropping batch of ${batch.length} path(s) after ${this.consecutiveFailures} consecutive failures: ${String(err)}`,
        );
        this.consecutiveFailures = 0;
      } else {
        this.options.onWarn(`[mast] watch: batch failed, requeueing: ${String(err)}`);
        for (const p of batch) this.pending.add(p);
      }
    } finally {
      this.running = false;
      for (const resolve of this.idleWaiters.splice(0)) resolve();
      if (this.pending.size > 0 && !this.closed) this.armTimer();
    }
  }
}

// ---------------------------------------------------------------------------
// Path filtering — the rules, as pure functions over a filter built from config
// ---------------------------------------------------------------------------

export interface WatchPathFilter {
  /** Absolute project root, canonically spelled. */
  readonly projectRoot: string;
  /** Absolute state directory, canonically spelled — never watched (self-triggering loop hazard). */
  readonly stateDir: string;
  /** Watched file extensions (e.g. ['.ts', '.md']). */
  readonly extensions: readonly string[];
  /** Compiled exclude_patterns, matched against project-relative paths. */
  readonly excludeRegexes: readonly RegExp[];
  /** Normalised `include_dot_dirs`: the only dot directories in scope. */
  readonly dotDirs: readonly string[];
}

/**
 * True when `rel`, a `relative(projectRoot, path)` result, leaves the project.
 * It leaves only through a leading `..` segment: a directory named `..scratch`
 * also starts with two dots and is inside the root.
 */
function leavesRoot(rel: string): boolean {
  return rel === '..' || rel.startsWith('../') || rel.startsWith('/');
}

/**
 * True for the state directory and everything in it, when the state directory
 * is below the project root. The walker applies the same rule
 * (`stateDirBelowRoot`): a state directory that is the root or contains it
 * holds every source file, and excluding it would stop watch mode silently.
 */
function isInStateDir(filter: WatchPathFilter, absPath: string): boolean {
  if (stateDirBelowRoot(filter.projectRoot, filter.stateDir) === null) return false;
  return absPath === filter.stateDir || absPath.startsWith(`${filter.stateDir}/`);
}

/**
 * The project's scope rules, built from config in one place — so that the events
 * and the walk are two consumers of one value rather than two derivations of it.
 *
 * Both roots are canonicalised here, once, and nothing downstream may compare an
 * uncanonicalised path against the result. The rules decide "inside the project"
 * by string comparison, and a backend reports the canonical path *whatever* it was
 * subscribed with — measured, `spikes/s4-parcel/path-spelling.mjs`. A root that was
 * not canonicalised had every event rejected as outside the project: a watch that
 * announced itself and delivered nothing (D282).
 */
export function watchPathFilter(config: ResolvedConfig): WatchPathFilter {
  return {
    projectRoot: canonicalPath(config.resolved_project_root),
    stateDir: canonicalPath(config.resolved_state_dir),
    extensions: config.file_extensions,
    excludeRegexes: config.exclude_patterns.map(globToRegex),
    dotDirs: config.include_dot_dirs,
  };
}

/** A `tsconfig.json`, or one it may extend; a package.json; the list of workspace packages. */
const SETTINGS_FILE = /^(?:tsconfig.*\.json|package\.json|pnpm-workspace\.yaml)$/;

/**
 * True when a filesystem event for `absPath` should feed the scheduler.
 * Mirrors the walker's allowlist/denylist so watch mode indexes exactly the
 * set of files a manual `mast index` run would, and also takes the files that
 * decide where imports lead: the run they start links their importers again.
 *
 * `absPath` must be absolute; the caller resolves it once, because the same string
 * is also given to whatever decides the `PathKind`.
 */
export function shouldWatchPath(filter: WatchPathFilter, absPath: string): boolean {
  if (isInStateDir(filter, absPath)) return false;
  if (!filter.extensions.some((ext) => absPath.endsWith(ext)) && !SETTINGS_FILE.test(basename(absPath))) return false;
  const rel = relative(filter.projectRoot, absPath);
  if (leavesRoot(rel)) return false;
  if (!isFileInDotScope(rel, filter.dotDirs)) return false;
  return !filter.excludeRegexes.some((rx) => rx.test(rel));
}

/**
 * True when an event is about a folder that may hold indexed files. A folder
 * renamed or moved is reported by itself, with no event for the files in it, and
 * their old paths stayed in the index (D368).
 *
 * One that is gone cannot be asked what it was, so its name decides: no
 * extension, or only digits after the dot (`v1.2`). A file such as `out.log` is
 * left out because some are created and deleted without end.
 */
export function isFolderInScope(filter: WatchPathFilter, absPath: string): boolean {
  const found = lstatSync(absPath, { throwIfNoEntry: false });
  const isFolder = found?.isDirectory() ?? /^(?:\.\d+)?$/.test(extname(absPath));
  return isFolder && relative(filter.projectRoot, absPath) !== '' && !leavesRoot(relative(filter.projectRoot, absPath)) &&
    !isIgnoredPath(filter, absPath, false);
}

/**
 * True when a path the walk has found should not be read at all — the rules that decide
 * what the walk reports, applied to each entry.
 *
 * `shouldWatchPath` is the same question asked of an event, which is a path of an unknown
 * type; this one is asked of a directory entry, whose type is in hand. The difference
 * matters in one direction only, and it is the dangerous one: a rule that reads extensions
 * is right for a file and wrong for a directory of the same name, and a wrong "prune" here
 * costs *every* event under that directory, not one. `isFile` false therefore covers a
 * directory, a link and an unread path alike — only a path known to be a regular file is
 * judged by its extension. Symbolic links are not this function's business: the walk skips
 * them before it asks (see `findFilesInScope`), because not following them is a fact about
 * how the tree is read rather than about what is in scope.
 */
export function isIgnoredPath(filter: WatchPathFilter, absPath: string, isFile: boolean): boolean {
  const rel = relative(filter.projectRoot, absPath);
  const isBelowRoot = rel !== '' && !leavesRoot(rel);
  if (isFile) return !shouldWatchPath(filter, absPath);
  if (isInStateDir(filter, absPath)) return true;
  if (!isBelowRoot) return false;
  // A dot directory nobody named is pruned like an excluded one. Before ADR 018 the
  // watch descended into all of them (`.git` included) and every event there started
  // an index run that walked none of those files.
  if (!isDirectoryInDotScope(rel, filter.dotDirs)) return true;
  return filter.excludeRegexes.some((rx) => rx.test(rel) || rx.test(`${rel}/`));
}

// ---------------------------------------------------------------------------
// The walk — what is on disk, in scope
// ---------------------------------------------------------------------------

/** One directory entry, reduced to what the walk decides on. */
export interface ListedEntry {
  readonly name: string;
  readonly isDirectory: boolean;
  /** False for a directory and for a symbolic link, whatever the link points at. */
  readonly isFile: boolean;
  /** The entry is itself a symbolic link, whatever it points at. */
  readonly isSymbolicLink: boolean;
}

export interface WalkInScopeInput {
  readonly projectRoot: string;
  readonly listDirectory: (directory: string) => Promise<readonly ListedEntry[]>;
  /**
   * The same rule the events go through, applied to files and directories.
   * `isFile` is the entry's own type, so a file can be out of scope by its extension
   * while a directory or a link of the same name is not.
   */
  readonly isIgnored: (absPath: string, isFile: boolean) => boolean;
  /** Checked between directories, so a closed watcher stops walking a large tree. */
  readonly signal?: AbortSignal;
}

export interface InScopeEntries {
  /** Every file the scope rules accept, at any depth. */
  readonly files: readonly string[];
  /** Directories that could not be listed (vanished, EACCES); the rest was still walked. */
  readonly failures: ReadonlyArray<{ readonly directory: string; readonly error: unknown }>;
}

/**
 * Every file under `projectRoot` that mast would index. The recovery from a lost
 * batch reads the tree with this rather than trusting a set of events it was told
 * it could not trust, and the answer is the same one a manual `mast index` would
 * reach, because the rules are the same object (`isIgnored`).
 *
 * One directory at a time, deliberately. The listing a directory would open is one
 * descriptor per entry, in parallel, which on a tree of this size is the resource
 * the watcher exists to stop spending (D158).
 *
 * A file the walk cannot list under is not reported, and the directory is, so the
 * caller can say which part of the tree went unread rather than reporting an empty
 * answer for the whole of it.
 */
export async function findFilesInScope(input: WalkInScopeInput): Promise<InScopeEntries> {
  const files: string[] = [];
  const failures: Array<{ directory: string; error: unknown }> = [];

  const walk = async (directory: string): Promise<void> => {
    if (input.signal?.aborted === true) return;
    let entries: readonly ListedEntry[];
    try {
      entries = await input.listDirectory(directory);
    } catch (error) {
      failures.push({ directory, error });
      return;
    }
    for (const entry of entries) {
      // Not read and not followed: the watch used to follow links where the walker did
      // not, so the files of a linked directory were held open and indexed from nothing
      // (D160). The listing already says which entries are links, which is what makes
      // this a property of the walk rather than a rule needing an `lstat` per path —
      // that syscall was what the retired backend's predicate needed, before it had a
      // directory entry in hand (ADR 023 stage 3).
      if (entry.isSymbolicLink) continue;
      const abs = join(directory, entry.name);
      if (input.isIgnored(abs, entry.isFile)) continue;
      if (entry.isDirectory) {
        await walk(abs);
      } else {
        files.push(abs);
      }
    }
  };

  await walk(input.projectRoot);
  return { files, failures };
}

async function listDirectoryOnDisk(directory: string): Promise<readonly ListedEntry[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.map((e) => ({
    name: e.name,
    isDirectory: e.isDirectory(),
    isFile: e.isFile(),
    isSymbolicLink: e.isSymbolicLink(),
  }));
}

/** Resolves true after `ms`, or false at once if `signal` aborts first. */
function delay(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return; }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(true); }, ms);
    const onAbort = (): void => { clearTimeout(timer); resolve(false); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// ---------------------------------------------------------------------------
// The seam
// ---------------------------------------------------------------------------

/**
 * What a watch can tell the reconciliation pass about what it may have missed.
 *
 * A subscription over one directory cannot say what it has seen; it can only report
 * what changed since it was built, so that is the only positive answer there is.
 */
export type ReconciliationInput =
  /** Paths that changed since the watch was constructed. */
  | { readonly kind: 'changed'; readonly paths: readonly string[] }
  /**
   * There is no watch to reconcile against — it failed to start, or it has been
   * closed. Distinct from `changed` with no paths, and it has to be: "nothing
   * changed" and "nothing is watching" are the two states a reader most needs to
   * tell apart, and a backend that answers both with an empty list makes every
   * caller decide which one it is holding. A1 in the review of `df27550` was
   * exactly that confusion, with the module loaded and no subscription.
   */
  | { readonly kind: 'none' };

/**
 * What `startWatchMode` asks of a filesystem watch. One implementation:
 * `createParcelWatcher` (`@parcel/watcher`, one subscription over the root), and a
 * second is a thing to build rather than a thing that exists — chokidar was one
 * until ADR 023 stage 3 deleted it. See ADR 023.
 */
export interface FsWatcher {
  onFileEvent(event: 'add' | 'change' | 'unlink', listener: (path: string) => void): void;
  onReady(listener: () => void): void;
  onError(listener: (err: unknown) => void): void;
  /**
   * Fires when the backend has lost events and can no longer be trusted to have
   * delivered everything, with a message naming what it reported. The response is
   * a re-walk — see the gap handler in `startWatchMode`.
   *
   * `@parcel/watcher` fires it from the `err` of its subscribe callback, which is
   * where FSEvents reports that the file system must be re-scanned. A backend with
   * no batch to drop would never fire it.
   */
  onGap(listener: (message: string) => void): void;
  /** What the reconciliation pass should compare the disk against. */
  reconciliation(): Promise<ReconciliationInput>;
  /**
   * How many paths this watch is responsible for, in the sense D158 counts: one per
   * subscription, because the whole tree is one stream. What the tree holds is a
   * different question, answered by the walk.
   *
   * Null when no subscription is live — before it is established and after it is
   * closed. Zero is not an answer this can give: a watch holding nothing is a watch
   * that does not exist (D293).
   */
  watchedPathCount(): number | null;
  close(): Promise<void>;
}

/**
 * One optional member, because there is one backend. `@parcel/watcher` delivers only
 * what changes from the moment of subscription, so there is no initial scan to
 * suppress: it has no `ignoreInitial`, where chokidar emitted an `add` for every file
 * it found and had to be told not to.
 */
export interface FsWatcherOptions {
  /**
   * Absolute directories the backend may prune wholesale. A performance hint, and
   * deliberately not the scope rule: what is indexed is decided by the event filter
   * and by `isIgnoredPath`, because mast's rules distinguish a file from a directory
   * of the same name and parcel's matcher cannot — measured, `**\/*.png` suppresses
   * the `.png` files and leaves a *directory* named `icons.png` watched
   * (`spikes/s4-parcel/prune-map.mjs`). Pruning too little costs discarded events;
   * pruning too much costs events mast needed, which is a stale index, so only paths
   * mast is certain about are here.
   */
  readonly prunePaths?: readonly string[];
}

export type FsWatcherFactory = (root: string, options: FsWatcherOptions) => FsWatcher;

export interface WatchHandle {
  /**
   * Stops the work and releases the watch: no batch starts after it, readiness is not
   * announced after it, a batch already running is waited for, and then the
   * subscription is closed. Never rejects — a watch that cannot be released is
   * reported through `onWarn`, because both callers are on their way out of the
   * process and one of them reaches this from a floating promise.
   *
   * Until ADR 023 stage 3 this was two methods. `stop` ended the work and left the
   * watch open, because closing a chokidar watch of a large tree blocked the process
   * for 23 to 59 s and a process that exits with the OS watches open is gone in
   * 0.1 s (D161); `close` did the thing a server about to leave would not do. The
   * backend holds one subscription now and releases it in milliseconds — measured on
   * nest, 10 to 13 ms end to end including the exit — so there is nothing left to
   * defer, and a handle with two ways out is a handle with a way to get it wrong.
   */
  close(): Promise<void>;
  /**
   * How much this watch holds, in the sense D158 is about: the per-path cost that
   * filled a file table. Six servers of 0.4.0, which watched one path per file and
   * directory, held 94,528 of this machine's 122,880 file handles between them and
   * every process on the machine stopped being able to open files; until this existed
   * nothing counted or reported it, on any surface.
   *
   * One, whatever the tree's size: the whole project is one subscription, which on
   * macOS is one FSEvents stream (ADR 023 decision 1). What that number is *not*: on
   * Linux the OS still holds one inotify watch per directory beneath the subscription,
   * which this cannot count without a walk, and a descriptor is not a watch on either
   * platform, so it is not an open-file count either.
   *
   * Null while the subscription is not live, and after `close()` — see
   * `FsWatcher.watchedPathCount` (D293).
   */
  watchedPathCount(): number | null;
}

export interface StartWatchModeOptions {
  readonly config: ResolvedConfig;
  /** One incremental Phase 1 + embed run; supplied by the serve lifecycle. */
  readonly runBatch: (paths: readonly string[]) => Promise<void>;
  readonly onWarn: (message: string) => void;
  /**
   * Called once, after the backend reports it is live, a settle period of
   * `settleMs`, and one reconciliation pass. It means: every file that existed when
   * the pass ran has been accounted for — queued for reindex if the watch had not
   * seen it — and the OS watch has had `settleMs` to go live. It is never called
   * after `close()`.
   *
   * What it does not mean: a backend's own readiness fires before its OS watch is
   * delivering, and a file created in that gap produces no event at all. The pass
   * queues the paths that changed since the subscription's snapshot, which is the
   * only mechanism that recovers a file written while the subscription was being
   * established (measured, `proposals/watcher-descriptors/spikes/s4-parcel/catchup.mjs`);
   * it is not proof of liveness, so a watch that goes live later than `settleMs`
   * after its readiness is still a gap.
   *
   * And a file is missed when it is written between the startup index run and the
   * snapshot being taken: it is in neither the index nor `getEventsSince`. That is
   * D067's class, pre-existing rather than introduced here, and JIT staleness
   * handling (§9.0) is what corrects a read of it — but it is the limit of the
   * sentence above, so it belongs here rather than only in the ledger.
   *
   * Before D067 this fired straight from chokidar's `ready`, and under CPU load 12
   * of 550 files written immediately after it were lost, against 0 of 400 written
   * 300 ms after it.
   *
   * The watcher starts AFTER `serve` accepts MCP connections, and the backend
   * delivers nothing for files that already existed — correct, since the startup
   * ladder has already indexed the tree, but it means a file created before the scan
   * finishes is treated as pre-existing and fires no event at all. Without this
   * callback nothing outside the process could tell that window apart from
   * "watching, nothing has changed" or from "the watcher failed to start": the EMFILE
   * path warns, and the success path was silent, so silence meant three
   * different things (D061). A backend that cannot load its native module reports
   * through `onWarn` and never reaches this callback, so the same silence has one
   * meaning.
   *
   * Optional. A caller that does not want the signal still gets a watcher.
   */
  readonly onReady?: () => void;
  /** Override for tests; production default 500ms. */
  readonly debounceMs?: number;
  /**
   * Wait between the backend's readiness and the reconciliation pass; production
   * default 1000 ms. Measured under load (D067): 0 of 400 files lost when written
   * 300 ms after `ready`; 1000 ms is a margin over that, not a measured bound.
   */
  readonly settleMs?: number;
  /** Test seam; production builds the `@parcel/watcher` backend. */
  readonly watcherFactory?: FsWatcherFactory;
}

/**
 * Start watch mode: one subscription over the project feeding the debounced
 * scheduler. May throw on construction (e.g. EMFILE) — callers must catch and
 * degrade to serving without watch, never crash the server.
 */
export function startWatchMode(options: StartWatchModeOptions): WatchHandle {
  const filter = watchPathFilter(options.config);

  const scheduler = new WatchScheduler({
    debounceMs: options.debounceMs ?? 500,
    onBatch: options.runBatch,
    onWarn: options.onWarn,
  });

  const isIgnored = (absPath: string, isFile: boolean): boolean =>
    isIgnoredPath(filter, resolve(absPath), isFile);

  // The directories the backend may prune whole, which it cannot derive from
  // `isIgnored`: a predicate over paths cannot be inverted into the set of directories
  // it rejects. Both are paths mast is certain of without walking, and both are
  // canonical — the matcher compares them against the paths the backend reports, which
  // are canonical.
  const prunePaths: string[] = [];
  if (stateDirBelowRoot(filter.projectRoot, filter.stateDir) !== null) {
    prunePaths.push(filter.stateDir);
  }
  // `.git` unless the config names it. Not dot directories generally: mast's rule is
  // an allowlist (`include_dot_dirs`), and "every dot directory except the named
  // ones" is not a set parcel's matcher can express — so the rest are filtered from
  // the events, which is where a mistake costs a discarded event rather than a
  // missed one.
  if (!filter.dotDirs.includes('.git')) prunePaths.push(resolve(filter.projectRoot, '.git'));

  const watcher = (options.watcherFactory ?? createParcelWatcherFactory({ stateDir: filter.stateDir }))(
    filter.projectRoot,
    { prunePaths },
  );

  // Aborted by `close()` and `stop()`; cancels the settle wait and the reconciliation walk.
  const closing = new AbortController();

  const isRelevant = (abs: string): boolean => shouldWatchPath(filter, abs) || isFolderInScope(filter, abs);

  /**
   * The catch-up. A subscription cannot say what it holds, only what changed while it
   * was being established, so this queues those paths — the window D067's pass exists
   * for, recovered from the event source instead of from a per-path account of it.
   */
  const reconcile = async (): Promise<void> => {
    let input: ReconciliationInput;
    try {
      input = await watcher.reconciliation();
    } catch (err) {
      // The seam says a backend may fail here, and a pass that did not run is a fact
      // the caller is owed: `onReady` is reached either way.
      options.onWarn(`[mast] watch: reconciliation failed (continuing): ${String(err)}`);
      return;
    }
    if (closing.signal.aborted) return;

    // No watch to reconcile against: the backend failed to start, or it has been
    // closed. Not the same as a watch that saw nothing.
    if (input.kind === 'none') return;

    for (const path of input.paths) {
      const abs = resolve(path);
      if (isRelevant(abs)) scheduler.notify(abs);
    }
  };

  /**
   * The recovery from a lost batch: walk the project and queue every file in scope,
   * so the next incremental run diffs the manifest against a tree mast has read
   * rather than against a set of events it was told it could not trust.
   */
  const rescanAfterLostEvents = async (): Promise<void> => {
    const found = await findFilesInScope({
      projectRoot: filter.projectRoot,
      listDirectory: listDirectoryOnDisk,
      isIgnored,
      signal: closing.signal,
    });
    if (closing.signal.aborted) return;
    for (const failure of found.failures) {
      options.onWarn(
        `[mast] watch: re-walk could not list ${failure.directory} (continuing): ${String(failure.error)}`,
      );
    }
    for (const file of found.files) {
      if (shouldWatchPath(filter, file)) scheduler.notify(file);
    }
  };

  const announceReadiness = async (): Promise<void> => {
    if (!(await delay(options.settleMs ?? 1000, closing.signal))) return;
    await reconcile();
    if (closing.signal.aborted) return;
    options.onReady?.();
  };

  // `unlink` feeds the same incremental run: deleted files are cleaned up by
  // the index run's manifest diff (removeDeletedFiles), not reimplemented here.
  const appearsOrGoes = (path: string): void => { if (isRelevant(resolve(path))) scheduler.notify(path); };
  watcher.onFileEvent('add', appearsOrGoes);
  watcher.onFileEvent('unlink', appearsOrGoes);
  // Of a folder this says only that something in it changed, which has its own event.
  watcher.onFileEvent('change', (path) => { if (shouldWatchPath(filter, resolve(path))) scheduler.notify(path); });
  // The backend's readiness only says its subscription is live; the OS watch may not
  // be delivering yet, and a file created in that gap fires no event (D067). So
  // readiness is announced after a settle period and a reconciliation pass, see
  // `onReady`. A construction failure (EMFILE, permissions) throws out of the factory
  // above and never reaches this line, so `onReady` cannot announce a watcher that
  // failed to start. A runtime `error` after a successful subscription does not
  // un-fire it: the signal is not "the watcher is healthy".
  watcher.onReady(() => {
    announceReadiness().catch((err: unknown) => {
      options.onWarn(`[mast] watch: readiness announcement failed: ${String(err)}`);
    });
  });
  watcher.onError((err) => {
    // Watcher errors (EMFILE, EPERM, …) degrade to no-watch; JIT staleness
    // handling keeps reads correct, so serving continues.
    options.onWarn(`[mast] watch: watcher error (continuing without event): ${String(err)}`);
  });
  // A lost batch is the one watcher failure that is neither an error to serve
  // through nor a reason to stop: the events are gone, and the only way to know
  // what happened is to read the tree again. Nothing here assumes the batch was
  // small, and `scheduler.notify` coalesces the whole walk into one run. A re-walk
  // that itself fails is reported here rather than left to the unhandled-rejection
  // path, which would end the process.
  watcher.onGap((message) => {
    options.onWarn(`[mast] watch: events may have been lost (${message}); re-walking the project`);
    rescanAfterLostEvents().catch((err: unknown) => {
      options.onWarn(`[mast] watch: re-walk after lost events failed: ${String(err)}`);
    });
  });

  /**
   * Ends the work and releases the watch. The batch in flight settles first, so a run
   * that is reading the tree is not cut off by the thing that reports changes to it.
   */
  const close = async (): Promise<void> => {
    closing.abort();
    scheduler.close();
    await scheduler.whenIdle();
    try {
      await watcher.close();
    } catch (err) {
      options.onWarn(`[mast] watch: the watch could not be released: ${String(err)}`);
    }
  };

  return {
    close,
    watchedPathCount: () => watcher.watchedPathCount(),
  };
}
