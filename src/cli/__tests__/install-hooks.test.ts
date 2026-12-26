// D338. `mast install-hooks` wrote over a hook that was already there, with no
// word and no copy; crashed in a linked worktree, where `.git` is a file; and
// under `core.hooksPath` reported success for a directory git does not read.

import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installHooks } from '../install-hooks.js';

let base: string;
let repo: string;
let out: string[];
let err: string[];

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf-8', env, stdio: 'pipe' }).trim();
const install = (root: string): number => installHooks(root, { out: (line) => out.push(line), err: (line) => err.push(line) });

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'mast-hooks-')));
  repo = join(base, 'repo');
  mkdirSync(repo);
  out = [];
  err = [];
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'a@example.com');
  git(repo, 'config', 'user.name', 'a');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'one');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

/** Puts a hook in place, executable unless told otherwise. */
function putHook(path: string, text: string, mode = 0o755): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
}

/** A `mast` on the PATH that writes down how it was called. Returns the file it writes. */
function stubMast(exitCode = 0): string {
  const bin = join(base, 'bin');
  const log = join(base, 'calls.txt');
  mkdirSync(bin, { recursive: true });
  putHook(join(bin, 'mast'), `#!/bin/sh\necho "$@" >> "${log}"\nexit ${String(exitCode)}\n`);
  vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
  return log;
}
const gitWithPath = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf-8', env: { ...env, PATH: process.env['PATH'] }, stdio: 'pipe' });

