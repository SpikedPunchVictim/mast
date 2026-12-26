import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractFile } from '../../ast/extract.js';
import { runIndex } from '../index.js';
import { createKeptRecords, type KeptRecords } from '../kept-records.js';
import { configFor, editFile, expectGraphEqualsFullIndex, indexFull, makeProject, writeFiles } from './graph-fixture.js';

const records = (name: string): { contentHash: string; edges: []; starReExports: []; imports: { module: string; symbols: string[]; isExternal: boolean; resolvedPath: null }[] } =>
  ({ contentHash: 'h1', edges: [], starReExports: [], imports: [{ module: name, symbols: [], isExternal: true, resolvedPath: null }] });

/** `text` in a file with a class whose parent is new with each `n`, which has every user of the file linked again. */
const withParent = (n: number, text: string): string => `class Base${String(n)} {}\nexport class Own extends Base${String(n)} {}\n${text}`;

describe('records kept between runs', () => {
  it('are given back for the content they were read from, and for no other', () => {
    const kept = createKeptRecords(100);
    kept.put('a.ts', 'h1', 10, records('one'));

    expect(kept.get('a.ts', 'h1')).toEqual(records('one'));
    expect(kept.get('a.ts', 'h2')).toBeUndefined();
  });

  it('are dropped, the longest unused first, once their files are larger than the limit together', () => {
    const kept = createKeptRecords(100);
    kept.put('a.ts', 'h', 50, records('a'));
    kept.put('b.ts', 'h', 50, records('b'));
    kept.get('a.ts', 'h');

    kept.put('c.ts', 'h', 50, records('c'));

    expect(['a.ts', 'b.ts', 'c.ts'].filter((path) => kept.get(path, 'h') !== undefined)).toEqual(['a.ts', 'c.ts']);
  });

  it('are not kept for a file larger than the limit', () => {
    const kept = createKeptRecords(100);
    kept.put('a.ts', 'h', 50, records('a'));

    kept.put('big.ts', 'h', 101, records('big'));

    expect(kept.get('big.ts', 'h')).toBeUndefined();
    expect(kept.get('a.ts', 'h')).toBeDefined();
  });
});

describe('a run given the records of the runs before it', () => {
  let dir: string;
  let kept: KeptRecords;
  let read: string[];

  const run = async (): Promise<void> => {
    read = [];
    await runIndex(configFor(dir), {
      incremental: true,
      parallelExtractor: null,
      keptRecords: kept,
      extractFileFn: (path, ...rest) => { read.push(path.slice(dir.length + 1)); return extractFile(path, ...rest); },
    });
  };

  beforeEach(async () => {
    dir = makeProject('kept-records');
    kept = createKeptRecords(1_000_000);
    writeFiles(dir, {
      'src/a.ts': withParent(1, 'export function first(): void {}\n'),
      'src/barrel.ts': `export * from './a.js';\nexport { second } from './late.js';\n`,
      'src/late/index.ts': 'export function second(): void {}\n',
      'src/zuse.ts': `import { first, added, second } from './barrel.js';\nexport function use(): void { first(); added(); second(); }\n`,
    });
    await indexFull(dir);
    // The barrel has to be linked again, and is parsed for it.
    editFile(dir, 'src/a.ts', withParent(2, 'export function first(): number { return 1; }\nexport function added(): void {}\n'));
    await run();
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('does not parse an unchanged barrel again', async () => {
    editFile(dir, 'src/a.ts', withParent(3, 'export function first(): void {}\nexport function other(): void {}\n'));

    await run();

    expect(read).toContain('src/a.ts');
    expect(read).not.toContain('src/barrel.ts');
    await expectGraphEqualsFullIndex(dir);
  });

  it('parses a barrel that was edited', async () => {
    editFile(dir, 'src/a.ts', withParent(3, 'export function first(): void {}\nexport function other(): void {}\n'));
    editFile(dir, 'src/barrel.ts', `export { first } from './a.js';\n`);

    await run();

    expect(read).toContain('src/barrel.ts');
    await expectGraphEqualsFullIndex(dir);
  });

  it.each([
    ['added', (): void => { writeFiles(dir, { 'src/late.ts': 'export function second(): void {}\n' }); }],
    ['deleted', (): void => { rmSync(join(dir, 'src/late'), { recursive: true }); }],
  ])('parses it again when a file is %s, which can change where its imports point', async (_, change) => {
    editFile(dir, 'src/a.ts', withParent(3, 'export function first(): void {}\n'));
    change();

    await run();

    expect(read).toContain('src/barrel.ts');
    await expectGraphEqualsFullIndex(dir);
  });

  it('parses it again when another process has indexed the new file already', async () => {
    writeFiles(dir, { 'src/late.ts': 'export function second(): void {}\n' });
    await runIndex(configFor(dir), { incremental: true });
    editFile(dir, 'src/a.ts', withParent(3, 'export function first(): void {}\n'));

    await run();

    expect(read).toContain('src/barrel.ts');
    await expectGraphEqualsFullIndex(dir);
  });
});
