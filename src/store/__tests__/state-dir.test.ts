import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureStateDir } from '../state-dir.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mast-state-dir-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('ensureStateDir', () => {
  it('keeps the index out of `git add -A`', () => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    ensureStateDir(join(dir, '.mast'));
    writeFileSync(join(dir, '.mast', 'graph.db'), 'x');

    execFileSync('git', ['add', '-A'], { cwd: dir });

    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf-8' })).toBe('');
  });

  it('covers a .mast an earlier version made', () => {
    mkdirSync(join(dir, '.mast'));

    ensureStateDir(join(dir, '.mast'));

    expect(existsSync(join(dir, '.mast', '.gitignore'))).toBe(true);
  });

  it('covers a directory of another name that it makes', () => {
    ensureStateDir(join(dir, 'cache', 'index'));

    expect(existsSync(join(dir, 'cache', 'index', '.gitignore'))).toBe(true);
  });

  it('hides nothing in a directory that was there for something else', () => {
    ensureStateDir(dir);

    expect(existsSync(join(dir, '.gitignore'))).toBe(false);
  });

  it('leaves a .gitignore that is already there as it is', () => {
    mkdirSync(join(dir, '.mast'));
    writeFileSync(join(dir, '.mast', '.gitignore'), '');

    ensureStateDir(join(dir, '.mast'));

    expect(readFileSync(join(dir, '.mast', '.gitignore'), 'utf-8')).toBe('');
  });
});
