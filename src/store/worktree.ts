import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const GITDIR_LINE = /^gitdir:\s*(.+?)\s*$/m;

/**
 * Whether `directory` is inside a checkout made by `git worktree add` (M7: such
 * a checkout is served without a file watcher).
 *
 * Read from the files git writes rather than by running git: the nearest `.git`
 * above `directory` is a file naming the checkout's gitdir, and a worktree's
 * gitdir holds a `commondir` file. A submodule's `.git` is a file too, but its
 * gitdir has no `commondir`, so a submodule is not taken for a worktree. A main
 * checkout, whose `.git` is a directory, and a directory in no repository are
 * both false.
 */
export function isLinkedWorktree(directory: string): boolean {
  const dotGit = nearestDotGit(resolve(directory));
  if (dotGit === null || !statSync(dotGit).isFile()) return false;
  const gitdir = GITDIR_LINE.exec(readFileSync(dotGit, 'utf-8'))?.[1];
  if (gitdir === undefined) return false;
  // git writes the gitdir absolute, but it may be relative to the checkout.
  return existsSync(join(resolve(dirname(dotGit), gitdir), 'commondir'));
}

function nearestDotGit(start: string): string | null {
  for (let current = start; ; current = dirname(current)) {
    const candidate = join(current, '.git');
    if (existsSync(candidate)) return candidate;
    if (dirname(current) === current) return null;
  }
}
