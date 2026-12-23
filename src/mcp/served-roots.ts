import { existsSync } from 'node:fs';
import type { ResolvedConfig } from '../store/config.js';
import type { CapturedTool } from './capture-server.js';

/** One checkout a server answers for. */
export interface ServedRoot {
  /** This checkout's tools, by name. */
  readonly tools: ReadonlyMap<string, CapturedTool>;
  /** Brings its index up to date first, where nothing watches it. False when it may still miss a change. */
  beforeQuery(): Promise<boolean>;
  /** Ends its background work and closes its index. */
  close(): Promise<void>;
}

export interface ServedRoots {
  /** Runs `work` with the checkout `config` is for, opening it if need be. It stays open for as long as `work` runs. */
  use<T>(config: ResolvedConfig, work: (root: ServedRoot) => Promise<T>): Promise<T>;
  closeAll(): Promise<void>;
}

/** Checkouts besides the server's own that stay open. One more closes the one asked about longest ago. */
export const MAX_OPEN_ROOTS = 8;

interface Entry {
  readonly root: Promise<ServedRoot>;
  readonly projectRoot: string;
  users: number;
}

export function createServedRoots(
  open: (config: ResolvedConfig) => Promise<ServedRoot>,
  maxOpen: number = MAX_OPEN_ROOTS,
): ServedRoots {
  // A Map keeps insertion order, and an entry is put back at the end when used.
  const entries = new Map<string, Entry>();

  const closeEntry = async (key: string, entry: Entry): Promise<void> => {
    entries.delete(key);
    await entry.root.then((root) => root.close(), () => undefined);
  };

  /** Closes what is gone from disk, then the least recently used beyond the limit. Never one in use. */
  const closeIdle = async (): Promise<void> => {
    const idle = [...entries].filter(([, entry]) => entry.users === 0);
    const gone = idle.filter(([, entry]) => !existsSync(entry.projectRoot));
    const kept = idle.filter(([, entry]) => existsSync(entry.projectRoot));
    const excess = Math.max(0, entries.size - gone.length - maxOpen);
    await Promise.all([...gone, ...kept.slice(0, excess)].map(([key, entry]) => closeEntry(key, entry)));
  };

  return {
    use: async (config, work) => {
      const key = config.resolved_project_root;
      const entry = entries.get(key) ?? { root: open(config), projectRoot: key, users: 0 };
      entries.delete(key);
      entries.set(key, entry);
      entry.users++;
      try {
        return await work(await entry.root);
      } catch (err) {
        // One that failed to open is tried again by the next question.
        await entry.root.catch(() => { if (entries.get(key) === entry) entries.delete(key); });
        throw err;
      } finally {
        entry.users--;
        await closeIdle();
      }
    },
    closeAll: async () => {
      await Promise.all([...entries].map(([key, entry]) => closeEntry(key, entry)));
    },
  };
}
