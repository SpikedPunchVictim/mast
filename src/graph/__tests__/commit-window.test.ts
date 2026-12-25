import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommitWindow, CommitWindowLostError } from '../commit-window.js';
import { openDatabase, type Db } from '../db.js';

describe('CommitWindow', () => {
  let dir: string;
  let db: Db;
  let now: number;
  let locksHeld: number;
  let window: CommitWindow;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mast-commit-window-'));
    db = openDatabase(dir);
    now = 0;
    locksHeld = 0;
    window = new CommitWindow(db, {
      commitAfterMs: 100,
      now: () => now,
      inLock: async (work) => {
        locksHeld++;
        try { await work(); } finally { locksHeld--; }
      },
    });
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  const add = (path: string) => async (): Promise<void> => {
    await sql`insert into files (path, language, mtime) values (${path}, 'typescript', 1)`.execute(db);
  };
  /** What another process sees: only what is committed. */
  const committed = (): string[] => {
    const other = new Database(join(dir, 'graph.db'), { readonly: true });
    try {
      return other.prepare<[], { path: string }>('select path from files order by path').all().map((row) => row.path);
    } finally {
      other.close();
    }
  };

  it('keeps what is written uncommitted, under one lock, until the time is up', async () => {
    await window.run(add('a'));
    now = 99;
    await window.run(add('b'));
    await window.commitIfDue();

    expect({ committed: committed(), locksHeld }).toEqual({ committed: [], locksHeld: 1 });
  });

  it('commits all of it and lets go of the lock when the time is up', async () => {
    await window.run(add('a'));
    await window.run(add('b'));
    now = 100;
    await window.commitIfDue();

    expect({ committed: committed(), locksHeld }).toEqual({ committed: ['a', 'b'], locksHeld: 0 });
  });

  it('counts the time anew after a commit', async () => {
    await window.run(add('a'));
    now = 100;
    await window.commitIfDue();
    await window.run(add('b'));
    now = 199;
    await window.commitIfDue();

    expect(committed()).toEqual(['a']);
  });

  it('commits what is left when it is told to', async () => {
    await window.run(add('a'));
    await window.commit();

    expect({ committed: committed(), locksHeld }).toEqual({ committed: ['a'], locksHeld: 0 });
  });

  it('undoes only the work that failed', async () => {
    await window.run(add('a'));
    const failed = window.run(async () => {
      await add('half')();
      throw new Error('disk trouble');
    });
    await expect(failed).rejects.toThrow('disk trouble');
    await window.run(add('b'));
    await window.commit();

    expect(committed()).toEqual(['a', 'b']);
  });

  // SQLite ends the whole transaction by itself on a full disk, among others. The work
  // before it is gone too then, so this must not read as one failed file.
  it('says so when the whole transaction is gone and not only the failed work', async () => {
    await window.run(add('a'));
    const failed = window.run(async () => {
      await sql`rollback`.execute(db);
      throw new Error('disk full');
    });

    await expect(failed).rejects.toBeInstanceOf(CommitWindowLostError);
  });

  it('leaves nothing behind when it is abandoned', async () => {
    await window.run(add('a'));
    await window.abandon();

    expect({ committed: committed(), locksHeld }).toEqual({ committed: [], locksHeld: 0 });
  });

  it('takes in work done after `begin` alone', async () => {
    await window.begin();
    await add('a')();
    await window.commit();

    expect(committed()).toEqual(['a']);
  });

  it('fails when the lock cannot be had, and writes nothing', async () => {
    const locked = new CommitWindow(db, { commitAfterMs: 100, inLock: () => Promise.reject(new Error('held by another')) });

    await expect(locked.run(add('a'))).rejects.toThrow('held by another');
    expect(committed()).toEqual([]);
  });
});
