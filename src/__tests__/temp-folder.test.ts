import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import useOwnTempFolder from './temp-folder.js';

describe('the temp folder of a test run', () => {
  it('is one of its own, so that nothing a test leaves stays in the system one', () => {
    expect(basename(tmpdir())).toMatch(/^mast-tests-/);
  });

  it('is removed at the end with what the tests left in it', () => {
    const before = process.env['TMPDIR'];
    const remove = useOwnTempFolder();
    const left = mkdtempSync(join(tmpdir(), 'left-'));

    remove();

    expect({ left: existsSync(left), restored: process.env['TMPDIR'] === before }).toEqual({ left: false, restored: true });
  });
});
