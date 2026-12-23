import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { UserError } from '../user-error.js';
import type { ResolvedConfig } from './config.js';
import { canonicalPath } from './paths.js';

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
  return linkedWorktreeRoot(directory) !== null;
}

/** The root of the linked worktree `directory` is in, or null when it is in none. */
function linkedWorktreeRoot(directory: string): string | null {
  const checkout = checkoutOf(directory);
  return checkout?.isLinked === true ? checkout.root : null;
}

/**
 * Where `directory`, which is in a linked worktree, is in the main checkout. Null
 * when it is in no linked worktree, or the repository is bare and has no main
 * checkout. The path need not exist: the main checkout may be on a branch
 * without it.
 */
export function mainCheckoutPathOf(directory: string): string | null {
  const worktree = checkoutOf(directory);
  if (worktree === null || !worktree.isLinked || basename(worktree.commonDir) !== '.git') return null;
  return join(dirname(worktree.commonDir), relative(worktree.root, resolve(directory)));
}

export interface Checkout {
  /** The directory `.git` is in. */
  readonly root: string;
  /** The repository's own git directory, which all its worktrees share. */
  readonly commonDir: string;
  /** Made by `git worktree add`. */
  readonly isLinked: boolean;
}

/** The checkout `directory` is in, or null when it is in no repository. */
export function checkoutOf(directory: string): Checkout | null {
  const dotGit = nearestDotGit(resolve(directory));
  if (dotGit === null) return null;
  const root = dirname(dotGit);
  if (!statSync(dotGit).isFile()) return { root, commonDir: dotGit, isLinked: false };
  const gitdir = GITDIR_LINE.exec(readFileSync(dotGit, 'utf-8'))?.[1];
  if (gitdir === undefined) return null;
  // git writes the gitdir absolute, but it may be relative to the checkout.
  const absoluteGitdir = resolve(dirname(dotGit), gitdir);
  const commondir = join(absoluteGitdir, 'commondir');
  if (!existsSync(commondir)) return { root, commonDir: absoluteGitdir, isLinked: false };
  return { root, commonDir: resolve(absoluteGitdir, readFileSync(commondir, 'utf-8').trim()), isLinked: true };
}

export interface LinkedWorktree {
  readonly root: string;
  /** When git last wrote its index, HEAD or HEAD's log. */
  readonly lastUsedMs: number;
  /** Tells apart two made at the same path, one after the other. */
  readonly createdMs: number;
}

/** The worktrees git has on record in `commonDir` whose directory is still there. */
export function linkedWorktreesOf(commonDir: string): LinkedWorktree[] {
  const records = join(commonDir, 'worktrees');
  if (!existsSync(records)) return [];
  return readdirSync(records).flatMap((name) => {
    const record = join(records, name);
    const gitdir = join(record, 'gitdir');
    if (!existsSync(gitdir)) return [];
    // Absolute, or relative to the record.
    const root = dirname(resolve(record, readFileSync(gitdir, 'utf-8').trim()));
    if (!existsSync(join(root, '.git'))) return [];
    const times = ['HEAD', 'index', join('logs', 'HEAD')].map((file) => statSync(join(record, file), { throwIfNoEntry: false })?.mtimeMs ?? 0);
    return [{ root, lastUsedMs: Math.max(...times), createdMs: statSync(record).birthtimeMs }];
  });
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
  const worktreeRoot = linkedWorktreeRoot(config.resolved_project_root);
  if (worktreeRoot === null) return false;
  const rel = relative(canonicalPath(worktreeRoot), canonicalPath(config.resolved_state_dir));
  // `..` exactly, or `..` followed by a separator — not any name that merely
  // starts with two dots. `relative` answers `..cache/.mast` for a directory
  // named `..cache` inside the worktree, and the prefix test refused it.
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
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
