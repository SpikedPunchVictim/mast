import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedConfig } from '../store/config.js';
import { readIndexStamp } from '../store/index-stamp.js';
import { checkoutOf, linkedWorktreesOf } from '../store/worktree.js';
import { configForRoot } from './roots.js';
import type { ServedRoots } from './served-roots.js';
import type { Turns } from './turns.js';

/** A worktree git has not touched for this long is taken to be abandoned. A starting value, not measured. */
export const RECENT_USE_MS = 3 * 24 * 60 * 60 * 1_000;

/** How often to look for new worktrees: one directory listing, no git process and no walk. */
const LOOK_EVERY_MS = 30_000;

export interface WorktreePreparer {
  /** Looks now, and every {@link LOOK_EVERY_MS} until stopped. */
  start(): void;
  /** Prepares each worktree not prepared yet, one after another. Never rejects. */
  look(): Promise<void>;
  /** Starts no other worktree. Resolves once the one in progress is done. */
  stop(): Promise<void>;
}

export interface WorktreePreparerOptions {
  readonly homeConfig: ResolvedConfig;
  readonly others: ServedRoots;
  readonly turns: Turns;
  readonly onWarn: (message: string) => void;
}

/**
 * Indexes the worktrees of a repository before anyone asks about them (ADR 024,
 * T-17). The first question in a new one otherwise waits for its index, and on
 * a large repository gives up.
 */
export function createWorktreePreparer(options: WorktreePreparerOptions): WorktreePreparer {
  const { homeConfig, others, turns, onWarn } = options;
  const home = checkoutOf(homeConfig.resolved_project_root);
  // Only from the main checkout: with a server in each of 20 worktrees, each would prepare the other 19.
  const commonDir = home === null || home.isLinked ? null : home.commonDir;
  const seen = new Set<string>();
  let looking: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  /** False while there is nothing to copy: preparing it then would read every file. */
  const isWorthwhile = (config: ResolvedConfig): boolean =>
    existsSync(join(config.resolved_state_dir, 'graph.db')) || readIndexStamp(homeConfig.resolved_state_dir).kind === 'current';

  const prepareAll = async (dir: string): Promise<void> => {
    const recent = linkedWorktreesOf(dir)
      .filter((worktree) => Date.now() - worktree.lastUsedMs < RECENT_USE_MS)
      .sort((a, b) => b.lastUsedMs - a.lastUsedMs);
    for (const { root, createdMs } of recent) {
      const key = `${root} ${createdMs}`;
      if (seen.has(key)) continue;
      await turns.quiet();
      if (stopped) return;
      try {
        const config = configForRoot(homeConfig, root);
        if (!isWorthwhile(config)) continue;
        seen.add(key);
        await others.visit(config, (served) => served.prepare());
      } catch (err) {
        // Once: a question about it reports its own error, and tries again.
        seen.add(key);
        onWarn(`[mast] could not prepare the index of ${root}: ${String(err)}`);
      }
    }
  };

  const look = (): Promise<void> => {
    if (stopped || commonDir === null) return Promise.resolve();
    looking ??= prepareAll(commonDir)
      .catch((err: unknown) => { onWarn(`[mast] could not look for worktrees: ${String(err)}`); })
      .finally(() => { looking = null; });
    return looking;
  };

  return {
    look,
    start: () => {
      if (stopped || commonDir === null) return;
      void look();
      timer = setInterval(() => { void look(); }, LOOK_EVERY_MS);
      timer.unref();
    },
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await looking;
    },
  };
}
