import { lstatSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { watch as chokidarWatch } from 'chokidar';
import { createParcelWatcherFactory } from './parcel-watcher.js';
import { canonicalPath } from '../store/paths.js';
import { UserError } from '../user-error.js';
import type { ResolvedConfig } from '../store/config.js';
import { globToRegex } from './walker.js';
import { isDirectoryInDotScope, isFileInDotScope, stateDirBelowRoot } from './scope.js';

// ---------------------------------------------------------------------------
// Debounced single-flight batch scheduler (chokidar-free — unit-testable)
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
// Path filtering
// ---------------------------------------------------------------------------

export interface WatchPathFilter {
  /** Absolute project root. */
  readonly projectRoot: string;
  /** Absolute state directory — never watched (self-triggering loop hazard). */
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
 * True when a filesystem event for `absPath` should feed the scheduler.
 * Mirrors the walker's allowlist/denylist so watch mode indexes exactly the
 * set of files a manual `mast index` run would.
 */
export function shouldWatchPath(filter: WatchPathFilter, absPath: string): boolean {
  if (isInStateDir(filter, absPath)) return false;
  if (!filter.extensions.includes(extname(absPath))) return false;
  const rel = relative(filter.projectRoot, absPath);
  if (leavesRoot(rel)) return false;
  if (!isFileInDotScope(rel, filter.dotDirs)) return false;
  return !filter.excludeRegexes.some((rx) => rx.test(rel));
}

// ---------------------------------------------------------------------------
// Chokidar adapter (thin — logic above is what's unit-tested)
// ---------------------------------------------------------------------------

/** One directory entry, reduced to what reconciliation needs. */
export interface ListedEntry {
  readonly name: string;
  readonly isDirectory: boolean;
  /** False for a directory and for a symbolic link, whatever the link points at. */
  readonly isFile: boolean;
}

export interface UnwatchedEntries {
  /** Every unknown file, including those inside unknown directories. */
  readonly files: readonly string[];
  /** Every unknown directory, at any depth. */
  readonly directories: readonly string[];
  /**
   * The unknown entries whose parent the watcher already knows: handing these to
   * the watcher is enough, because it descends into a directory by itself.
   */
  readonly roots: readonly string[];
  /** Directories that could not be listed (vanished, EACCES); the rest was still scanned. */
  readonly failures: ReadonlyArray<{ readonly directory: string; readonly error: unknown }>;
}

export interface FindUnwatchedInput {
  /** chokidar's `getWatched()`: absolute directory -> names of its children, files and directories alike. */
  readonly watched: Readonly<Record<string, readonly string[]>>;
  readonly projectRoot: string;
  readonly listDirectory: (directory: string) => Promise<readonly ListedEntry[]>;
  /**
   * The same rule the watcher was constructed with, applied to files and directories.
   * `isFile` is the entry's own type, so a file can be out of scope by its extension
   * while a directory or a link of the same name is not.
   */
  readonly isIgnored: (absPath: string, isFile: boolean) => boolean;
  /** Checked between directories, so a closed watcher stops walking a large tree. */
  readonly signal?: AbortSignal;
}

function isInsideRoot(projectRoot: string, directory: string): boolean {
  const rel = relative(projectRoot, directory);
  return rel === '' || !leavesRoot(rel);
}

/**
 * Finds what is on disk but unknown to the watcher (D067). Pure over its inputs:
 * `watched` is a snapshot and `listDirectory` is the only I/O.
 *
 * Only directories at or under `projectRoot` are listed: chokidar records the root
 * itself as a child of the root's parent, and that parent is not ours to scan.
 * A file the watcher learns about between the snapshot and the listing is reported
 * too; that is a redundant notification, which the incremental reindex absorbs.
 * Symbolic links are listed as files and never followed, so a link cycle cannot loop.
 */
export async function findUnwatchedEntries(input: FindUnwatchedInput): Promise<UnwatchedEntries> {
  const files: string[] = [];
  const directories: string[] = [];
  const roots: string[] = [];
  const failures: Array<{ directory: string; error: unknown }> = [];

  const list = async (directory: string): Promise<readonly ListedEntry[]> => {
    try {
      return await input.listDirectory(directory);
    } catch (error) {
      failures.push({ directory, error });
      return [];
    }
  };

  // Everything below an unknown directory is unknown too, so it is walked in full.
  const walkUnknown = async (directory: string): Promise<void> => {
    if (input.signal?.aborted === true) return;
    for (const entry of await list(directory)) {
      const abs = join(directory, entry.name);
      if (input.isIgnored(abs, entry.isFile)) continue;
      if (entry.isDirectory) {
        directories.push(abs);
        await walkUnknown(abs);
      } else {
        files.push(abs);
      }
    }
  };

  for (const [directory, children] of Object.entries(input.watched)) {
    if (input.signal?.aborted === true) break;
    if (!isInsideRoot(input.projectRoot, directory)) continue;
    const known = new Set(children);
    for (const entry of await list(directory)) {
      if (known.has(entry.name)) continue;
      const abs = join(directory, entry.name);
      if (input.isIgnored(abs, entry.isFile)) continue;
      roots.push(abs);
      if (entry.isDirectory) {
        directories.push(abs);
        await walkUnknown(abs);
      } else {
        files.push(abs);
      }
    }
  }

  return { files, directories, roots, failures };
}

async function listDirectoryOnDisk(directory: string): Promise<readonly ListedEntry[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory(), isFile: e.isFile() }));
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

