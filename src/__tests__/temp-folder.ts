import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Vitest global setup: gives the run a temp folder of its own, and returns what
 * removes it. Some tests never deleted theirs, and a test that is killed cannot;
 * about 1,800 had gathered in the system's folder, which slows every use of it.
 *
 * Runs before the test processes start, so they inherit the variable.
 */
export default function useOwnTempFolder(): () => void {
  const before = process.env['TMPDIR'];
  const own = mkdtempSync(join(tmpdir(), 'mast-tests-'));
  process.env['TMPDIR'] = own;
  return () => {
    if (before === undefined) delete process.env['TMPDIR'];
    else process.env['TMPDIR'] = before;
    rmSync(own, { recursive: true, force: true, maxRetries: 3 });
  };
}
