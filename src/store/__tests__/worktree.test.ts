// Linked-worktree detection (M7): a server started in a `git worktree add`
// checkout runs without a file watcher. The layouts below are the ones git
// writes, checked against a real `git worktree add` on 2026-10-14: the
// worktree's `.git` is a file naming its gitdir, and that gitdir has a
// `commondir` file. A submodule's `.git` is also a file, but its gitdir has none.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  checkoutOf,
  isStateDirOutsideWorktree,
  StateDirOutsideWorktreeError,
  stateDirOutsideWorktreeMessage,
} from '../worktree.js';
import { resolveConfig } from '../config.js';

const isLinked = (directory: string): boolean | undefined => checkoutOf(directory)?.isLinked;

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A main repository at `<dir>/main` and a checkout at `<dir>/wt` whose `.git` file names `gitdir`. */
function layout(options: { readonly gitdirHasCommondir: boolean; readonly absolute: boolean }): string {
  dir = mkdtempSync(join(tmpdir(), 'mast-worktree-'));
  const gitdir = join(dir, 'main', '.git', 'worktrees', 'wt');
  mkdirSync(gitdir, { recursive: true });
  if (options.gitdirHasCommondir) writeFileSync(join(gitdir, 'commondir'), '../..\n');
  mkdirSync(join(dir, 'wt', 'src'), { recursive: true });
  const named = options.absolute ? gitdir : join('..', 'main', '.git', 'worktrees', 'wt');
  writeFileSync(join(dir, 'wt', '.git'), `gitdir: ${named}\n`);
  return join(dir, 'wt');
}

describe('checkoutOf', () => {
  it('is linked for a checkout made by git worktree add', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });

    expect(isLinked(root)).toBe(true);
  });

  it('is linked for a directory inside such a checkout', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });

    expect(isLinked(join(root, 'src'))).toBe(true);
  });

  it('resolves a relative gitdir against the checkout, not the working directory', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: false });

    expect(isLinked(root)).toBe(true);
  });

  it('is not linked for a submodule, whose gitdir has no commondir', () => {
    const root = layout({ gitdirHasCommondir: false, absolute: true });

    expect(isLinked(root)).toBe(false);
  });

  it('is not linked for a main checkout, whose .git is a directory', () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-worktree-'));
    mkdirSync(join(dir, '.git'));

    expect(isLinked(dir)).toBe(false);
  });

  it('is null outside any repository', () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-worktree-'));

    expect(checkoutOf(dir)).toBeNull();
  });
});

// D279. A worktree writes only its own index. A state directory outside it — an
// absolute path from the flag, the environment variable, or a committed
// `mast.config.json` shared by every worktree — points its writes at another
// checkout's index, and the outcome is this package's severity zero: measured,
// the main checkout answered `[]` over a file that was on disk, carrying no
// signal in the response. Nothing downstream could tell, because `root_mismatch`
// counts content and a worktree shares almost every file with its main checkout.
describe('a state directory outside the worktree (D279)', () => {
  it('is refused, and the refusal names the layer that supplied the path', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });
    const elsewhere = join(dir as string, 'main', '.mast');
    const config = resolveConfig({ projectRoot: root, stateDirOverride: elsewhere });

    const error = new StateDirOutsideWorktreeError(config);

    expect(isStateDirOutsideWorktree(config)).toBe(true);
    expect(error).toBeInstanceOf(StateDirOutsideWorktreeError);
    expect(error.message).toContain('--state-dir');
    expect(error.message).toContain(root);
    expect(error.message).toContain(elsewhere);
  });

  it('is refused when the environment variable supplied it', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });
    vi.stubEnv('MAST_STATE_DIR', join(dir as string, 'main', '.mast'));
    try {
      const config = resolveConfig({ projectRoot: root });

      expect(isStateDirOutsideWorktree(config)).toBe(true);
      expect(stateDirOutsideWorktreeMessage(config)).toContain('MAST_STATE_DIR');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('is refused when the config file supplied it, which is the shared case', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });
    writeFileSync(join(root, 'mast.config.json'), JSON.stringify({ state_dir: join(dir as string, 'main', '.mast') }));

    const config = resolveConfig({ projectRoot: root });

    expect(isStateDirOutsideWorktree(config)).toBe(true);
    expect(stateDirOutsideWorktreeMessage(config)).toContain('mast.config.json');
  });

  it("is allowed when the directory is the worktree's own", () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });

    const config = resolveConfig({ projectRoot: root });

    expect(config.resolved_state_dir).toBe(join(root, '.mast'));
    expect(isStateDirOutsideWorktree(config)).toBe(false);
  });

  // D292. The containment test was `rel.startsWith('..')`, which also matches a
  // directory named `..cache` inside the worktree — a legitimate state directory
  // refused. And `rel` was taken against the project root mast was pointed at, so a
  // command run in a subdirectory was refused though its directory was inside the
  // worktree it belongs to.
  it('is allowed for a directory inside the worktree whose name begins with two dots (D292)', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });
    const config = resolveConfig({ projectRoot: root, stateDirOverride: join(root, '..cache', '.mast') });

    expect(isStateDirOutsideWorktree(config)).toBe(false);
  });

  it('is judged against the worktree root, not the directory mast was pointed at (D292)', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });
    const nested = join(root, 'packages', 'a');
    mkdirSync(join(nested, 'src'), { recursive: true });
    const config = resolveConfig({ projectRoot: nested, stateDirOverride: join(root, '.mast') });

    expect(isStateDirOutsideWorktree(config)).toBe(false);
  });

  it('is still refused one level above the worktree root (D292)', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });
    const config = resolveConfig({ projectRoot: root, stateDirOverride: join(root, '..', '.mast') });

    expect(isStateDirOutsideWorktree(config)).toBe(true);
  });

  it('is allowed in a main checkout, where the rule does not apply', () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-worktree-'));
    mkdirSync(join(dir, '.git'));

    const config = resolveConfig({ projectRoot: dir, stateDirOverride: join(dir, 'elsewhere', '.mast') });

    expect(isStateDirOutsideWorktree(config)).toBe(false);
  });
});
