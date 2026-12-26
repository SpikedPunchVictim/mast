import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SqliteDatabase, SqliteStatement } from 'kysely';
import { openDatabase, sql } from '../db.js';
import { withCachedStatements } from '../statement-cache.js';

/** Records what it is asked to compile; every statement it returns is a new object. */
class RecordingDatabase implements SqliteDatabase {
  readonly compiled: string[] = [];
  closed = false;

  prepare(text: string): SqliteStatement {
    this.compiled.push(text);
    return {
      reader: true,
      all: () => [],
      run: () => ({ changes: 0, lastInsertRowid: 0 }),
      iterate: () => [][Symbol.iterator](),
    };
  }

  close(): void {
    this.closed = true;
  }
}

describe('withCachedStatements', () => {
  it.each(['select 1', 'SELECT 1', '\n  SELECT 1', 'insert into t values (?)', 'update t set a = ?', 'delete from t', 'with x as (select 1) select * from x'])(
    'compiles %j once',
    (text) => {
      const inner = new RecordingDatabase();
      const db = withCachedStatements(inner, 10);

      const first = db.prepare(text);

      expect(db.prepare(text)).toBe(first);
      expect(inner.compiled).toEqual([text]);
    },
  );

  // SQLite applies some pragmas while it compiles them, so a kept statement is
  // not the same thing as a fresh one.
  it.each(['pragma busy_timeout = 200', 'PRAGMA cache_size', 'begin', 'create table t (a)'])(
    'compiles %j every time',
    (text) => {
      const inner = new RecordingDatabase();
      const db = withCachedStatements(inner, 10);

      db.prepare(text);
      db.prepare(text);

      expect(inner.compiled).toEqual([text, text]);
    },
  );

  it('drops the statement used longest ago when it is full', () => {
    const inner = new RecordingDatabase();
    const db = withCachedStatements(inner, 2);
    db.prepare('select 1');
    db.prepare('select 2');
    db.prepare('select 1');

    db.prepare('select 3');
    db.prepare('select 1');
    db.prepare('select 2');

    expect(inner.compiled).toEqual(['select 1', 'select 2', 'select 3', 'select 2']);
  });

  it('closes the database it wraps', () => {
    const inner = new RecordingDatabase();

    withCachedStatements(inner, 2).close();

    expect(inner.closed).toBe(true);
  });
});

describe('openDatabase', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it('answers a repeated query from the rows as they are now, on its own parameters', async () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-statement-cache-'));
    const db = openDatabase(dir);
    const add = (path: string) =>
      sql`INSERT INTO files (path, language, mtime) VALUES (${path}, 'typescript', 1)`.execute(db);
    const count = async (path: string) =>
      (await sql<{ n: number }>`SELECT count(*) AS n FROM files WHERE path = ${path}`.execute(db)).rows[0]?.n;

    const before = await count('a.ts');
    await add('a.ts');
    const after = [await count('a.ts'), await count('b.ts')];
    await db.destroy();

    expect([before, ...after]).toEqual([0, 1, 0]);
  });
});
