import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractFile } from '../../ast/extract.js';
import { openDatabase, type Db } from '../../graph/db.js';
import { checkAndRefreshIfStale, findStaleFiles } from '../../mcp/staleness.js';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { measureFreshness } from '../freshness.js';
import { runIndex } from '../index.js';

// ---------------------------------------------------------------------------
// T-6 of ADR 024: an edit that keeps a file's size and puts its mtime back
// changes only its ctime, and a stamp of mtime alone calls it unchanged.
// ---------------------------------------------------------------------------

const TARGET = 'target.ts';
const BEFORE = 'export function aaaa(): number { return 1; }\n';
const SAME_SIZE = 'export function bbbb(): number { return 1; }\n';
/** 2020-01-01: old enough that no stamp counts as too recent to trust. */
const LONG_AGO = 1_577_836_800;

describe('a file whose mtime and size say nothing changed', () => {
  let dir: string;
  let config: ResolvedConfig;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-stamp-'));
    write(BEFORE);
    config = resolveConfig({ projectRoot: dir });
    await runIndex(config, { incremental: false });
    db = openDatabase(config.resolved_state_dir);
  });

  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  function write(content: string): void {
    writeFileSync(join(dir, TARGET), content);
    utimesSync(join(dir, TARGET), LONG_AGO, LONG_AGO);
  }

  async function symbolNames(): Promise<string[]> {
    return (await db.selectFrom('symbols').select('name').execute()).map((r) => r.name);
  }

  async function row(): Promise<{ mtime: number; ctime: number | null; size: number | null; content_hash: string | null }> {
    return db.selectFrom('files').select(['mtime', 'ctime', 'size', 'content_hash']).where('path', '=', TARGET).executeTakeFirstOrThrow();
  }

  it('stores the hash git gives the same bytes', async () => {
    const expected = execFileSync('git', ['hash-object', '--no-filters', join(dir, TARGET)], { encoding: 'utf-8' }).trim();

    expect((await row()).content_hash).toBe(expected);
  });

  it('is indexed again by an incremental run when its content changed', async () => {
    write(SAME_SIZE);

    await runIndex(config, { incremental: true });

    expect(await symbolNames()).toEqual(['bbbb']);
  });

  it('is reported changed by the status surfaces', async () => {
    write(SAME_SIZE);

    expect((await measureFreshness(config, db)).paths.changed).toEqual([TARGET]);
  });

  it('is flagged stale on a search result', async () => {
    write(SAME_SIZE);

    expect([...await findStaleFiles(db, config, [TARGET])]).toEqual([TARGET]);
  });

  it('is parsed again by a tool that refreshes the file it reads', async () => {
    write(SAME_SIZE);

    const outcome = await checkAndRefreshIfStale(db, config, TARGET, (await row()).mtime);

    expect(outcome.refreshed).toBe(true);
    expect(await symbolNames()).toEqual(['bbbb']);
  });

  it('is not called changed when only its ctime moved', async () => {
    chmodSync(join(dir, TARGET), 0o600);

    expect((await measureFreshness(config, db)).stale).toBe(0);
    expect((await findStaleFiles(db, config, [TARGET])).size).toBe(0);
  });

  it('is not parsed when its bytes are the stored ones under a new mtime', async () => {
    utimesSync(join(dir, TARGET), LONG_AGO + 60, LONG_AGO + 60);
    let parsed = 0;

    const result = await runIndex(config, {
      incremental: true,
      extractFileFn: (...args) => { parsed++; return extractFile(...args); },
    });

    expect({ parsed, skipped: result.filesSkipped }).toEqual({ parsed: 0, skipped: 1 });
    expect((await row()).mtime).toBe(LONG_AGO + 60);
  });

  it('takes the new ctime once a run has compared the content', async () => {
    chmodSync(join(dir, TARGET), 0o600);
    const { ctimeMs } = statSync(join(dir, TARGET));
    await new Promise((resolve) => setTimeout(resolve, 80));

    await runIndex(config, { incremental: true });

    expect((await row()).ctime).toBe(ctimeMs / 1_000);
  });
});
