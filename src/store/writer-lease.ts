import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { z } from 'zod';
import { STALE_MS } from './lock.js';

/**
 * The writer lease of ADR 021: at most one `mast serve` per state directory
 * writes in the background (startup reindex and file watcher). Every server
 * still answers reads, and any server may run an explicit `mast_reindex`,
 * because the `structure` lock already serialises that.
 */
export interface WriterLease {
  /** Resolves true if this process now holds the lease (or already did); false if another process holds it. Never throws for "held elsewhere". */
  tryAcquire(): Promise<boolean>;
  /** Releases if held; idempotent. */
  release(): Promise<void>;
  /**
   * Registers a callback fired once if the lease is taken away while held.
   * The callback must not throw: it runs from proper-lockfile's timer, where
   * no caller is on the stack (see `LockCompromisedError` in `lock.ts`).
   */
  onLost(callback: () => void): void;
}

/** What identifies a writer in `writer.json`, beyond its pid. */
export interface WriterIdentity {
  /** The package version of the running binary. */
  readonly mast_version: string;
  /** `CURRENT_SCHEMA_VERSION` of the running binary. */
  readonly schema_version: string;
}

/** The contents of `<state dir>/writer.json`, written by the holder of the lease. */
export interface WriterRecord extends WriterIdentity {
  readonly pid: number;
  /** ISO-8601 time the lease was taken. */
  readonly started_at: string;
}

export interface FileWriterLeaseOptions {
  readonly stateDir: string;
  readonly identity: WriterIdentity;
  /**
   * Staleness window, default {@link STALE_MS}. Injection seam for tests,
   * which need a window the library accepts (it floors `stale` at 2000 ms);
   * production never sets it.
   */
  readonly staleMs?: number;
}

/** Name of the record file beside `graph.db`. */
export const WRITER_RECORD_FILE = 'writer.json';

/** The lock target. The library's lock directory is `<marker>.lock`. */
const WRITER_MARKER = 'writer';

const WriterRecordSchema = z.object({
  pid: z.number().int(),
  started_at: z.string(),
  mast_version: z.string(),
  schema_version: z.string(),
});

/**
 * Reads `writer.json` for `mast_status`. Returns null when no server holds the
 * lease, or when the file is absent, unreadable, not JSON, or not a record:
 * status must answer whatever is on disk, and a half-written or foreign file is
 * "no writer we can describe", not an error.
 */
export function readWriterRecord(stateDir: string): WriterRecord | null {
  // The record outlives a writer that is killed, or ended by SIGTERM (lock.ts's
  // handler exits before the lease is released), so it is believed only while
  // the lock is held and fresh: the same test a server applies before taking it.
  if (!isLeaseHeld(stateDir)) return null;
  let raw: string;
  try {
    raw = readFileSync(join(stateDir, WRITER_RECORD_FILE), 'utf-8');
  } catch {
    // Absent is the normal case when no server is writing.
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = WriterRecordSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

function isLeaseHeld(stateDir: string): boolean {
  try {
    return lockfile.checkSync(join(stateDir, WRITER_MARKER), { stale: STALE_MS });
  } catch {
    // `checkSync` throws when the marker itself is absent: no server ever took the lease here.
    return false;
  }
}

/** proper-lockfile reports "held by someone else" as `ELOCKED`; anything else is a real failure. */
function isHeldElsewhere(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 'ELOCKED';
}

class FileWriterLease implements WriterLease {
  private readonly stateDir: string;
  private readonly identity: WriterIdentity;
  private readonly staleMs: number;
  private readonly lockTarget: string;
  private readonly lostCallbacks: Array<() => void> = [];
  /** Set while this process holds the library lock; cleared when it is released or lost. */
  private releaseLock: (() => Promise<void>) | null = null;

  constructor(options: FileWriterLeaseOptions) {
    this.stateDir = options.stateDir;
    this.identity = options.identity;
    this.staleMs = options.staleMs ?? STALE_MS;
    this.lockTarget = join(options.stateDir, WRITER_MARKER);
    // proper-lockfile needs its target to exist. Same marker creation as
    // `initLockMarkers`; done here so a lease works on a directory `mast init`
    // never saw.
    mkdirSync(this.stateDir, { recursive: true });
    writeFileSync(this.lockTarget, '', { flag: 'a' });
  }

  async tryAcquire(): Promise<boolean> {
    if (this.releaseLock !== null) return true;
    let releaseLock: () => Promise<void>;
    try {
      releaseLock = await lockfile.lock(this.lockTarget, {
        stale: this.staleMs,
        // No retries here: the caller polls on its own interval (ADR 021 decision 3),
        // so a failed attempt answers at once instead of blocking the caller.
        retries: 0,
        // Records the loss and nothing more. The library calls this from a timer
        // with no caller on the stack, so throwing here would crash the process.
        onCompromised: () => { this.handleCompromised(); },
      });
    } catch (err) {
      if (isHeldElsewhere(err)) return false;
      throw err;
    }
    this.releaseLock = releaseLock;
    try {
      this.writeRecord();
    } catch (err) {
      // writer.json is how the writer is visible. Without it the holder is not
      // the writer ADR 021 describes, so the lease is given back rather than kept
      // half-announced.
      this.releaseLock = null;
      await releaseLock();
      throw err;
    }
    return true;
  }

  async release(): Promise<void> {
    const releaseLock = this.releaseLock;
    if (releaseLock === null) return;
    this.releaseLock = null;
    // The record goes before the lock. Once the lock is released another server
    // may take it and write its own record, which this call must not delete.
    this.removeRecord();
    await releaseLock();
  }

  onLost(callback: () => void): void {
    this.lostCallbacks.push(callback);
  }

  private writeRecord(): void {
    const record: WriterRecord = {
      pid: process.pid,
      started_at: new Date().toISOString(),
      ...this.identity,
    };
    writeFileSync(this.recordPath(), JSON.stringify(record));
  }

  private removeRecord(): void {
    try {
      rmSync(this.recordPath(), { force: true });
    } catch {
      // Best effort, and deliberately not fatal: quitting is never blocked
      // (ADR 021 decision 5). A record left behind names a pid that is no longer
      // the writer, and `is_this_server` shows that.
    }
  }

  private recordPath(): string {
    return join(this.stateDir, WRITER_RECORD_FILE);
  }

  private handleCompromised(): void {
    // The library has already dropped the lock, so there is nothing to release.
    // The record stays: whoever took the lock has written, or will write, its own.
    this.releaseLock = null;
    for (const callback of this.lostCallbacks) {
      try {
        callback();
      } catch (err) {
        // A callback that throws must not reach the library's timer. Reported
        // here, not swallowed.
        process.stderr.write(`[mast] writer lease: onLost callback failed: ${String(err)}\n`);
      }
    }
  }
}

/**
 * The file-backed writer lease (ADR 021, decision 1): a proper-lockfile lock on
 * `<stateDir>/writer`, with the same library and staleness window as the
 * `structure` lock.
 */
export function createFileWriterLease(options: FileWriterLeaseOptions): WriterLease {
  return new FileWriterLease(options);
}