describe('mast install-hooks', () => {
  it('keeps every byte of a hook that is not UTF-8 (D355)', () => {
    const path = join(repo, '.git/hooks/post-commit');
    const theirs = Buffer.from('# caf\xe9\necho theirs\n', 'latin1');
    putHook(path, '');
    writeFileSync(path, Buffer.concat([Buffer.from('#!/bin/sh\n'), theirs]));

    install(repo);

    expect(readFileSync(path).includes(theirs)).toBe(true);
  });

  it('installs hooks that git runs, for the checkout they fire in', () => {
    const log = stubMast();

    expect(install(repo)).toBe(0);
    gitWithPath(repo, 'commit', '-q', '--allow-empty', '-m', 'two');

    expect(readFileSync(log, 'utf-8').trim()).toBe(`index ${repo} --incremental`);
  });

  it('keeps a hook that is already there, and git runs both', () => {
    const log = stubMast();
    const path = join(repo, '.git', 'hooks', 'post-commit');
    putHook(path, `#!/bin/sh\necho mine > "${join(base, 'mine.txt')}"\nexit 0\n`);

    expect(install(repo)).toBe(0);
    gitWithPath(repo, 'commit', '-q', '--allow-empty', '-m', 'two');

    expect(existsSync(join(base, 'mine.txt'))).toBe(true);
    expect(readFileSync(log, 'utf-8')).toContain('--incremental');
  });

  it('does not stop the rest of a hook when mast fails', () => {
    stubMast(3);
    const path = join(repo, '.git', 'hooks', 'post-commit');
    putHook(path, `#!/bin/sh -e\necho mine > "${join(base, 'mine.txt')}"\n`);

    install(repo);
    gitWithPath(repo, 'commit', '-q', '--allow-empty', '-m', 'two');

    expect(existsSync(join(base, 'mine.txt'))).toBe(true);
  });

  it('changes nothing the second time', () => {
    const path = join(repo, '.git', 'hooks', 'post-commit');
    putHook(path, '#!/bin/sh\necho mine\n');
    install(repo);
    const once = readFileSync(path, 'utf-8');

    expect(install(repo)).toBe(0);

    expect(readFileSync(path, 'utf-8')).toBe(once);
  });

  it('replaces the hook an earlier mast wrote', () => {
    const path = join(repo, '.git', 'hooks', 'post-commit');
    putHook(path, '#!/bin/sh\nmast index --incremental\n');

    install(repo);

    expect(readFileSync(path, 'utf-8').match(/index .*--incremental/g)).toHaveLength(1);
  });

  it.each([
    ['is not a shell script', '#!/usr/bin/env node\nconsole.log(1)\n', 0o755],
    ['is switched off', '#!/bin/sh\necho mine\n', 0o644],
    ['has half of the block', '#!/bin/sh\n# >>> mast >>>\necho mine\n', 0o755],
  ])('leaves a hook alone that %s, and says so', (_why, text, mode) => {
    const path = join(repo, '.git', 'hooks', 'post-commit');
    putHook(path, text, mode);

    expect(install(repo)).toBe(1);

    expect(readFileSync(path, 'utf-8')).toBe(text);
    expect(statSync(path).mode & 0o777).toBe(mode);
    expect(err.join('\n')).toContain(path);
  });

  it('leaves alone a hook that is a link to another file', () => {
    const target = join(base, 'shared.sh');
    putHook(target, '#!/bin/sh\necho mine\n');
    const path = join(repo, '.git', 'hooks', 'post-commit');
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path);

    expect(install(repo)).toBe(1);

    expect(readFileSync(target, 'utf-8')).toBe('#!/bin/sh\necho mine\n');
  });

  it('installs from a linked worktree into the hooks every worktree uses', () => {
    const worktree = join(base, 'wt');
    git(repo, 'worktree', 'add', '-q', worktree);

    expect(install(worktree)).toBe(0);

    expect(existsSync(join(repo, '.git', 'hooks', 'post-checkout'))).toBe(true);
  });

  it('installs where core.hooksPath points', () => {
    const log = stubMast();
    git(repo, 'config', 'core.hooksPath', '.githooks');

    expect(install(repo)).toBe(0);
    gitWithPath(repo, 'commit', '-q', '--allow-empty', '-m', 'two');

    expect(readFileSync(log, 'utf-8')).toContain('--incremental');
  });

  it("installs into husky's own files, not the ones it generates", () => {
    git(repo, 'config', 'core.hooksPath', '.husky/_');
    putHook(join(repo, '.husky', 'post-commit'), 'npm test\n', 0o644);

    expect(install(repo)).toBe(0);

    const hook = readFileSync(join(repo, '.husky', 'post-commit'), 'utf-8');
    expect(hook).toContain('npm test');
    expect(hook).toContain('--incremental');
    expect(existsSync(join(repo, '.husky', '_', 'post-commit'))).toBe(false);
  });

  it('refuses a hooks directory outside the repository, which other repositories share', () => {
    const shared = join(base, 'shared-hooks');
    git(repo, 'config', 'core.hooksPath', shared);

    expect(install(repo)).toBe(1);

    expect(existsSync(shared)).toBe(false);
    expect(err.join('\n')).toContain(shared);
  });

  it('follows no GIT_DIR left in the environment', () => {
    const other = join(base, 'other');
    mkdirSync(other);
    git(other, 'init', '-q');
    vi.stubEnv('GIT_DIR', join(other, '.git'));

    expect(install(repo)).toBe(0);

    expect(existsSync(join(repo, '.git', 'hooks', 'post-commit'))).toBe(true);
    expect(existsSync(join(other, '.git', 'hooks', 'post-commit'))).toBe(false);
  });

  it('says so, and changes nothing, when git is not installed', () => {
    vi.stubEnv('PATH', join(base, 'nothing-here'));

    expect(install(repo)).toBe(1);
    expect(err.join('\n')).toContain('git was not found');
  });

  it("passes on git's own reason when git refuses the checkout", () => {
    const bin = join(base, 'bin');
    mkdirSync(bin, { recursive: true });
    putHook(join(bin, 'git'), '#!/bin/sh\necho "fatal: detected dubious ownership in repository" >&2\nexit 128\n');
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);

    expect(install(repo)).toBe(1);
    expect(err.join('\n')).toContain('detected dubious ownership');
  });

  it('refuses a directory that is not the top of a checkout', () => {
    const plain = join(base, 'plain');
    mkdirSync(plain);

    expect(install(plain)).toBe(1);
  });
});
