// Linked-worktree detection (M7): a server started in a `git worktree add`
// checkout runs without a file watcher. The layouts below are the ones git
// writes, checked against a real `git worktree add` on 2026-10-14: the
// worktree's `.git` is a file naming its gitdir, and that gitdir has a
// `commondir` file. A submodule's `.git` is also a file, but its gitdir has none.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { isLinkedWorktree } from '../worktree.js';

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

describe('isLinkedWorktree', () => {
  it('is true for a checkout made by git worktree add', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });

    expect(isLinkedWorktree(root)).toBe(true);
  });

  it('is true for a directory inside such a checkout', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: true });

    expect(isLinkedWorktree(join(root, 'src'))).toBe(true);
  });

  it('resolves a relative gitdir against the checkout, not the working directory', () => {
    const root = layout({ gitdirHasCommondir: true, absolute: false });

    expect(isLinkedWorktree(root)).toBe(true);
  });

  it('is false for a submodule, whose gitdir has no commondir', () => {
    const root = layout({ gitdirHasCommondir: false, absolute: true });

    expect(isLinkedWorktree(root)).toBe(false);
  });

  it('is false for a main checkout, whose .git is a directory', () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-worktree-'));
    mkdirSync(join(dir, '.git'));

    expect(isLinkedWorktree(dir)).toBe(false);
  });

  it('is false outside any repository', () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-worktree-'));

    expect(isLinkedWorktree(dir)).toBe(false);
  });
});
