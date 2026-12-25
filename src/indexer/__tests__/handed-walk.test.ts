import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../graph/db.js';
import { resolveConfig } from '../../store/config.js';
import { measureFreshness } from '../freshness.js';
import { runIndex } from '../index.js';
import { walkWithSettings } from '../walker.js';
import { indexFull, makeProject, writeFiles } from './graph-fixture.js';

describe('an index run handed the walk its caller just made', () => {
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('handed-walk');
    writeFiles(dir, { 'src/a.ts': 'export const a = 1;\n', 'src/gone.ts': 'export const gone = 1;\n' });
    await indexFull(dir);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('indexes what that walk found, and walks no second time', async () => {
    const config = resolveConfig({ projectRoot: dir });
    writeFiles(dir, { 'src/found.ts': 'export const found = 1;\n' });
    rmSync(`${dir}/src/gone.ts`);
    const walked = await walkWithSettings(config);
    writeFiles(dir, { 'src/later.ts': 'export const later = 1;\n' });

    await runIndex(config, { incremental: true, walked });

    const db = openDatabase(config.resolved_state_dir);
    const { paths } = await measureFreshness(config, db);
    await db.destroy();
    // The next look finds the later one, so nothing is lost by leaving it.
    expect(paths).toEqual({ changed: [], unindexed: ['src/later.ts'], deleted: [] });
  });
});
