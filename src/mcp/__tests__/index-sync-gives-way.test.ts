import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../graph/db.js';
import { listUnannouncedFiles } from '../../graph/importer-repair.js';
import { configFor, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from '../../indexer/__tests__/graph-fixture.js';
import { runIndex } from '../../indexer/index.js';
import type { ResolvedConfig } from '../../store/config.js';
import { createFreshnessProbe } from '../freshness-probe.js';
import { createIndexSync } from '../root-index.js';
import { createTurns } from '../turns.js';

// T-19: linking that gave way to a search has to be finished although no file
// has changed since, which is all a round used to look at.
describe('links a stopped run left out, when nothing has changed since', () => {
  let dir: string;
  let config: ResolvedConfig;
  let db: Db;

  beforeEach(async () => {
    dir = makeProject('index-sync-gives-way');
    config = configFor(dir);
    writeFiles(dir, {
      'src/a.ts': 'export function first(): void {}\n',
      'src/barrel.ts': `export * from './a.js';\n`,
      'src/b.ts': `import { first, added } from './barrel.js';\nexport function second(): void { first(); added(); }\n`,
    });
    await indexFull(dir);
    db = openDatabase(config.resolved_state_dir);
    editFile(dir, 'src/a.ts', 'export function first(): void {}\nexport function added(): void {}\n');
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  const newSync = (): ReturnType<typeof createIndexSync> => {
    const drain = { start: () => {}, stop: () => Promise.resolve(), settled: () => Promise.resolve() };
    return createIndexSync(config, db, createFreshnessProbe(config, db), drain, createTurns());
  };

  it('are put in by the round after the one a second search stopped', async () => {
    const sync = newSync();
    await sync.beforeQuery('files');
    await sync.beforeQuery('files');

    await sync.beforeQuery('links');

    expect(await listUnannouncedFiles(db)).toEqual([]);
    await sync.stop();
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });

  it('are put in by the first question of a server started after it', async () => {
    const stop = new AbortController();
    stop.abort();
    await runIndex(config, { incremental: true, edgeRepairBudgetMs: 0, giveWay: stop.signal });
    expect(await listUnannouncedFiles(db)).toEqual(['src/a.ts']);
    const sync = newSync();

    await sync.beforeQuery('links');

    expect(await listUnannouncedFiles(db)).toEqual([]);
    await sync.stop();
  });
});
