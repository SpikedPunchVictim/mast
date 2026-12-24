import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { openDatabase, type Db } from '../db.js';
import { runIndex } from '../../indexer/index.js';
import { configFor, editFile, indexFull, makeProject, writeFiles } from '../../indexer/__tests__/graph-fixture.js';

// ---------------------------------------------------------------------------
// A file that names a type of a re-written file is not re-written itself, but
// its stored types point at rows the write deletes. With no time left for
// repairs (budget 0) those files stay waiting, and a chained call placed
// meanwhile reads the types they own
// (adr/proposals/lazy-worktree-freshness/spikes/s05-query-scope).
// ---------------------------------------------------------------------------

const TYPE_FILE = `export class Engine { start(): void {} }\nexport interface Ref<T> { get(): T }\nexport declare function make<T>(name: string): Ref<T>;\n`;

/** Moved down a line, with `make` changed: if others saw no change, no file would have to wait. */
const TYPE_FILE_EDITED = `// moved down a line\n${TYPE_FILE.replace('name: string', 'name: string | number')}`;

const FILES = {
  'src/engine.ts': TYPE_FILE,
  'src/car.ts': `import { Engine } from './engine.js';\nexport class Car { engine: Engine = new Engine(); }\nexport interface Garage { spare(): Promise<Engine>; }\n`,
  'src/turbo.ts': `import { Engine, type Ref } from './engine.js';\nexport class Turbo extends Engine {}\nexport class Slot implements Ref<string> { get(): string { return ''; } }\n`,
  'src/shared.ts': `import { Engine, make } from './engine.js';\nexport const typed: Engine = new Engine();\nexport const made = make<Engine>('engine');\nexport const start = typed.start.bind(typed);\n`,
};

/** Every stored type and parent, one text per table, by name, so that two sets of row ids compare equal. */
async function storedTypes(db: Db): Promise<string[]> {
  const members = await sql`SELECT o.name AS owner, m.member, m.is_static, m.is_call, m.awaited, m.is_self, m.argument, m.type_argument, m.part, t.name AS type
    FROM member_types m JOIN symbols o ON o.id = m.owner_id JOIN symbols t ON t.id = m.type_id ORDER BY 1, 2, 4`.execute(db);
  const constants = await sql`SELECT c.name, t.name AS type FROM constant_types c LEFT JOIN symbols t ON t.id = c.type_id ORDER BY 1`.execute(db);
  const made = await sql`SELECT c.name, c.is_exported, k.name AS maker, t.name AS type FROM made_constants c JOIN symbols k ON k.id = c.maker_id JOIN symbols t ON t.id = c.type_id ORDER BY 1`.execute(db);
  const bound = await sql`SELECT c.name, c.is_exported, c.member, t.name AS type FROM bound_constants c JOIN symbols t ON t.id = c.type_id ORDER BY 1`.execute(db);
  const parents = await sql`SELECT s.name AS child, e.edge_type, e.resolution, t.name AS type FROM edges e JOIN symbols s ON s.id = e.from_id JOIN symbols t ON t.id = e.to_id WHERE e.edge_type IN ('EXTENDS', 'IMPLEMENTS') ORDER BY 1`.execute(db);
  return [members, constants, made, bound, parents].map(({ rows }) => JSON.stringify(rows, null, 1));
}

describe('the types unchanged files store, after the file that declares them is re-written', () => {
  let dir: string;

  async function read(): Promise<string[]> {
    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      return await storedTypes(db);
    } finally {
      await db.destroy();
    }
  }

  beforeEach(async () => {
    dir = makeProject('stored-type-pointers');
    writeFiles(dir, FILES);
    await indexFull(dir);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('are stored in all five places by the fixture', async () => {
    const tables = await read();

    expect(tables.map((rows) => rows.includes('"type": "Engine"'))).toEqual([true, true, true, true, true]);
  });

  it('still point at the type while the files wait to be resolved again', async () => {
    const before = await read();
    editFile(dir, 'src/engine.ts', TYPE_FILE_EDITED);

    const result = await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });

    expect(result.edgeRepairsPending).toBeGreaterThan(0);
    expect(await read()).toEqual(before);
  });

  it('let a changed file place a call to an inherited member while the subclass waits', async () => {
    writeFiles(dir, { 'src/user.ts': `export {};\n` });
    await runIndex(configFor(dir), { incremental: true });
    editFile(dir, 'src/engine.ts', TYPE_FILE_EDITED);
    editFile(dir, 'src/user.ts', `import { Turbo } from './turbo.js';\nexport function go(t: Turbo): void { t.start(); }\n`);

    await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });

    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      const calls = await sql`SELECT t.name FROM edges e JOIN symbols s ON s.id = e.from_id JOIN symbols t ON t.id = e.to_id WHERE s.name = 'go'`.execute(db);
      expect(calls.rows).toEqual([{ name: 'Engine.start' }]);
    } finally {
      await db.destroy();
    }
  });

  it('keep the order a type names its parents in, which decides whose member is inherited', async () => {
    writeFiles(dir, {
      'src/first.ts': `export interface First { run(): void }\n`,
      'src/second.ts': `export interface Second { run(): void }\n`,
      'src/dual.ts': `import type { First } from './first.js';\nimport type { Second } from './second.js';\nexport interface Dual extends First, Second {}\n`,
    });
    await runIndex(configFor(dir), { incremental: true });
    editFile(dir, 'src/first.ts', `// moved down a line\nexport interface First { run(): void }\n`);

    await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });

    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      const parents = await sql`SELECT t.name FROM edges e JOIN symbols s ON s.id = e.from_id JOIN symbols t ON t.id = e.to_id WHERE s.name = 'Dual' ORDER BY e.rowid`.execute(db);
      expect(parents.rows).toEqual([{ name: 'First' }, { name: 'Second' }]);
    } finally {
      await db.destroy();
    }
  });

  it('are dropped when the re-written file no longer declares the type', async () => {
    editFile(dir, 'src/engine.ts', TYPE_FILE.replaceAll('Engine', 'Motor'));

    await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });

    expect((await read()).join()).not.toContain('"type": "Engine"');
  });
});
