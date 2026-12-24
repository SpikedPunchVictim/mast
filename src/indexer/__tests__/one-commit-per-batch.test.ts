import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Chunk } from '../../ast/types.js';
import { openDatabase } from '../../graph/db.js';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { SqliteChunkStore } from '../../store/sqliteChunkStore.js';
import { runIndex } from '../index.js';
import { expectGraphEqualsFullIndex } from './graph-fixture.js';

// A build from scratch by `mast index` commits a batch of files at a time (T-5e).
// What must not change is what a failure costs: the file that failed, and no other.

/** Reads the index as another process would: only what is committed. */
function committedPaths(stateDir: string): string[] {
  const other = new Database(join(stateDir, 'graph.db'), { readonly: true });
  try {
    return other.prepare<[], { path: string }>('select path from files order by path').all().map((row) => row.path);
  } finally {
    other.close();
  }
}

/** The real store, telling the test about each file as it is written. */
class WatchedChunkStore extends SqliteChunkStore {
  onWrite: (filePath: string) => void = () => undefined;

  override async replaceChunksForFile(filePath: string, chunks: readonly Chunk[]): Promise<number> {
    this.onWrite(filePath);
    return chunks.length;
  }
}

describe('a build from scratch with one commit per batch', () => {
  let dir: string;
  let config: ResolvedConfig;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mast-one-commit-'));
    writeFileSync(join(dir, 'a.ts'), "import { b } from './b.js';\nexport function a(): number { return b(); }\n");
    writeFileSync(join(dir, 'b.ts'), "import { c } from './c.js';\nexport function b(): number { return c(); }\n");
    writeFileSync(join(dir, 'c.ts'), 'export function c(): number { return 3; }\n');
    config = resolveConfig({ projectRoot: dir });
    mkdirSync(config.resolved_state_dir, { recursive: true });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  /** What another process sees of the index as each file is written. */
  async function seenDuring(incremental: boolean, oneCommitPerBatch: boolean): Promise<string[][]> {
    const db = openDatabase(config.resolved_state_dir);
    const store = new WatchedChunkStore(db);
    const seen: string[][] = [];
    store.onWrite = () => { seen.push(committedPaths(config.resolved_state_dir)); };
    try {
      await runIndex(config, { incremental, oneCommitPerBatch, chunkStoreOverride: store });
    } finally {
      await db.destroy();
    }
    return seen;
  }

  it('shows another process none of a batch until all of it is written', async () => {
    expect(await seenDuring(false, true)).toEqual([[], [], []]);
  });

  it('commits each file by itself when not asked to', async () => {
    expect(await seenDuring(false, false)).toEqual([[], ['a.ts'], ['a.ts', 'b.ts']]);
  });

  it('commits each file by itself over an index a server may be answering from', async () => {
    await runIndex(config, { incremental: false });
    for (const name of ['a', 'b', 'c']) writeFileSync(join(dir, `${name}.ts`), `export function ${name}2(): number { return 1; }\n`);
    const stored = (): string[] => {
      const other = new Database(join(config.resolved_state_dir, 'graph.db'), { readonly: true });
      try {
        return other.prepare<[], { name: string }>("select name from symbols where name like '_2' order by name").all().map((row) => row.name);
      } finally {
        other.close();
      }
    };
    const db = openDatabase(config.resolved_state_dir);
    const store = new WatchedChunkStore(db);
    const seen: string[][] = [];
    store.onWrite = () => { seen.push(stored()); };

    await runIndex(config, { incremental: false, oneCommitPerBatch: true, chunkStoreOverride: store });
    await db.destroy();

    expect(seen).toEqual([[], ['a2'], ['a2', 'b2']]);
  });

  it('loses only the file whose write failed', async () => {
    const db = openDatabase(config.resolved_state_dir);
    const store = new WatchedChunkStore(db);
    store.onWrite = (filePath) => { if (filePath === 'b.ts') throw new Error('simulated write failure'); };

    const result = await runIndex(config, { incremental: false, oneCommitPerBatch: true, chunkStoreOverride: store });
    await db.destroy();

    expect({ indexed: result.filesIndexed, failed: result.writeErrors, stored: committedPaths(config.resolved_state_dir) })
      .toEqual({ indexed: 2, failed: 1, stored: ['a.ts', 'c.ts'] });
  });

  it('stores the same graph', async () => {
    await runIndex(config, { incremental: false, oneCommitPerBatch: true });

    await expectGraphEqualsFullIndex(dir);
  });
});
