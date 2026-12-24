import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../graph/db.js';
import { listPendingEdgeRepairs } from '../../graph/importer-repair.js';
import { runIndex } from '../index.js';
import { configFor, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// D327 — an incremental run writes its changed files a batch at a time, and
// each write deletes the edges unchanged files hold into the file. Those files
// were put on the waiting list only once every batch was written. A query in
// between, or a run that never got that far, found callers missing with
// nothing recorded to say so, and no later run put them back.
// ---------------------------------------------------------------------------

/** More than one write batch (16 files), so a run can be stopped between two. */
const FILLERS = Array.from({ length: 20 }, (_, i) => `src/m${String(i).padStart(2, '0')}.ts`);

describe('an incremental run stopped after its first batch of writes', () => {
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('interrupted-run');
    writeFiles(dir, {
      'src/a.ts': `export function fn(): number { return 1; }\nexport class Base {}\n`,
      'src/zcaller.ts': `import { fn } from './a.js';\nexport function use(): void { fn(); }\n`,
      'src/zearly.ts': `import { late } from './a.js';\nexport function early(): void { late(); }\n`,
      ...Object.fromEntries(FILLERS.map((path) => [path, 'export const v = 1;\n'])),
    });
    await indexFull(dir);
    // A changed return type: after an edit to a body alone, no caller has to be linked again.
    editFile(dir, 'src/a.ts', `export function fn(): 2 { return 2; }\nexport class Base {}\nexport function late(): void {}\n`);
    for (const path of FILLERS) editFile(dir, path, 'export const v = 2;\n');

    await expect(
      runIndex(configFor(dir), {
        incremental: true,
        parallelExtractor: null,
        onProgress: (done, total) => {
          if (done === total) throw new Error('stopped');
        },
      }),
    ).rejects.toThrow('stopped');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('has the written file and the caller it cut off on the waiting list', async () => {
    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      expect(await listPendingEdgeRepairs(db)).toEqual(expect.arrayContaining(['src/a.ts', 'src/zcaller.ts']));
    } finally {
      await db.destroy();
    }
  });

  it('is made good by the next run, calls of a name the stopped run added included', async () => {
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });
});

describe('a full run stopped after its first batch of writes over an existing index', () => {
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('interrupted-full-run');
    writeFiles(dir, {
      'src/a.ts': `export function fn(): number { return 1; }\n`,
      'src/zcaller.ts': `import { fn } from './a.js';\nexport function use(): void { fn(); }\n`,
      ...Object.fromEntries(FILLERS.map((path) => [path, 'export const v = 1;\n'])),
    });
    await indexFull(dir);

    await expect(
      runIndex(configFor(dir), {
        incremental: false,
        parallelExtractor: null,
        onProgress: (done, total) => {
          if (done === total) throw new Error('stopped');
        },
      }),
    ).rejects.toThrow('stopped');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('has every file on the waiting list', async () => {
    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      expect(await listPendingEdgeRepairs(db)).toHaveLength(FILLERS.length + 2);
    } finally {
      await db.destroy();
    }
  });

  it('is made good by the next incremental run', async () => {
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });
});

it('a full run that ends leaves no file waiting', async () => {
  const dir = makeProject('finished-full-run');
  try {
    writeFiles(dir, { 'src/a.ts': 'export function fn(): void {}\n', 'src/b.ts': `import { fn } from './a.js';\nfn();\n` });
    await indexFull(dir);
    await indexFull(dir);
    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      expect(await listPendingEdgeRepairs(db)).toEqual([]);
    } finally {
      await db.destroy();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
