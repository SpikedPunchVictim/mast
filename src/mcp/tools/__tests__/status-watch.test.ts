// D158: a watch holds one OS watch per path it is responsible for, and until this
// existed nothing on any surface counted or reported what a watch holds. Six servers
// of 0.4.0 held 94,528 of this machine's 122,880 file handles between them, and every
// process on the machine stopped being able to open files.
//
// The field is this process's watch, so the interesting cases are the ones where there
// is no watch to report: a one-shot `mast query` never has one, and a server that has
// stopped watching no longer does. `null` and `0` must not be confused — zero would
// read as "a watch that holds nothing".

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolveConfig } from '../../../store/config.js';
import { runIndex } from '../../../indexer/index.js';
import { openDatabase, type Db } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import type { AppContext, WatchReport } from '../../context.js';
import { registerStatusTool } from '../status.js';

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;

let dir: string | undefined;
let db: Db | undefined;

afterEach(async () => {
  if (db !== undefined) await db.destroy();
  db = undefined;
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/**
 * A real index, so the status handler has a graph to read, with whatever watch the
 * caller names. Returns the call itself rather than its answer, so a test can ask
 * twice of one context.
 */
async function statusCall(watch?: WatchReport, refreshesOnQuery = false): Promise<() => Promise<Record<string, unknown>>> {
  dir = mkdtempSync(join(tmpdir(), 'mast-status-watch-'));
  writeFileSync(join(dir, 'a.ts'), 'export function ok(): number { return 1; }\n');
  const config = resolveConfig({ projectRoot: dir });
  await runIndex(config, { incremental: false });

  let handler: Handler | null = null;
  const server = {
    tool(_n: string, _d: string, _s: unknown, h: Handler) { handler = h; },
  } as unknown as McpServer;
  db = openDatabase(config.resolved_state_dir);
  const ctx: AppContext = {
    db,
    chunkStore: new SqliteChunkStore(db),
    config,
    sessionId: 'status-watch-test',
    ...(watch !== undefined ? { watch } : {}),
    refreshesOnQuery,
  };
  registerStatusTool(server, ctx);
  if (handler === null) throw new Error('status tool not registered');
  const call = handler as Handler;
  return async () => JSON.parse((await call({})).content[0]!.text) as Record<string, unknown>;
}

describe('mast_status reports what the watch holds (D158)', () => {
  it('reports the number of paths the watch is responsible for', async () => {
    const status = await statusCall({ watchedPathCount: () => 13985 });

    expect((await status()).watched_paths).toBe(13985);
  });

  it('reports null, not zero, in a process that holds no watch', async () => {
    // The one-shot CLI path (`mast query mast_status`) wires no watch, deliberately.
    const status = await statusCall();

    expect((await status()).watched_paths).toBeNull();
  });

  it('reads it at call time, so a stopped watch reports null', async () => {
    let held: number | null = 221;
    const status = await statusCall({ watchedPathCount: () => held });

    expect((await status()).watched_paths).toBe(221);

    // A watcher stopped by shutdown leaves the context in place; the answer changes.
    held = null;
    expect((await status()).watched_paths).toBeNull();
  });

  it.each([
    ['watch', { watchedPathCount: (): number | null => 1 }, false],
    ['lazy', { watchedPathCount: (): number | null => null }, true],
    [null, undefined, false],
  ] as const)('says how the index follows the files: %s', async (mode, watch, refreshesOnQuery) => {
    const status = await statusCall(watch, refreshesOnQuery);

    expect((await status()).watch_mode).toBe(mode);
  });
});
