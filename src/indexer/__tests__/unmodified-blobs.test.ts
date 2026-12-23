import { execFileSync } from 'node:child_process';
import { rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gitBlobHash } from '../../store/file-stamp.js';
import { unmodifiedBlobs } from '../git-files.js';
import { makeProject, writeFiles } from './graph-fixture.js';

const A = 'export const a = 1;\n';

describe('the hashes git already holds', () => {
  let root: string;

  beforeEach(() => {
    root = makeProject('blobs');
    writeFiles(root, { 'src/a.ts': A, 'src/with space.ts': A, 'src/b.ts': 'export const b = 1;\n' });
    git('init', '-q');
    git('add', '.');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function git(...args: readonly string[]): void {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  }

  it('are the hashes of the bytes on disk', async () => {
    const blobs = await unmodifiedBlobs(root);

    expect(blobs.get('src/a.ts')).toBe(gitBlobHash(Buffer.from(A)));
    expect(blobs.get('src/with space.ts')).toBe(gitBlobHash(Buffer.from(A)));
  });

  it('are given by path within a project that is a directory of the repository', async () => {
    writeFileSync(join(root, 'src/b.ts'), 'export const b = 2222;\n');

    expect([...(await unmodifiedBlobs(join(root, 'src'))).keys()]).toEqual(['a.ts', 'with space.ts']);
  });

  it.each([
    ['edited', () => { writeFileSync(join(root, 'src/a.ts'), 'export const a = 2222;\n'); }],
    ['edited to the same size with its time put back', () => {
      const { atime, mtime } = statSync(join(root, 'src/a.ts'));
      writeFileSync(join(root, 'src/a.ts'), 'export const a = 2;\n');
      utimesSync(join(root, 'src/a.ts'), atime, mtime);
    }],
    ['edited after git was told to assume it is unchanged', () => {
      git('update-index', '--assume-unchanged', 'src/a.ts');
      writeFileSync(join(root, 'src/a.ts'), 'export const a = 2222;\n');
    }],
    ['edited after git was told to skip it', () => {
      git('update-index', '--skip-worktree', 'src/a.ts');
      writeFileSync(join(root, 'src/a.ts'), 'export const a = 2222;\n');
    }],
    ['not tracked', () => { git('rm', '-q', '--cached', 'src/a.ts'); }],
  ])('leave out a file that was %s', async (_how, arrange) => {
    arrange();

    const blobs = await unmodifiedBlobs(root);

    expect(blobs.has('src/a.ts')).toBe(false);
    expect(blobs.has('src/with space.ts')).toBe(true);
  });

  it('are none when git cannot be run', async () => {
    vi.stubEnv('PATH', '/nonexistent');

    expect((await unmodifiedBlobs(root)).size).toBe(0);
  });
});
