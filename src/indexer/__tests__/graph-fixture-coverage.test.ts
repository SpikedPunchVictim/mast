import { describe, it, expect } from 'vitest';
import { rmSync } from 'node:fs';
import { sql } from 'kysely';
import { openDatabase } from '../../graph/db.js';
import {
  configFor, expectGraphEqualsFullIndex, indexFull, makeProject, writeFiles,
  DUMPED_TABLES, TABLES_WITHOUT_ROWS,
} from './graph-fixture.js';

const PROJECT = {
  'tsconfig.json': '{"include":["src"]}',
  'src/a.ts': 'export function f(): number { return 1; }\n',
};

/** A project indexed once, with `mutate` free to change the stored graph as it likes. */
async function withIndexedProject(mutate: (stateDir: string) => Promise<void>): Promise<void> {
  const projectDir = makeProject('fixture-coverage');
  try {
    writeFiles(projectDir, PROJECT);
    await indexFull(projectDir);
    await mutate(configFor(projectDir).resolved_state_dir);
    // The comparison is required to see the change, so it must reject, not resolve.
    await expect(expectGraphEqualsFullIndex(projectDir)).rejects.toThrow();
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
}

/** Runs `edit` against the index, in a database of its own. */
async function mutateIndex(stateDir: string, edit: (db: ReturnType<typeof openDatabase>) => Promise<void>): Promise<void> {
  const db = openDatabase(stateDir);
  try {
    await edit(db);
  } finally {
    await db.destroy();
  }
}

/**
 * Until 2026-10-15 `dumpGraph` and `dumpStoredRows` read no row of `module_augmentations`,
 * `chunk_fts` or `identifier_fts`, so a row of any of them that a run left behind — or
 * never wrote — passed the comparison the whole incremental suite rests on, which is what
 * D229 found in the sibling dump in `eval-suite/replay-check.mjs`.
 */
describe('the row dumps see every table an index writes', () => {
  it('sees a chunk_fts row that a full index would have', async () => {
    await withIndexedProject((stateDir) => mutateIndex(stateDir, async (db) => {
      await sql`DELETE FROM chunk_fts`.execute(db);
    }));
  });

  it('sees an identifier_fts row that a full index would have', async () => {
    await withIndexedProject((stateDir) => mutateIndex(stateDir, async (db) => {
      await sql`DELETE FROM identifier_fts`.execute(db);
    }));
  });

  it('sees an augmented module a full index would not have', async () => {
    await withIndexedProject((stateDir) => mutateIndex(stateDir, async (db) => {
      await sql`
        INSERT INTO module_augmentations (file_id, module, module_path, name)
        SELECT id, './ghost', 'ghost.ts', 'Ghost' FROM files LIMIT 1`.execute(db);
    }));
  });
});

/**
 * The three above are one shape, and a fourth table would go the same way. The schema's own
 * inventory is the thing to check against, so a table added to it fails here until the pair
 * says what it does about it — the same guard `verdictOf` carries for the replay check.
 */
describe('the tables of the schema', () => {
  /** The schema's tables, FTS5's shadow tables and SQLite's own left out. */
  async function schemaTables(): Promise<string[]> {
    const projectDir = makeProject('schema-tables');
    try {
      writeFiles(projectDir, PROJECT);
      await indexFull(projectDir);
      const db = openDatabase(configFor(projectDir).resolved_state_dir);
      try {
        const rows = (await sql<{ name: string; sql: string | null }>`
          SELECT name, sql FROM sqlite_master WHERE type = 'table'`.execute(db)).rows;
        const virtual = rows.filter((r) => (r.sql ?? '').startsWith('CREATE VIRTUAL TABLE')).map((r) => r.name);
        return rows
          .map((r) => r.name)
          .filter((name) => !name.startsWith('sqlite_'))
          .filter((name) => !virtual.includes(name) && !virtual.some((v) => name.startsWith(`${v}_`)))
          .sort();
      } finally {
        await db.destroy();
      }
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  }

  it('are all dumped by the pair, or named as read by it', async () => {
    const unknown = (await schemaTables()).filter(
      (name) => !DUMPED_TABLES.includes(name) && !(name in TABLES_WITHOUT_ROWS),
    );

    expect(unknown).toEqual([]);
  });

  // Without this the test above passes on a schema of no tables, which is how a check of
  // this shape reads as green when it has read nothing (D232).
  it('are found by the test above', async () => {
    const tables = await schemaTables();

    expect(tables).toContain('files');
    expect(tables.length).toBeGreaterThan(15);
  });

  it('have no table in both lists, which would let a dumped table be read as one left out', () => {
    expect(DUMPED_TABLES.filter((table) => table in TABLES_WITHOUT_ROWS)).toEqual([]);
  });
});
