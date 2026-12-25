import { createHash } from 'node:crypto';
import type { Db } from '../graph/db.js';
import type { ReResolveRecords } from './edge-repair.js';

/**
 * What linking needs of files that are read again and again without having
 * changed (ADR 024, T-20). Every edit makes a run resolve again the files that
 * re-export from the edited one, whatever its budget; on VS Code 35 of them
 * took 5.7 s to parse on one thread, one alone 1.5 s.
 *
 * A record says where each import points, which depends on what other files
 * there are. So it holds only until a file is added or deleted: `clear` then,
 * and call `clearIfFilesDiffer` before a `get`, since another process can index
 * a new file first, and this one then never sees it as added (D337).
 */
export interface KeptRecords {
  /** Goes up with every `clear`. A read begun before one must not be `put` after it. */
  readonly generation: number;
  /** The records read from `path` when its content had `contentHash`, or undefined. */
  get(path: string, contentHash: string): ReResolveRecords | undefined;
  /** @param size bytes of the file, which its records grow with. */
  put(path: string, contentHash: string, size: number, records: ReResolveRecords): void;
  clear(): void;
  /** Clears when `db` holds other files than at the last call. */
  clearIfFilesDiffer(db: Db): Promise<void>;
}

/** @param maxBytes the size the files kept may have together. The longest unused go first. */
export function createKeptRecords(maxBytes: number): KeptRecords {
  // In the order last used: a Map iterates in the order of insertion.
  const kept = new Map<string, { readonly contentHash: string; readonly size: number; readonly records: ReResolveRecords }>();
  let bytes = 0;
  let generation = 0;
  let files: string | undefined;

  const drop = (path: string): void => {
    bytes -= kept.get(path)?.size ?? 0;
    kept.delete(path);
  };

  const clear = (): void => {
    kept.clear();
    bytes = 0;
    generation++;
  };

  return {
    get generation() { return generation; },
    get: (path, contentHash) => {
      const entry = kept.get(path);
      if (entry?.contentHash !== contentHash) return undefined;
      kept.delete(path);
      kept.set(path, entry);
      return entry.records;
    },
    put: (path, contentHash, size, { edges, starReExports, imports }) => {
      drop(path);
      if (size > maxBytes) return;
      // Named one by one: a whole parse result also holds the file's text and chunks.
      kept.set(path, { contentHash, size, records: { edges, starReExports, imports, contentHash } });
      bytes += size;
      for (const oldest of kept.keys()) {
        if (bytes <= maxBytes) break;
        drop(oldest);
      }
    },
    clear,
    clearIfFilesDiffer: async (db) => {
      const hash = createHash('sha1');
      for (const { path } of await db.selectFrom('files').select('path').orderBy('path').execute()) hash.update(path).update('\n');
      const now = hash.digest('hex');
      if (files !== now) clear();
      files = now;
    },
  };
}
