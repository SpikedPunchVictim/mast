import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../db.js';
import { once, onceParentsAreIn, remembering } from '../pass-memory.js';

describe('what a linking pass remembers of its lookups', () => {
  let dir: string;
  let db: Db;
  let looks: number;
  const look = (): Promise<number> => Promise.resolve(++looks);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mast-memory-'));
    db = openDatabase(dir);
    looks = 0;
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it('looks once for a key within a batch', async () => {
    await remembering(db, false, async () => { await once(db, 'a', look); await once(db, 'a', look); await once(db, 'b', look); });

    expect(looks).toBe(2);
  });

  it('looks again in the next batch, before which another process may have written', async () => {
    await remembering(db, false, async () => { await once(db, 'a', look); });
    await remembering(db, false, async () => { await once(db, 'a', look); });

    expect(looks).toBe(2);
  });

  it('looks each time outside of a batch, also after one that failed', async () => {
    await expect(remembering(db, true, () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await once(db, 'a', look);
    await once(db, 'a', look);

    expect(looks).toBe(2);
  });

  it.each([[true, 1], [false, 2]])('given that parents are in: %s, looks for one %i times', async (parentsAreIn, times) => {
    await remembering(db, parentsAreIn, async () => { await onceParentsAreIn(db, 'a', look); await onceParentsAreIn(db, 'a', look); });

    expect(looks).toBe(times);
  });
});
