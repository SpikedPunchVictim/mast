import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../graph/db.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../indexer/__tests__/graph-fixture.js';
import type { ResolvedConfig } from '../../store/config.js';
import { createFreshnessProbe } from '../freshness-probe.js';
import { createIndexSync } from '../root-index.js';
import { createTurns } from '../turns.js';

// A search is let go once every file is written, before the round has linked
// them. The count of unindexed files it reports was cached before the round, so
// it told the agent that files it had just been given were missing (D334).
describe('the unindexed count a search reports while its round is still linking', () => {
  let dir: string;
  let config: ResolvedConfig;
  let db: Db;

  beforeEach(async () => {
    dir = makeProject('index-sync-unindexed');
    config = configFor(dir);
    writeFiles(dir, { 'src/a.ts': 'export function first(): void {}\n' });
    await indexFull(dir);
    db = openDatabase(config.resolved_state_dir);
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it('does not include a file the round has written', async () => {
    const freshness = createFreshnessProbe(config, db);
    const drain = { start: () => {}, stop: () => Promise.resolve(), settled: () => Promise.resolve() };
    const sync = createIndexSync(config, db, freshness, drain, createTurns());
    writeFiles(dir, { 'src/b.ts': "import { first } from './a.js';\nexport function second(): void { first(); }\n" });
    freshness.refresh();
    await freshness.settled();
    expect(freshness.peekUnindexed()).toBe(1);

    await sync.beforeQuery('files');
    const reported = freshness.peekUnindexed();
    await sync.stop();
    await freshness.settled();

    expect(reported).not.toBe(1);
  });
});
