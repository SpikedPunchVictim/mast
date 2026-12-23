import { existsSync } from 'node:fs';
import type { IndexReads } from '../store/index-stamp.js';
import type { ResolvedConfig } from '../store/config.js';
import type { CapturedTool } from './capture-server.js';

/** One checkout a server answers for. */
export interface ServedRoot {
  /** This checkout's tools, by name. */
  readonly tools: ReadonlyMap<string, CapturedTool>;
  /** Brings its index up to date first, where nothing watches it. False when it may still miss a change. */
  beforeQuery(reads?: IndexReads): Promise<boolean>;
  /** Brings its index up to date, links included, giving way to every question. */
  prepare(): Promise<void>;
  /** Ends its background work and closes its index. */
  close(): Promise<void>;
}

export interface ServedRoots {
  /** Runs `work` with the checkout `config` is for, opening it if need be. It stays open for as long as `work` runs. */
  use<T>(config: ResolvedConfig, work: (root: ServedRoot) => Promise<T>): Promise<T>;
  /** As `use`, for work no question asked for: it closes no other checkout, and this one afterwards unless a question used it. */
  visit(config: ResolvedConfig, work: (root: ServedRoot) => Promise<void>): Promise<void>;
  /** How many are open. */
  openCount(): number;
  closeAll(): Promise<void>;
}

/** Checkouts besides the server's own that stay open. One more closes the one asked about longest ago. */
export const MAX_OPEN_ROOTS = 8;

interface Entry {
  readonly root: Promise<ServedRoot>;
  readonly projectRoot: string;
  users: number;
  /** A question used it, so it stays open for the next one. */
  asked: boolean;
}

export function createServedRoots(
  open: (config: ResolvedConfig) => Promise<ServedRoot>,
  maxOpen: number = MAX_OPEN_ROOTS,
): ServedRoots {
  // A Map keeps insertion order, and an entry is put back at the end when used.
  const entries = new Map<string, Entry>();

  /** Those still finishing what they were doing, which no other question waits for. */
  const closing = new Map<string, Promise<void>>();

  const closeEntry = (key: string, entry: Entry): void => {
    entries.delete(key);
    const closed = entry.root
      // One that never opened has nothing to close, and its question was told why.
      .then((root) => root.close(), () => undefined)
      .catch((err: unknown) => { process.stderr.write(`[mast] could not close the index of ${key}: ${String(err)}\n`); })
      .finally(() => { closing.delete(key); });
    closing.set(key, closed);
  };

  /** Closes what is gone from disk or was only visited, then the least recently used beyond the limit. Never one in use. */
  const closeIdle = (): void => {
    const idle = [...entries].filter(([, entry]) => entry.users === 0);
    const isDone = (entry: Entry): boolean => !entry.asked || !existsSync(entry.projectRoot);
    const gone = idle.filter(([, entry]) => isDone(entry));
    const kept = idle.filter(([, entry]) => !isDone(entry));
    const asked = [...entries.values()].filter((entry) => entry.asked).length;
    const excess = Math.max(0, asked - gone.filter(([, entry]) => entry.asked).length - maxOpen);
    for (const [key, entry] of [...gone, ...kept.slice(0, excess)]) closeEntry(key, entry);
  };

  const run = async <T>(config: ResolvedConfig, asked: boolean, work: (root: ServedRoot) => Promise<T>): Promise<T> => {
    const key = config.resolved_project_root;
    const entry = entries.get(key) ?? { root: (closing.get(key) ?? Promise.resolve()).then(() => open(config)), projectRoot: key, users: 0, asked };
    entry.asked ||= asked;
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
      closeIdle();
    }
  };

  return {
    use: (config, work) => run(config, true, work),
    visit: (config, work) => run(config, false, work),
    openCount: () => entries.size,
    closeAll: async () => {
      for (const [key, entry] of [...entries]) closeEntry(key, entry);
      await Promise.all(closing.values());
    },
  };
}
