import { statSync } from 'node:fs';
import { join } from 'node:path';

const identity = (stateDir: string): string | null => {
  const stat = statSync(join(stateDir, 'graph.db'), { throwIfNoEntry: false });
  return stat === undefined ? null : `${stat.dev}:${stat.ino}`;
};

/**
 * Whether the `graph.db` just opened is still the one at its path. A connection outlives
 * the file it was opened on: with the state directory removed, or a worktree made again at
 * the same path, it goes on answering from the old one (D350). The inode cannot be given
 * to the new file while the connection holds the old one open.
 */
export function watchIndexFile(stateDir: string): () => boolean {
  const opened = identity(stateDir);
  return () => opened !== null && identity(stateDir) === opened;
}
