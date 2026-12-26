import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runIndex, type IndexOptions } from '../index.js';
import { configFor, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// T-19 and D335 — a run can stop anywhere in its linking: because the process
// died, or because a search asked it to give way. Wherever that is, the runs
// after it have to end at the graph a full index gives.
// ---------------------------------------------------------------------------

const BEFORE: Readonly<Record<string, string>> = {
  'src/g.ts': 'export function fn(): void {}\nexport function named(): void {}\n',
  // Loses a star and a name.
  'src/a.ts': `export * from './g.js';\nexport { named } from './g.js';\nexport function gone(): void {}\n`,
  // Its only re-export is a star of a file that is written again.
  'src/b.ts': `export * from './a.js';\n`,
  'src/base.ts': 'export class Root { ping(): void {} }\nexport class Base extends Root { run(): void {} }\n',
  'src/mid.ts': `import { Base } from './base.js';\nexport class Mid extends Base {}\n`,
  'src/made.ts': `import { Mid } from './mid.js';\nexport class Maker { mid: Mid = new Mid(); }\n`,
  'src/old.ts': 'export function dropped(): void {}\nexport function dup(): void {}\n',
  'src/zdirect.ts': `import { fn, named, gone } from './a.js';\nexport function direct(): void { fn(); named(); gone(); }\n`,
  'src/zthrough.ts': `import { fn, late } from './b.js';\nexport function through(): void { fn(); late(); }\n`,
  'src/zinherit.ts': `import { Mid } from './mid.js';\nexport function inherit(m: Mid): void { m.run(); m.ping(); m.extra(); }\n`,
  'src/zchain.ts': `import { Maker } from './made.js';\nexport function chain(k: Maker): void { k.mid.run(); k.mid.extra(); }\n`,
  // Only ever asked the barrel for what it is about to lose, so nothing of it is left to find this by.
  'src/zonly.ts': `import { fn } from './a.js';\nexport function only(): void { fn(); }\n`,
  'src/znamed.ts': `import { named } from './a.js';\nexport function onlyNamed(): void { named(); }\n`,
  // Reads the type of a member of a class it never imports.
  'src/other.ts': 'export class Other { run(): void {} }\n',
  'src/make.ts': `import { Maker } from './made.js';\nexport function make(): Maker { return new Maker(); }\n`,
  'src/zread.ts': `import { make } from './make.js';\nexport function read(): void { make().mid.run(); }\n`,
  // Stands behind the file that is deleted.
  'src/old/index.ts': 'export function behind(): void {}\n',
  'src/zbehind.ts': `import { behind } from './old';\nexport function useBehind(): void { behind(); }\n`,
  // Two stars give the same name, until one of them is deleted.
  'src/twin.ts': 'export function dup(): void {}\n',
  'src/both.ts': `export * from './old.js';\nexport * from './twin.js';\n`,
  'src/zdup.ts': `import { dup } from './both.js';\nexport function useDup(): void { dup(); }\n`,
  // Imports a file the edit adds.
  'src/zfresh.ts': `import { fresh } from './fresh.js';\nexport function useFresh(): void { fresh(); }\n`,
  'src/zdropped.ts': `import { dropped } from './old.js';\nexport function useDropped(): void { dropped(); }\n`,
};

type Edit = (dir: string) => void;

const deleteOnly: Edit = (dir) => { rmSync(join(dir, 'src/old.ts')); };

const editMany: Edit = (dir) => {
  editFile(dir, 'src/a.ts', 'export function late(): void {}\n');
  editFile(dir, 'src/base.ts', 'export class Root { extra(): void {} }\nexport class Base extends Root { run(): void {} }\n');
  editFile(dir, 'src/made.ts', `import { Other } from './other.js';\nexport class Maker { mid: Other = new Other(); }\n`);
  rmSync(join(dir, 'src/old.ts'));
  writeFiles(dir, { 'src/fresh.ts': `import { late } from './b.js';\nexport function fresh(): void { late(); }\n` });
};

/** Others see no change in the first two, so the links into them are kept. */
const editBodies: Edit = (dir) => {
  editFile(dir, 'src/base.ts', 'export class Root { ping(): void { void 0; } }\nexport class Base extends Root { run(): void { void 0; } }\n');
  editFile(dir, 'src/g.ts', '// moved\nexport function fn(): void { void 0; }\nexport function named(): void {}\n');
  editFile(dir, 'src/zthrough.ts', `import { fn } from './b.js';\nexport function through(): void { fn(); fn(); }\n`);
};

/** Far more than the edit above needs; a loop that reaches it has stopped nowhere. */
const MOST_STEPS = 80;

describe('a run stopped part way through linking', () => {
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('stopped-while-linking');
    writeFiles(dir, { ...BEFORE });
    await indexFull(dir);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  /** Puts the project and its index back as they were before the run. */
  async function reset(): Promise<void> {
    rmSync(dir, { recursive: true, force: true });
    dir = makeProject('stopped-while-linking');
    writeFiles(dir, { ...BEFORE });
    await indexFull(dir);
  }

  it.each([
    ['several edits', editMany],
    ['a deletion', deleteOnly],
    ['edits inside bodies', editBodies],
  ])('is made good by the next run wherever the process died, after %s', async (_, edit) => {
    let steps = 0;
    for (; steps < MOST_STEPS; steps++) {
      edit(dir);
      let left = steps;
      const died = await runIndex(configFor(dir), {
        incremental: true,
        parallelExtractor: null,
        betweenBatches: () => (left-- === 0 ? Promise.reject(new Error('died')) : Promise.resolve()),
      }).then(() => false, () => true);
      if (!died) break;
      await indexIncremental(dir);
      await expectGraphEqualsFullIndex(dir).catch((err: unknown) => { throw new Error(`died at step ${String(steps)}`, { cause: err }); });
      await reset();
    }
    expect(steps).toBeGreaterThan(2);
    expect(steps).toBeLessThan(MOST_STEPS);
  }, 60_000);

  it.each<[string, Edit, Edit]>([
    ['nothing else changed', editMany, (): void => undefined],
    ['nothing else changed after a deletion', deleteOnly, (): void => undefined],
    ['nothing else changed after edits inside bodies', editBodies, (): void => undefined],
    ['a body was put back and a declaration dropped', editBodies, (at: string): void => { editFile(at, 'src/base.ts', 'export class Root {}\nexport class Base extends Root { run(): void {} }\n'); }],
    ['the file was edited again', editMany, (at: string): void => { editFile(at, 'src/a.ts', `export { named } from './g.js';\nexport function later(): void {}\n`); }],
    ['the file was put back', editMany, (at: string): void => { editFile(at, 'src/a.ts', BEFORE['src/a.ts'] ?? ''); }],
  ])('is made good by the next run wherever it gave way, when %s', async (_, edit, meanwhile) => {
    let steps = 0;
    for (; steps < MOST_STEPS; steps++) {
      edit(dir);
      const stop = new AbortController();
      let left = steps;
      const options: IndexOptions = {
        incremental: true,
        parallelExtractor: null,
        edgeRepairBudgetMs: 0,
        giveWay: stop.signal,
        betweenBatches: () => { if (left-- === 0) stop.abort(); return Promise.resolve(); },
      };
      const { unfinished } = await runIndex(configFor(dir), options);
      if (left >= 0) break;
      meanwhile(dir);
      await runIndex(configFor(dir), { incremental: true, parallelExtractor: null, edgeRepairBudgetMs: 0, ...(unfinished === undefined ? {} : { resume: unfinished }) });
      await indexIncremental(dir);
      await expectGraphEqualsFullIndex(dir).catch((err: unknown) => { throw new Error(`gave way at step ${String(steps)}`, { cause: err }); });
      await reset();
    }
    expect(steps).toBeGreaterThan(2);
    expect(steps).toBeLessThan(MOST_STEPS);
  }, 60_000);

  it.each([
    ['several edits', editMany],
    ['a deletion', deleteOnly],
  ])('is made good by a run in another process, which was handed nothing, after %s', async (_, edit) => {
    edit(dir);
    const stop = new AbortController();
    stop.abort();
    await runIndex(configFor(dir), { incremental: true, parallelExtractor: null, giveWay: stop.signal });

    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });

  it('says it gave way, and leaves its files for the next run', async () => {
    editMany(dir);
    const stop = new AbortController();
    stop.abort();

    const result = await runIndex(configFor(dir), { incremental: true, parallelExtractor: null, giveWay: stop.signal });

    expect(result.unfinished).toBeDefined();
    expect(result.edgeRepairsPending).toBeGreaterThan(0);
  });
});
