import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractFile } from '../../ast/extract.js';
import { openDatabase, type Db } from '../../graph/db.js';
import { populateFile } from '../../graph/populate.js';
import { checkAndRefreshIfStale, findStaleFiles } from '../../mcp/staleness.js';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { measureFreshness } from '../freshness.js';
import { runIndex } from '../index.js';

// ---------------------------------------------------------------------------
// D323 — `cp -p`, `mv`, `tar` and `rsync -t` put different content at a path
// under an OLDER mtime. Every staleness rule asked "is the disk newer?", so the
// replacement was never indexed and every surface reported the index fresh.
// ---------------------------------------------------------------------------

const TARGET = 'target.ts';
const OLD = 'export function beforeSwap(): number { return 1; }\n';
const REPLACEMENT = 'export function afterSwap(): string { return "two"; }\n';
/** 2020-01-01, in unix seconds: earlier than any stamp a test run writes. */
const LONG_AGO = 1_577_836_800;

describe('a file replaced by different content with an older mtime (D323)', () => {
  let dir: string;
  let config: ResolvedConfig;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-d323-'));
    writeFileSync(join(dir, TARGET), OLD);
    config = resolveConfig({ projectRoot: dir });
    await runIndex(config, { incremental: false });
    db = openDatabase(config.resolved_state_dir);
  });

  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  function replaceWith(content: string): void {
    writeFileSync(join(dir, TARGET), content);
    utimesSync(join(dir, TARGET), LONG_AGO, LONG_AGO);
  }

  async function symbolNames(): Promise<string[]> {
    return (await db.selectFrom('symbols').select('name').execute()).map((r) => r.name);
  }

  async function storedMtime(): Promise<number> {
    return (await db.selectFrom('files').select('mtime').where('path', '=', TARGET).executeTakeFirstOrThrow()).mtime;
  }

  it.each([{ incremental: true }, { incremental: false }])('is re-indexed by runIndex($incremental)', async ({ incremental }) => {
    replaceWith(REPLACEMENT);

    await runIndex(config, { incremental });

    expect(await symbolNames()).toEqual(['afterSwap']);
  });

  it('is counted as changed by measureFreshness', async () => {
    replaceWith(REPLACEMENT);

    const freshness = await measureFreshness(config, db);

    expect(freshness.paths.changed).toEqual([TARGET]);
  });

  it('is flagged stale by findStaleFiles', async () => {
    replaceWith(REPLACEMENT);

    expect(await findStaleFiles(db, config, [TARGET])).toEqual(new Set([TARGET]));
  });

  it('is re-parsed by the query-time refresh', async () => {
    replaceWith(REPLACEMENT);

    await checkAndRefreshIfStale(db, config, TARGET, await storedMtime());

    expect(await symbolNames()).toEqual(['afterSwap']);
  });

  it('reads fresh after an incremental run when only its mtime moved back', async () => {
    replaceWith(OLD);

    await runIndex(config, { incremental: true });

    expect((await measureFreshness(config, db)).total).toBe(0);
  });

  // The other side of the write guard (F12): the row moved while this writer was
  // parsing, so its older parse must still lose to the newer one.
  it('does not let a write replace a newer row that landed after it looked', async () => {
    const observed = await storedMtime();
    const path = join(dir, TARGET);
    const slow = extractFile(path, dir, 0, 100);
    writeFileSync(path, REPLACEMENT);
    utimesSync(path, observed + 10, observed + 10);
    await checkAndRefreshIfStale(db, config, TARGET, observed);

    const { written } = await populateFile(
      db,
      { filePath: TARGET, ...slow, mtime: observed + 5 },
      { replacesMtime: observed },
    );

    expect({ written, names: await symbolNames() }).toEqual({ written: false, names: ['afterSwap'] });
  });

  it('keeps a newer stamp that a concurrent refresh wrote for content this run found unchanged', async () => {
    const path = join(dir, TARGET);
    // Other bytes with the same chunks: equal bytes are not parsed at all.
    writeFileSync(path, `${OLD}\n`);
    const newer = statSync(path).mtimeMs / 1_000 + 20;
    utimesSync(path, newer - 10, newer - 10);

    await runIndex(config, {
      incremental: true,
      extractFileFn: (...args) => {
        const result = extractFile(...args);
        // Stands for the refresh: it stamps the row between this parse and its write.
        void db.updateTable('files').set({ mtime: newer }).where('path', '=', TARGET).execute();
        return result;
      },
    });

    expect(await storedMtime()).toBe(newer);
  });
});
