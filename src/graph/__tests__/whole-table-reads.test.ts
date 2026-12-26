import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '../db.js';
import { findClassesAtOrBelow, findImportersOfNames, readParents } from '../importer-repair.js';

/**
 * Every edit runs these. Reading all of `edges` or `imports` for a few rows
 * took seconds on a large index that is not in memory (T-5g).
 */
describe('what an edit reads of the whole index', () => {
  let dir: string;
  let db: Db;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mast-plan-'));
    db = openDatabase(dir);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  /** How SQLite carries out each statement `work` runs that has `text` in it. */
  async function plansOf(text: string, work: () => Promise<unknown>): Promise<string[]> {
    const prepare = vi.spyOn(Database.prototype, 'prepare');
    await work();
    const statements = prepare.mock.calls.map(([source]) => source).filter((source) => source.includes(text));
    vi.restoreAllMocks();
    const raw = new Database(join(dir, 'graph.db'), { readonly: true });
    try {
      return statements.map((source) => {
        const values = Array.from(source.matchAll(/\?/g), () => null);
        const steps = raw.prepare(`EXPLAIN QUERY PLAN ${source}`).all(...values) as { detail: string }[];
        return steps.map((step) => step.detail).join('; ');
      });
    } finally {
      raw.close();
    }
  }

  it('finds what the classes of a file extend without reading every edge', async () => {
    const plans = await plansOf('"edges"', () => readParents(db, ['a.ts']));
    expect(plans).toEqual([expect.not.stringContaining('SCAN')]);
  });

  it('finds the classes below one without reading every edge', async () => {
    const plans = await plansOf('"edges"', () => findClassesAtOrBelow(db, [{ path: 'a.ts', name: 'A' }]));
    expect(plans).toEqual([expect.not.stringContaining('SCAN')]);
  });

  it('finds the exported namespaces by their index', async () => {
    const plans = await plansOf('"i"."resolved_path" from', () => findImportersOfNames(db, { names: ['x'], sources: ['a.ts'] }));
    expect(plans).toEqual([expect.stringContaining('idx_imports_exported')]);
  });
});
