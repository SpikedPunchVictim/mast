import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { extractFile, type ExtractResult } from '../ast/extract.js';
import type { MiscasedImportReport } from './import-resolver.js';

/** One file to extract, with the settings `extractFile` takes. Copied to a thread, so plain data only. */
export interface ExtractJob {
  readonly path: string;
  readonly projectRoot: string;
  readonly contextLines: number;
  readonly chunkSplitThreshold: number;
  readonly markdownHeadingDepth: number;
  /** Names the import settings to resolve with; a thread reads them again when it changes. */
  readonly settingsKey: string;
}

export type ExtractOutcome =
  | {
      readonly ok: true;
      readonly result: ExtractResult;
      /** Mis-cased imports a thread's own resolver noticed. Absent when this thread's resolver has them already. */
      readonly miscased?: MiscasedImportReport;
    }
  | { readonly ok: false; readonly error: string };

export interface ParallelExtractor {
  /**
   * Extracts one file off the calling thread. Never rejects: a file that cannot
   * be read or parsed is an outcome with `ok: false`. The file is read at some
   * time after the call, so a stamp taken before the call is never newer than
   * the content.
   */
  extract(job: ExtractJob): Promise<ExtractOutcome>;
}

/** What a thread sends back. */
export interface WorkerReply {
  readonly id: number;
  readonly outcome: ExtractOutcome;
}

/**
 * Below this many files the calling thread does the work. A thread takes about
 * as long to start as several files take to extract, and one edited file should
 * start none.
 */
export const MIN_FILES_FOR_THREADS = 16;

/**
 * Or this many bytes, in however few files. Parsing takes about 2 s a megabyte,
 * and while the calling thread does it a server answers nothing: 13 files of VS
 * Code, one of 769 KB, held up a search for 3 s that needed none of them (T-20).
 */
export const MIN_BYTES_FOR_THREADS = 250_000;

/** Whether files of these sizes are better extracted in threads than by the caller. */
export function areWorthThreads(sizes: readonly number[]): boolean {
  return sizes.length >= MIN_FILES_FOR_THREADS || sizes.reduce((sum, size) => sum + size, 0) >= MIN_BYTES_FOR_THREADS;
}

/** Shared by every worktree a server answers for, so more worktrees do not mean more threads. */
const MAX_THREADS = 4;

/** Long enough to serve the next batch of a run, short enough that an idle server holds no threads. */
const IDLE_MS = 10_000;

export interface ExtractionPoolOptions {
  readonly workerUrl: URL;
  readonly maxThreads: number;
  /** Milliseconds with nothing to do before the threads are stopped. */
  readonly idleMs: number;
}

interface Pending {
  readonly job: ExtractJob;
  readonly settle: (outcome: ExtractOutcome) => void;
}

interface Thread {
  readonly worker: Worker;
  readonly pending: Map<number, Pending>;
}

/**
 * Extracts files in worker threads. Threads start when they are first needed,
 * and keep the process alive only while they hold work.
 */
export class ExtractionPool implements ParallelExtractor {
  private readonly running = new Set<Thread>();
  private nextId = 0;
  private idle: NodeJS.Timeout | undefined;

  constructor(private readonly options: ExtractionPoolOptions) {}

  /** Threads running now. */
  get threads(): number {
    return this.running.size;
  }

  extract(job: ExtractJob): Promise<ExtractOutcome> {
    clearTimeout(this.idle);
    const thread = this.pickThread();
    const id = this.nextId++;
    return new Promise((settle) => {
      if (thread.pending.size === 0) thread.worker.ref();
      thread.pending.set(id, { job, settle });
      thread.worker.postMessage({ id, job });
    });
  }

  /** Stops every thread. Work still held is extracted on this one. */
  async close(): Promise<void> {
    clearTimeout(this.idle);
    await Promise.all([...this.running].map((thread) => thread.worker.terminate()));
  }

  /** The thread with the least to do, or a new one while all are busy and the limit allows it. */
  private pickThread(): Thread {
    let least: Thread | undefined;
    for (const thread of this.running) {
      if (least === undefined || thread.pending.size < least.pending.size) least = thread;
    }
    if (least !== undefined && (least.pending.size === 0 || this.running.size >= this.options.maxThreads)) return least;
    return this.startThread();
  }

  private startThread(): Thread {
    const worker = new Worker(this.options.workerUrl);
    const thread: Thread = { worker, pending: new Map() };
    this.running.add(thread);
    worker.on('message', ({ id, outcome }: WorkerReply) => {
      const pending = thread.pending.get(id);
      thread.pending.delete(id);
      if (thread.pending.size === 0) worker.unref();
      this.stopWhenIdle();
      pending?.settle(outcome);
    });
    worker.on('error', (err) => {
      process.stderr.write(`[mast] WARN: an indexing thread stopped; its files are read on the main thread: ${String(err)}\n`);
    });
    // Follows 'error' as well as `terminate`, so held work is settled in one place.
    worker.on('exit', () => {
      this.running.delete(thread);
      for (const { job, settle } of thread.pending.values()) settle(extractHere(job));
      thread.pending.clear();
    });
    return thread;
  }

  private stopWhenIdle(): void {
    if ([...this.running].some((thread) => thread.pending.size > 0)) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.close(), this.options.idleMs);
    this.idle.unref();
  }
}

/** `extractFile` on the calling thread. Mis-cased imports go to this thread's own resolver. */
function extractHere(job: ExtractJob): ExtractOutcome {
  try {
    return { ok: true, result: extractFile(job.path, job.projectRoot, job.contextLines, job.chunkSplitThreshold, job.markdownHeadingDepth) };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

let shared: ParallelExtractor | null | undefined;

/**
 * The one pool of this process, or null where threads cannot help: a machine
 * with too few processors, or a run from the TypeScript sources, which a thread
 * cannot load.
 */
export function sharedExtractionPool(): ParallelExtractor | null {
  if (shared === undefined) {
    const workerUrl = new URL('./extract-worker.js', import.meta.url);
    // One processor is left for the calling thread, which writes meanwhile.
    const maxThreads = Math.min(MAX_THREADS, availableParallelism() - 1);
    shared = maxThreads >= 2 && existsSync(workerUrl) ? new ExtractionPool({ workerUrl, maxThreads, idleMs: IDLE_MS }) : null;
  }
  return shared;
}