/**
 * What a watch can tell the reconciliation pass about what it may have missed.
 *
 * The two answers are the two things a filesystem watch can know about itself, and
 * which one it can give is a property of the backend rather than a preference:
 * a watch that holds one OS handle per path knows every path it holds, and a
 * subscription over one directory cannot say what it has seen — it can only report
 * what changed since it was built.
 */
export type ReconciliationInput =
  /** Every path the watch holds, as a directory -> the names of its children. */
  | { readonly kind: 'watched'; readonly watched: Readonly<Record<string, readonly string[]>> }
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
 * What `startWatchMode` asks of a filesystem watch. Two implementations:
 * `chokidarWatcherFactory` (one OS watch per path) and `createParcelWatcher`
 * (`@parcel/watcher`, one subscription over the root). See ADR 023.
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
   * A backend that cannot lose events in this way never fires it: chokidar emits an
   * event per OS watch and has no batch to drop, `@parcel/watcher` delivers the
   * `err` of its subscribe callback, which is where FSEvents reports that the file
   * system must be re-scanned.
   */
  onGap(listener: (message: string) => void): void;
  /** What the reconciliation pass should compare the disk against. */
  reconciliation(): Promise<ReconciliationInput>;
  /**
   * Hands paths the watch does not hold yet to the watch. A no-op for a backend
   * whose subscription already covers them (`createParcelWatcher` documents why).
   */
  add(paths: readonly string[]): void;
  /**
   * How many paths this watch is responsible for, in the sense D158 counts:
   * `chokidarWatcherFactory` reports one per file and directory, because on macOS
   * each is one OS watch for the life of the server; `createParcelWatcher` reports
   * one per subscription, because the whole tree is one stream.
   */
  watchedPathCount(): number;
  close(): Promise<void>;
}

export interface FsWatcherOptions {
  readonly ignoreInitial: true;
  /**
   * chokidar asks about a path before it has read its type and again after;
   * `stats` is absent the first time.
   */
  readonly ignored: (path: string, stats?: { isFile(): boolean }) => boolean;
  /**
   * Absolute directories a directory-based backend may prune wholesale. A
   * performance hint, and deliberately not the scope rule: what is indexed is
   * decided by `ignored` applied to the delivered events, because mast's rules
   * distinguish a file from a directory of the same name and parcel's matcher
   * cannot — measured, `**\/*.png` suppresses the `.png` files and leaves a
   * *directory* named `icons.png` watched (`spikes/s4-parcel/prune-map.mjs`).
   * Pruning too little costs discarded events; pruning too much costs events mast
   * needed, which is a stale index, so only paths mast is certain about are here.
   */
  readonly prunePaths?: readonly string[];
}

export type FsWatcherFactory = (root: string, options: FsWatcherOptions) => FsWatcher;

