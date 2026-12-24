import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../graph/db.js';
import { listPendingEdgeRepairs } from '../../graph/importer-repair.js';
import { withLock } from '../../store/lock.js';
import { runIndex } from '../index.js';
import { createKeptRecords, type KeptRecords } from '../kept-records.js';
import { resolveWaitingFiles, waitingFilesNaming } from '../waiting-files.js';
import { configFor, editFile, expectGraphEqualsFullIndex, indexFull, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// ADR 024, T-5c — a question about X resolves the waiting files that can hold
// a link to X, and leaves the rest on the list for the background.
// ---------------------------------------------------------------------------

const FILES = {
  'src/a.ts': `export function alpha(): number { return 1; }
export function beta(): number { return 1; }
export class Box { constructor(readonly n: number) {} open(): void {} }
export default function main(): void {}
`,
  'src/named.ts': `export { alpha as renamed } from './a.js';\n`,
  'src/again.ts': `export { renamed as thrice } from './named.js';\n`,
  'src/passes-default.ts': `export { default } from './a.js';\n`,
  'src/u-alpha.ts': `import { alpha } from './a.js';\nexport function ua(): void { alpha(); }\n`,
  'src/u-beta.ts': `import { beta } from './a.js';\nexport function ub(): void { beta(); }\n`,
  'src/u-box.ts': `import { Box } from './a.js';\nexport function ux(): void { new Box(1).open(); }\n`,
  'src/u-default.ts': `import anything from './a.js';\nexport function ud(): void { anything(); }\n`,
  'src/u-default-2.ts': `import other from './passes-default.js';\nexport function ue(): void { other(); }\n`,
  'src/u-thrice.ts': `import { thrice } from './again.js';\nexport function ut(): void { thrice(); }\n`,
};

/** Every declaration changed: only the users of one that did are linked again. */
const aReturning = (value: number): string =>
  FILES['src/a.ts']
    .replaceAll(': number { return 1', `: ${String(value)} { return ${String(value)}`)
    .replaceAll(': void', `: void | ${String(value)}`)
    .replace('readonly n: number', `readonly n: number | '${String(value)}'`);

describe('files waiting to be resolved again, for one symbol', () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = makeProject('waiting-files');
    writeFiles(dir, FILES);
    await indexFull(dir);
    editFile(dir, 'src/a.ts', aReturning(2));
    await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });
    db = openDatabase(configFor(dir).resolved_state_dir);
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    { symbol: 'alpha', why: 'by name, and under every name it is re-exported as', files: ['src/u-alpha.ts', 'src/u-thrice.ts'] },
    { symbol: 'Box.open', why: 'by the member name', files: ['src/u-box.ts'] },
    { symbol: 'Box.constructor', why: 'by the class name', files: ['src/u-box.ts'] },
    { symbol: 'main', why: 'through a default import, whatever it is called there', files: ['src/u-default-2.ts', 'src/u-default.ts'] },
  ])('finds the ones that can call $symbol $why', async ({ symbol, files }) => {
    expect(await waitingFilesNaming(db, configFor(dir), symbol)).toEqual(files);
  });

  it('resolves only the files asked for and leaves the others waiting', async () => {
    const before = await listPendingEdgeRepairs(db);

    await resolveWaitingFiles(db, configFor(dir), { only: ['src/u-alpha.ts'], budgetMs: undefined });

    expect(await listPendingEdgeRepairs(db)).toEqual(before.filter((path) => path !== 'src/u-alpha.ts'));
  });

  it('gives the graph a full index gives, once each has been asked for in turn', async () => {
    for (const path of await listPendingEdgeRepairs(db)) {
      await resolveWaitingFiles(db, configFor(dir), { only: [path], budgetMs: undefined });
    }

    await expectGraphEqualsFullIndex(dir);
  });

  it('does nothing while an index run holds the lock, and the files stay waiting', async () => {
    const config = configFor(dir);
    const before = await listPendingEdgeRepairs(db);

    const resolved = await withLock(config.resolved_state_dir, 'structure', {}, () =>
      resolveWaitingFiles(db, config, { only: before, budgetMs: undefined }));

    expect({ resolved, left: await listPendingEdgeRepairs(db) }).toEqual({ resolved: false, left: before });
  });

  it('stops for a question where nothing is half done, and is finished by a later call', async () => {
    const giveWay = new AbortController();
    giveWay.abort();

    await resolveWaitingFiles(db, configFor(dir), { budgetMs: undefined, giveWay: giveWay.signal });
    const left = await listPendingEdgeRepairs(db);
    await resolveWaitingFiles(db, configFor(dir), { budgetMs: undefined });

    expect(left.length).toBeGreaterThan(0);
    expect(await listPendingEdgeRepairs(db)).toEqual([]);
    await expectGraphEqualsFullIndex(dir);
  });

  it('ends with the same links wherever it was stopped', async () => {
    // More files than one batch, so that it can also stop between two.
    const more = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`src/v${String(i)}.ts`, `import { alpha } from './a.js';\nexport function v${String(i)}(): void { alpha(); }\n`]));
    writeFiles(dir, more);
    await runIndex(configFor(dir), { incremental: true });
    const leftAt: number[] = [];

    for (let looks = 0; looks < 6; looks++) {
      editFile(dir, 'src/a.ts', aReturning(looks + 3));
      await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });
      const { signal } = new AbortController();
      let looked = 0;
      Object.defineProperty(signal, 'aborted', { get: () => looked++ >= looks });
      await resolveWaitingFiles(db, configFor(dir), { budgetMs: undefined, giveWay: signal });
      leftAt.push((await listPendingEdgeRepairs(db)).length);
    }
    await resolveWaitingFiles(db, configFor(dir), { budgetMs: undefined });

    expect(new Set(leftAt).size).toBeGreaterThan(2);
    await expectGraphEqualsFullIndex(dir);
  });

  describe('given records to keep', () => {
    let kept: KeptRecords;
    let parsed: string[];
    beforeEach(() => {
      const records = createKeptRecords(1_000_000);
      parsed = [];
      kept = { ...records, get generation() { return records.generation; }, put: (path, ...rest) => { parsed.push(path); records.put(path, ...rest); } };
    });
    const editAgain = async (): Promise<void> => {
      editFile(dir, 'src/a.ts', aReturning(3));
      await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });
      parsed = [];
    };

    it('parses a file once for two questions with an edit between them', async () => {
      const only = ['src/u-alpha.ts'];
      await resolveWaitingFiles(db, configFor(dir), { only, budgetMs: undefined, keptRecords: kept });
      const first = parsed;
      await editAgain();

      await resolveWaitingFiles(db, configFor(dir), { only, budgetMs: undefined, keptRecords: kept });

      expect({ first, second: parsed }).toEqual({ first: only, second: [] });
      await runIndex(configFor(dir), { incremental: true });
      await expectGraphEqualsFullIndex(dir);
    });

    it('parses it again when it was edited', async () => {
      const only = ['src/u-alpha.ts'];
      await resolveWaitingFiles(db, configFor(dir), { only, budgetMs: undefined, keptRecords: kept });
      await editAgain();
      editFile(dir, 'src/u-alpha.ts', `import { alpha, beta } from './a.js';\nexport function ua(): void { alpha(); beta(); }\n`);

      await resolveWaitingFiles(db, configFor(dir), { only, budgetMs: undefined, keptRecords: kept });

      expect(parsed).toEqual(only);
    });

    it('does not keep what the background reads', async () => {
      await resolveWaitingFiles(db, configFor(dir), { budgetMs: undefined, keptRecords: kept });

      expect(parsed).toEqual([]);
    });
  });
});
