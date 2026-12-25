import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDatabase } from '../db.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mast-open-locked-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

// Two servers on a new index both switch it to WAL. SQLite does not wait for that lock,
// whatever the busy timeout is: it fails the second one at once (D357).
it('waits for a process that has the new database locked', async () => {
  const holder = spawn(process.execPath, ['-e', `
    const db = new (require(${JSON.stringify(createRequire(import.meta.url).resolve('better-sqlite3'))}))(${JSON.stringify(join(dir, 'graph.db'))});
    db.exec('CREATE TABLE held (a); BEGIN IMMEDIATE; INSERT INTO held VALUES (1)');
    console.log('locked');
    setTimeout(() => { db.exec('COMMIT'); db.close(); }, 300);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = once(holder, 'exit');
  await once(holder.stdout, 'data');

  const db = openDatabase(dir);

  expect(await db.selectFrom('files').selectAll().execute()).toEqual([]);
  await db.destroy();
  await ended;
});