export interface WatchHandle {
  /** Stops the work and closes every OS watch. Slow on a large tree: see `stop`. */
  close(): Promise<void>;
  /**
   * Stops the work and leaves the OS watches open: no batch starts after it,
   * readiness is not announced after it, and it resolves once the batch in
   * flight, if any, has settled. Never rejects.
   *
   * For a process that is about to exit. Closing an `fs.watch` on a directory
   * blocks for about 45 ms on macOS (Node v24.18.0). `close()` held a server
   * watching nest for 22 to 25 s after its client had gone, and a process that
   * exits with the watches open is gone in 0.1 s (D161). The
   * process stays alive after `stop()` until something ends it.
   */
  stop(): Promise<void>;
  /**
   * How much this watch holds, in the sense D158 is about: the per-path cost that
   * filled a file table. The number differs by backend and means the same thing in
   * both readings — what this watch is responsible for at the OS level.
   *
   * The chokidar backend holds one OS watch per path, so it reports every file and
   * directory under the project root. On macOS that is one OS watch held for as long
   * as the server runs, measured: a fixture of 43 paths holds 43, and `FSEventWrap`
   * accounts for exactly them. It is the number that filled this machine's file
   * table in D158 — six servers holding 94,528 of 122,880 between them — and until
   * this existed nothing counted or reported it, on any surface.
   *
   * The parcel backend holds one subscription over the root, so it reports one,
   * whatever the tree's size; that is the whole point of the backend (ADR 023
   * decision 1). What that number is *not* on Linux: the OS still holds one inotify
   * watch per directory beneath the subscription, which this cannot count without a
   * walk, and a descriptor is not a watch on either platform, so neither backend's
   * number is an open-file count.
   */
  watchedPathCount(): number;
}

export interface StartWatchModeOptions {
  readonly config: ResolvedConfig;
  /** One incremental Phase 1 + embed run; supplied by the serve lifecycle. */
  readonly runBatch: (paths: readonly string[]) => Promise<void>;
  readonly onWarn: (message: string) => void;
  /**
   * Called once, after the backend reports it is live, a settle period of
   * `settleMs`, and one reconciliation pass (D067). It means: every file that
   * existed when the pass ran has been accounted for — queued for reindex if the
   * watch had not seen it — and the OS watch has had `settleMs` to go live. It is
   * never called after `close()`.
   *
   * What it does not mean: a backend's own readiness fires before its OS watch is
   * delivering, and a file created in that gap produces no event at all. What the
   * pass recovers differs by backend and is not a proof of liveness either way.
   * chokidar knows every path it holds, so the pass compares the disk against that
   * account and recovers files created up to the moment it ran, at any depth. A
   * subscription over one directory — the parcel backend — can only say what
   * changed since its snapshot, so the pass queues those paths and the window it
   * covers is bounded by when the snapshot was taken rather than by a walk; it is
   * the only mechanism that recovers a file written while the subscription was
   * being established (measured, `proposals/watcher-descriptors/spikes/s4-parcel/catchup.mjs`).
   * Neither backend proves the watch is live: a watch that goes live later than
   * `settleMs` after its readiness is still a gap.
   *
   * And a file is missed by both mechanisms on both backends when it is written
   * between the startup index run and the watch being constructed: chokidar's
   * initial scan records it, so the pass counts it as known and queues nothing,
   * while a file written before the parcel snapshot is not in `getEventsSince`
   * either. That is D067's class, pre-existing rather than introduced here, and JIT
   * staleness handling (§9.0) is what corrects a read of it — but it is the limit of
   * the sentence above, so it belongs here rather than only in the ledger.
   *
   * Before D067 this fired straight from chokidar's `ready`, and under CPU load 12
   * of 550 files written immediately after it were lost, against 0 of 400 written
   * 300 ms after it.
   *
   * The watcher starts AFTER `serve` accepts MCP connections, and it is
   * constructed with `ignoreInitial: true` — correct, since the startup ladder
   * has already indexed the tree, but it means a file created before the scan
   * finishes is treated as pre-existing and fires no event at all. Without this
   * callback nothing outside the process could tell that window apart from
   * "watching, nothing has changed" or from "the watcher failed to start": the
   * EMFILE path warns, and the success path was silent, so silence meant three
   * different things (D061). A parcel backend that cannot load its native module
   * reports through `onWarn` and never reaches this callback, so the same silence
   * still has one meaning per backend.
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
  /** Test seam; production builds whichever `backend` names. */
  readonly watcherFactory?: FsWatcherFactory;
  /**
   * Which backend to build. Default `chokidar` until ADR 023 stage 3, where parcel
   * becomes the default and chokidar is deleted; until then both are selectable so
   * the second one is exercised by the same suite as the first.
   */
  readonly backend?: WatchBackend;
  /** Whether a path is itself a symbolic link. Production asks the disk. */
  readonly isSymbolicLink?: (absPath: string) => boolean;
}

