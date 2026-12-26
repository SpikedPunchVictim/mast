import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { warmIndex } from '../warm-index.js';

describe('warmIndex', () => {
  let stateDir: string;
  beforeEach(() => { stateDir = mkdtempSync(join(tmpdir(), 'mast-warm-')); });
  afterEach(() => { rmSync(stateDir, { recursive: true, force: true }); });

  it('reads every byte of the index, past the size of one read', async () => {
    writeFileSync(join(stateDir, 'graph.db'), Buffer.alloc(3_000_001, 7));

    expect(await warmIndex(stateDir)).toBe(3_000_001);
  });

  it('leaves alone an index too large to keep in memory', async () => {
    writeFileSync(join(stateDir, 'graph.db'), '');
    truncateSync(join(stateDir, 'graph.db'), 5_000);

    expect(await warmIndex(stateDir, 4_999)).toBe(0);
  });

  it('does nothing when there is no index', async () => {
    expect(await warmIndex(stateDir)).toBe(0);
  });
});
