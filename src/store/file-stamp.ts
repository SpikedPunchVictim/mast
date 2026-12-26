import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

/** What `stat` says about a file, in the units the `files` table stores. */
export interface DiskStamp {
  /** Unix seconds. */
  readonly mtime: number;
  /** Unix seconds. Unlike mtime, no program can set it back. */
  readonly ctime: number;
  readonly size: number;
}

/** What the index recorded about a file when it read it. Null: not known. */
export interface StoredStamp {
  readonly mtime: number;
  readonly ctime: number | null;
  readonly size: number | null;
  readonly content_hash: string | null;
}

/**
 * How recent a ctime may be and still tell two edits apart. A file system
 * stamps in ticks (up to 10 ms on Linux), so an edit made in the same tick as
 * the read that indexed the file leaves its ctime as it was. Git has the same
 * rule for the same reason ("racily clean").
 */
const CTIME_SETTLES_MS = 50;

/** @throws the `stat` error when the file cannot be read. */
export function readDiskStamp(absPath: string): DiskStamp {
  const stat = statSync(absPath);
  return { mtime: stat.mtimeMs / 1_000, ctime: stat.ctimeMs / 1_000, size: stat.size };
}

/**
 * The ctime to store for a file about to be read: null when it is too recent to
 * trust, which makes the next check compare the content.
 */
export function ctimeToStore(stamp: DiskStamp, nowMs: number = Date.now()): number | null {
  return nowMs - stamp.ctime * 1_000 < CTIME_SETTLES_MS ? null : stamp.ctime;
}

/** Git's blob id for these bytes, so it can be compared with one git reports. */
export function gitBlobHash(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/** Whether the file holds the bytes the index read. False when that is not known, or it cannot be read. */
export function hasStoredContent(absPath: string, stored: StoredStamp): boolean {
  if (stored.content_hash === null) return false;
  try {
    return gitBlobHash(readFileSync(absPath)) === stored.content_hash;
  } catch {
    return false;
  }
}

/** Whether nothing `stat` reports has moved since the file was indexed. */
export function sameStamp(disk: DiskStamp, stored: StoredStamp): boolean {
  return disk.mtime === stored.mtime && disk.size === stored.size && disk.ctime === stored.ctime;
}

/**
 * Whether a file is to be called changed since it was indexed.
 *
 * A different mtime or size is a change, as it always was. A ctime that moved
 * alone is what an edit with its mtime put back looks like, and also what
 * `chmod`, a rename or a hard link does, so the content decides.
 */
export function hasChanged(absPath: string, disk: DiskStamp, stored: StoredStamp): boolean {
  if (disk.mtime !== stored.mtime) return true;
  if (stored.size !== null && disk.size !== stored.size) return true;
  if (disk.ctime === stored.ctime) return false;
  // A row that has no hash was written by another version, which is reported on its own.
  return stored.content_hash !== null && !hasStoredContent(absPath, stored);
}