/**
 * True when `absPath` is itself a symbolic link. A path that cannot be read is
 * not one: chokidar asks about paths that have just been deleted, and the
 * rules that follow this one still apply to them.
 */
function isSymbolicLinkOnDisk(absPath: string): boolean {
  try {
    return lstatSync(absPath).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Which backend `startWatchMode` builds. See ADR 023; parcel becomes the default in stage 3. */
export type WatchBackend = 'chokidar' | 'parcel';

const chokidarWatcherFactory: FsWatcherFactory = (root, opts) => {
  const fsw = chokidarWatch(root, opts);
  return {
    onFileEvent: (event, listener) => { fsw.on(event, listener); },
    onReady: (listener) => { fsw.on('ready', listener); },
    // chokidar reports a failed `fs.watch` here and keeps the rest of the tree
    // watched, which is why it degrades one path at a time rather than as a whole
    // (the EMFILE path this file's degradation story is written around).
    onError: (listener) => { fsw.on('error', listener); },
    // Never fires: chokidar is handed one event per OS watch, so it has no batch
    // to drop. The member is here because the seam has one question, and this is
    // this backend's answer to it.
    onGap: () => {},
    reconciliation: async () => ({ kind: 'watched', watched: fsw.getWatched() }),
    add: (paths) => { fsw.add([...paths]); },
    watchedPathCount: () => countWatchedPaths(fsw.getWatched()),
    close: () => fsw.close(),
  };
};

/**
 * Start `--watch` mode: a chokidar watcher over the project feeding the
 * debounced scheduler. May throw on construction (e.g. EMFILE) — callers must
 * catch and degrade to serving without watch, never crash the server.
 */
export function startWatchMode(options: StartWatchModeOptions): WatchHandle {
  const { config } = options;
  // One spelling of the project for every path compared below, and it is not the
  // one the user typed when a symlink is involved. The scope rules decide "inside
  // the project" by string comparison, so the root they compare against has to be
  // spelled the way the backend spells its events — and `@parcel/watcher` reports
  // the canonical path *whatever* it was subscribed with, measured
  // (`spikes/s4-parcel/path-spelling.mjs`). A root that was not canonicalised had
  // every event rejected as outside the project: a watch that announced itself and
  // delivered nothing, which is D279's class of bug one layer over.
  const projectRoot = canonicalPath(config.resolved_project_root);
  const stateDir = canonicalPath(config.resolved_state_dir);
  const filter: WatchPathFilter = {
    projectRoot,
    stateDir,
    extensions: config.file_extensions,
    excludeRegexes: config.exclude_patterns.map(globToRegex),
    dotDirs: config.include_dot_dirs,
  };

  const scheduler = new WatchScheduler({
    debounceMs: options.debounceMs ?? 500,
    onBatch: options.runBatch,
    onWarn: options.onWarn,
  });

  // Prune ignored subtrees at the directory level so chokidar never descends
  // into node_modules/ or the state dir. `rel + '/'` lets patterns like
  // `**/node_modules/**` match the directory itself, not just its contents.
  // Shared with reconciliation so both agree on what is out of scope.
  //
  // A file that would never be indexed is out of scope too (D158): chokidar
  // holds an open file for every file it watches, for as long as it runs, and
  // a watch of this repository held 1,026 of them for 219 indexed files. Only
  // a path known to be a file is judged by its extension, because a directory
  // can be named `icons.png`.
  const isSymbolicLink = options.isSymbolicLink ?? isSymbolicLinkOnDisk;
  const isIgnored = (path: string, isFile: boolean): boolean => {
    const abs = resolve(path);
    const rel = relative(filter.projectRoot, abs);
    const isBelowRoot = rel !== '' && !leavesRoot(rel);
    // The walk follows no symbolic link, so nothing reached through one is
    // indexed, and chokidar follows them all: the files of a linked directory
    // were watched and held open for nothing (D160). The root itself may be a
    // link and is still the project. chokidar's own `followSymlinks: false`
    // is not the fix: a root that is a link is then watched as a link, and no
    // change under it is seen.
    if (isBelowRoot && isSymbolicLink(abs)) return true;
    if (isFile) return !shouldWatchPath(filter, abs);
    if (isInStateDir(filter, abs)) return true;
    if (!isBelowRoot) return false;
    // A dot directory nobody named is pruned like an excluded one. Before
    // ADR 018 chokidar descended into all of them (`.git` included) and every
    // event there started an index run that walked none of those files.
    if (!isDirectoryInDotScope(rel, filter.dotDirs)) return true;
    return filter.excludeRegexes.some((rx) => rx.test(rel) || rx.test(`${rel}/`));
  };

  // The directories a directory-based backend may prune whole, which it cannot
  // derive from `isIgnored`: a predicate over paths cannot be inverted into the set
  // of directories it rejects. Both are paths mast is certain of without walking,
  // and both are canonical — the matcher compares them against the paths the
  // backend reports, which are canonical.
  const prunePaths: string[] = [];
  if (stateDirBelowRoot(filter.projectRoot, filter.stateDir) !== null) {
    prunePaths.push(stateDir);
  }
  // `.git` unless the config names it. Not dot directories generally: mast's rule is
  // an allowlist (`include_dot_dirs`), and "every dot directory except the named
  // ones" is not a set parcel's matcher can express — so the rest are filtered from
  // the events, which is where a mistake costs a discarded event rather than a
  // missed one.
  if (!filter.dotDirs.includes('.git')) prunePaths.push(resolve(filter.projectRoot, '.git'));

  const watcher = (options.watcherFactory ?? factoryFor(options.backend ?? 'chokidar', stateDir))(
    projectRoot,
    {
      // The startup ladder already reindexed — only future changes matter.
      ignoreInitial: true,
      ignored: (path, stats) => isIgnored(path, stats?.isFile() === true),
      // The two directories mast is certain of without walking: the state directory,
      // which it must never watch however it is named (a self-triggering loop), and
      // `.git`, which churns constantly and is never indexed unless the config names
      // it. Everything else — node_modules, an excluded subtree — is left to the
      // event filter, because turning a config pattern into a prune would mean
      // deciding which of mast's rules parcel's matcher can express, and the ones it
      // cannot are the ones whose failure is a missed event.
      prunePaths,
    },
  );

  // Aborted by `close()` and `stop()`; cancels the settle wait and the reconciliation walk.
  const closing = new AbortController();

  const reconcile = async (): Promise<void> => {
    let input: ReconciliationInput;
    try {
      input = await watcher.reconciliation();
    } catch (err) {
      options.onWarn(`[mast] watch: reconciliation failed (continuing): ${String(err)}`);
      return;
    }
    if (closing.signal.aborted) return;

    // No watch to reconcile against: the backend failed to start, or it has been
    // closed. Not the same as a watch that saw nothing.
    if (input.kind === 'none') return;

    // A directory-based backend cannot say what it holds, only what changed while
    // the watch was being established — the same window D067's pass exists for,
    // recovered from the event source instead of from a per-path account of it.
    if (input.kind === 'changed') {
      for (const path of input.paths) {
        const abs = resolve(path);
        if (shouldWatchPath(filter, abs)) scheduler.notify(abs);
      }
      return;
    }

    let found: UnwatchedEntries;
    try {
      found = await findUnwatchedEntries({
        watched: input.watched,
        projectRoot: filter.projectRoot,
        listDirectory: listDirectoryOnDisk,
        isIgnored,
        signal: closing.signal,
      });
    } catch (err) {
      options.onWarn(`[mast] watch: reconciliation failed (continuing): ${String(err)}`);
      return;
    }
    if (closing.signal.aborted) return;
    for (const failure of found.failures) {
      options.onWarn(
        `[mast] watch: reconciliation could not list ${failure.directory} (continuing): ${String(failure.error)}`,
      );
    }
    for (const file of found.files) {
      if (shouldWatchPath(filter, file)) scheduler.notify(file);
    }
    // `add` under `ignoreInitial: true` emits no `add` events (chokidar handler.js:
    // `_addToNodeFs(path, !_internal, ...)` makes this an initial add), so the files
    // notified above are not delivered twice. It is what makes later changes inside
    // a missed directory visible.
    if (found.roots.length > 0) watcher.add(found.roots);
  };

  /**
   * The recovery from a lost batch: walk the project and queue every file in scope,
   * so the next incremental run diffs the manifest against a tree mast has read
   * rather than against a set of events it was told it could not trust.
   *
   * The D067 pass is reused rather than a second walk written: handing it
   * "the watch holds only the root, with no children" makes every in-scope file on
   * disk a candidate, which is exactly the state a dropped batch leaves behind, and
   * it applies the same `isIgnored` rules the watcher and the walker use.
   */
  const rescanAfterLostEvents = async (): Promise<void> => {
    if (closing.signal.aborted) return;
    let found: UnwatchedEntries;
    try {
      found = await findUnwatchedEntries({
        watched: { [filter.projectRoot]: [] },
        projectRoot: filter.projectRoot,
        listDirectory: listDirectoryOnDisk,
        isIgnored,
        signal: closing.signal,
      });
    } catch (err) {
      options.onWarn(`[mast] watch: re-walk after lost events failed (continuing): ${String(err)}`);
      return;
    }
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
  watcher.onFileEvent('add', (path) => { if (shouldWatchPath(filter, resolve(path))) scheduler.notify(path); });
  watcher.onFileEvent('change', (path) => { if (shouldWatchPath(filter, resolve(path))) scheduler.notify(path); });
  watcher.onFileEvent('unlink', (path) => { if (shouldWatchPath(filter, resolve(path))) scheduler.notify(path); });
  // chokidar's `ready` only says its initial scan finished; the OS watch may not be
  // delivering yet, and a file created in that gap fires no event (D067). So
  // readiness is announced after a settle period and a reconciliation pass, see
  // `onReady`. A construction failure (EMFILE, permissions) throws out of the
  // factory above and never reaches this line, so `onReady` cannot announce a
  // watcher that failed to start. A runtime `error` after a successful scan does
  // not un-fire it: the signal is not "the watcher is healthy".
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
  // small, and `scheduler.notify` coalesces the whole walk into one run.
  watcher.onGap((message) => {
    options.onWarn(`[mast] watch: events may have been lost (${message}); re-walking the project`);
    rescanAfterLostEvents().catch((err: unknown) => {
      options.onWarn(`[mast] watch: re-walk after lost events failed: ${String(err)}`);
    });
  });

  const stop = async (): Promise<void> => {
    closing.abort();
    scheduler.close();
    await scheduler.whenIdle();
  };

  return {
    close: async () => {
      closing.abort();
      scheduler.close();
      await watcher.close();
    },
    stop,
    watchedPathCount: () => watcher.watchedPathCount(),
  };
}

/** The factory for a backend name. Built here so the state directory is read in one place. */
function factoryFor(backend: WatchBackend, stateDir: string): FsWatcherFactory {
  if (backend === 'parcel') return createParcelWatcherFactory({ stateDir });
  if (backend === 'chokidar') return chokidarWatcherFactory;
  // Refused rather than defaulted: `WatchBackend` is a compile-time type, so this
  // is reachable only from JavaScript or from a string a CLI passes through, and a
  // silent fallback would watch with whichever backend this function happens to
  // name last — a wrong answer that looks like a working watch. It throws out of
  // `startWatchMode`, where `serve` already catches and reports it.
  throw new UserError(`unknown watch backend: ${String(backend)}`);
}

/**
 * The paths in chokidar's `getWatched()`: it maps a directory to the names of its
 * children, and chokidar watches each of those — so the paths it holds are those
 * names, counted over every directory. Measured against libuv's own accounting:
 * a fixture of 43 such paths reports exactly 43 `FSEventWrap` resources.
 */
export function countWatchedPaths(watched: Record<string, readonly string[]>): number {
  let total = 0;
  for (const children of Object.values(watched)) total += children.length;
  return total;
}
