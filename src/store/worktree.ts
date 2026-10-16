import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { UserError } from '../user-error.js';
import type { ResolvedConfig } from './config.js';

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

/**
 * True when `config` resolved a state directory outside the checkout it is for,
 * and that checkout is a linked worktree (D279).
 *
 * A worktree writes only its own index. A state directory outside it — an
 * absolute path from `--state-dir`, `MAST_STATE_DIR`, or a committed
 * `mast.config.json` shared by every worktree — points the worktree's writes at
 * another checkout's index, and nothing downstream can tell: `root_mismatch`
 * counts content, and a worktree shares almost every file with its main
 * checkout, so most paths match. Measured before this guard existed: the main
 * checkout was left answering `[]` over a file that was on disk, carrying no
 * signal in the response at all.
 *
 * Both sides are canonicalised first. `/tmp` is a symlink to `/private/tmp` on
 * macOS, so a state directory spelled through it would otherwise read as outside
 * the worktree it is inside, and a legitimate write would be refused.
 */
export function isStateDirOutsideWorktree(config: ResolvedConfig): boolean {
  if (!isLinkedWorktree(config.resolved_project_root)) return false;
  const rel = relative(canonical(config.resolved_project_root), canonical(config.resolved_state_dir));
  return rel !== '' && (rel.startsWith('..') || isAbsolute(rel));
}

/**
 * `realpath` of the nearest ancestor that exists, with the segments below it
 * appended unchanged.
 *
 * A state directory usually does not exist yet — it is created by the run being
 * guarded — and plain `realpathSync` fails on it. Falling back to `resolve` there
 * is not enough: `/var` and `/tmp` are symlinks on macOS, so the *root* would come
 * back canonicalised and the state directory not, and a directory inside the
 * worktree would read as outside it. Measured while writing this: that fallback
 * refused a worktree's own default `.mast`.
 */
function canonical(path: string): string {
  const absolute = resolve(path);
  const missing: string[] = [];
  for (let head = absolute; ; head = dirname(head)) {
    try {
      const real = realpathSync(head);
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    } catch {
      // Nothing on this path exists, not even its root: leave it as written.
      if (dirname(head) === head) return absolute;
      missing.push(basename(head));
    }
  }
}

/**
 * Why this config's state directory may not be written from here, as one
 * sentence. The throw and the warning in `mcp/staleness.ts` both read it, so the
 * two cannot explain the same condition differently.
 */
export function stateDirOutsideWorktreeMessage(config: ResolvedConfig): string {
  return (
    `this is a git worktree at ${config.resolved_project_root}, and its state directory resolved to ` +
    `${config.resolved_state_dir}, which is outside it. A worktree writes only its own index: writing ` +
    `this one would put the worktree's files into another checkout's index, and nothing mast reports ` +
    `can tell the two apart afterwards (D279). The directory came from ${config.state_dir_source}. ` +
    `Point it inside the worktree, or leave that source unset.`
  );
}

/**
 * Thrown by a write from a linked worktree whose state directory resolved outside
 * that worktree (D279). Reads are not refused: the damage is the write, and a
 * server that refuses to start leaves its session with no mast tools at all —
 * the outcome ADR 021 rejected for the reader-only server.
 */
export class StateDirOutsideWorktreeError extends UserError {
  constructor(config: ResolvedConfig) {
    super(stateDirOutsideWorktreeMessage(config));
    this.name = 'StateDirOutsideWorktreeError';
  }
}
