import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Chunk } from '../../ast/types.js';
import { SqliteChunkStore } from '../../store/sqliteChunkStore.js';
import { searchFts } from '../../search/fts.js';
import { clearDerivedTables, openDatabase, type Db } from '../db.js';
import { populateFile, removeDeletedFiles, type FileIndexData } from '../populate.js';
import { checkChunkSearchIndex } from './chunk-search-check.js';

// ---------------------------------------------------------------------------
// `chunk_fts` holds no copy of the source: it reads `chunks`, and triggers on
// `chunks` keep it in step (ADR 024, T-22). FTS5 does not notice when the two
// part: a removed row's words stay findable, or a row's words are missing. So
// every case here ends in FTS5's own check of the index against the table.
// ---------------------------------------------------------------------------

function fileData(filePath: string, mtime: number, names: readonly string[]): Omit<FileIndexData, 'edges'> {
  const chunks: Chunk[] = names.map((name, i) => ({
    chunk_id: `${filePath}:${name}`, file_path: filePath, start_line: i + 1, end_line: i + 1,
    content: `function ${name}() { return 1; }`, chunk_type: 'function', symbol_name: name,
    parent_symbol: null, is_exported: true, language: 'typescript', file_mtime: mtime,
  }));
  return { filePath, language: 'typescript', mtime, chunks, imports: [], symbols: [], identifierRows: [] };
}

describe('the text index over chunks', () => {
  let dir: string;
  let db: Db;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mast-chunk-search-'));
    db = openDatabase(dir);
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  const found = async (name: string): Promise<string[]> =>
    (await searchFts(db, name, { limit: 10 })).map((row) => row.chunk_id);

  it('keeps no copy of the source', async () => {
    const tables = (await sql<{ name: string }>`SELECT name FROM sqlite_master WHERE name LIKE 'chunk_fts%'`.execute(db)).rows;

    expect(tables.map((t) => t.name)).not.toContain('chunk_fts_content');
  });

  it('finds what a file holds now and not what it held before', async () => {
    await populateFile(db, fileData('a.ts', 1, ['alphaOne', 'alphaTwo']));
    await populateFile(db, fileData('b.ts', 1, ['betaOne']));

    await populateFile(db, fileData('a.ts', 2, ['alphaThree']));

    expect([await found('alphaOne'), await found('alphaThree'), await found('betaOne')])
      .toEqual([[], ['a.ts:alphaThree'], ['b.ts:betaOne']]);
    await checkChunkSearchIndex(db);
  });

  it('no longer finds a removed file', async () => {
    await populateFile(db, fileData('a.ts', 1, ['alphaOne']));
    await populateFile(db, fileData('b.ts', 1, ['betaOne']));

    await removeDeletedFiles(db, ['a.ts']);

    expect([await found('alphaOne'), await found('betaOne')]).toEqual([[], ['b.ts:betaOne']]);
    await checkChunkSearchIndex(db);
  });

  it('follows a write made through the chunk store', async () => {
    const store = new SqliteChunkStore(db);
    await store.replaceChunksForFile('a.ts', fileData('a.ts', 1, ['alphaOne', 'alphaTwo']).chunks);

    await store.replaceChunksForFile('a.ts', fileData('a.ts', 2, ['alphaTwo']).chunks);

    expect([await found('alphaOne'), await found('alphaTwo')]).toEqual([[], ['a.ts:alphaTwo']]);
    await checkChunkSearchIndex(db);
  });

  it('follows a row changed in place', async () => {
    await populateFile(db, fileData('a.ts', 1, ['alphaOne']));

    await db.updateTable('chunks').set({ content: 'function gammaOne() {}' }).where('file_path', '=', 'a.ts').execute();

    expect([await found('alphaOne'), await found('gammaOne')]).toEqual([[], ['a.ts:alphaOne']]);
    await checkChunkSearchIndex(db);
  });

  it('is left as it was by a write that is rolled back', async () => {
    await populateFile(db, fileData('a.ts', 1, ['alphaOne']));

    const failing = populateFile(db, fileData('a.ts', 2, ['alphaTwo', 'alphaTwo']));

    await expect(failing).rejects.toThrow(/UNIQUE/);
    expect([await found('alphaOne'), await found('alphaTwo')]).toEqual([['a.ts:alphaOne'], []]);
    await checkChunkSearchIndex(db);
  });

  it('is empty and usable after a rebuild clears it', async () => {
    await populateFile(db, fileData('a.ts', 1, ['alphaOne']));

    clearDerivedTables(dir);
    await populateFile(db, fileData('a.ts', 1, ['alphaTwo']));

    expect([await found('alphaOne'), await found('alphaTwo')]).toEqual([[], ['a.ts:alphaTwo']]);
    await checkChunkSearchIndex(db);
  });
});

// `mast signature` and the like open an index an older version wrote and may
// refresh one file in it, before anything rebuilds it.
describe('an index written before chunks had a key', () => {
  it('still finds a refreshed file, and not what it held before', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mast-chunk-search-old-'));
    const old = new Sqlite(join(dir, 'graph.db'));
    old.exec(`
      CREATE TABLE chunks (chunk_id TEXT PRIMARY KEY, file_path TEXT NOT NULL, start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL, content TEXT NOT NULL, chunk_type TEXT NOT NULL, symbol_name TEXT,
        parent_symbol TEXT, is_exported INTEGER NOT NULL DEFAULT 0, language TEXT NOT NULL, file_mtime REAL NOT NULL);
      CREATE VIRTUAL TABLE chunk_fts USING fts5(content, symbol_name UNINDEXED, chunk_id UNINDEXED,
        file_path UNINDEXED, tokenize = 'trigram');
      INSERT INTO chunks VALUES ('b.ts:betaOne', 'b.ts', 1, 1, 'function betaOne() {}', 'function', 'betaOne', NULL, 1, 'typescript', 1);
      INSERT INTO chunks VALUES ('a.ts:alphaOne', 'a.ts', 1, 1, 'function alphaOne() {}', 'function', 'alphaOne', NULL, 1, 'typescript', 1);
      INSERT INTO chunk_fts (rowid, content, symbol_name, chunk_id, file_path) VALUES
        (7, 'function alphaOne() {}', 'alphaOne', 'a.ts:alphaOne', 'a.ts'),
        (8, 'function betaOne() {}', 'betaOne', 'b.ts:betaOne', 'b.ts');`);
    old.close();
    const db = openDatabase(dir);

    await populateFile(db, fileData('a.ts', 2, ['alphaTwo']));

    const ids = async (name: string): Promise<string[]> => (await searchFts(db, name, { limit: 10 })).map((r) => r.chunk_id);
    expect([await ids('alphaOne'), await ids('alphaTwo'), await ids('betaOne')]).toEqual([[], ['a.ts:alphaTwo'], ['b.ts:betaOne']]);
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });
});
