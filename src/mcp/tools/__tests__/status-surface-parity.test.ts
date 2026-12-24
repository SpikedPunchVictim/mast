// `mast status` (CLI) and `mast_status` (MCP) answer the same question and must
// give the same answer.
//
// They did not. The CLI computes freshness from `file_manifest.json` —
// `diffManifest` over a fresh walk, counting stale + added + deleted. The MCP
// tool called `countStaleFiles`, which enumerated the `files` TABLE and stat'd
// each row. A file that exists on disk and was never indexed is in no row, so
// it was structurally invisible: add one file to a project and the CLI reported
// `stale_files: 1, index_fresh: false` while the MCP tool reported
// `stale_files: 0, index_fresh: true` against the same index, in the same
// instant.
//
// This is the surface an agent reads. `.claude/CLAUDE.md` instructs agents to
// call `mast_status` at session start to confirm the index is fresh, so the
// half that was wrong is the half that gets asked.
//
// The two surfaces now share one producer (`indexer/freshness.ts`). This file
// asserts the agreement rather than either implementation, so a future
// divergence fails here regardless of which side moves.

import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolveConfig } from '../../../store/config.js';
import { runIndex } from '../../../indexer/index.js';
import { openDatabase } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import { buildStatus } from '../../../cli/status.js';
import { extractFile } from '../../../ast/extract.js';
import type { AppContext } from '../../context.js';
import { registerStatusTool } from '../status.js';
import { stalePathsSample, STALE_PATHS_CAP, type IndexFreshness } from '../../../indexer/freshness.js';

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;

/** The `{changed, unindexed, deleted}` split both surfaces publish beside the total. */
type Breakdown = { changed: number; unindexed: number; deleted: number };

/** The paths behind each count, which both surfaces publish beside the split. */
type Paths = { changed: string[]; unindexed: string[]; deleted: string[] };

/** Call the registered `mast_status` handler and parse its JSON payload. */
async function callMcpStatus(config: ReturnType<typeof resolveConfig>): Promise<{
  stale_files: number; index_fresh: boolean; freshness_cause: string | null;
  stale_breakdown: Breakdown; stale_paths: Paths; chunk_count: number;
}> {
  const db = openDatabase(config.resolved_state_dir);
  try {
    let handler: Handler | null = null;
    const server = {
      tool(_n: string, _d: string, _s: unknown, h: Handler) { handler = h; },
    } as unknown as McpServer;
    const ctx: AppContext = {
      db,
      chunkStore: new SqliteChunkStore(db),
      config,
      sessionId: 'status-parity-test',
    };
    registerStatusTool(server, ctx);
    if (handler === null) throw new Error('status tool not registered');
    const res = await (handler as Handler)({});
    const parsed = JSON.parse(res.content[0]!.text) as Record<string, unknown>;
    // Only the freshness fields are compared — the two surfaces legitimately
    // differ elsewhere (the CLI carries `initialised`, the MCP tool carries
    // `state_dir`), and comparing whole payloads would assert a parity neither
    // is supposed to have. `stale_breakdown` is included because publishing it
    // on one surface and not the other is exactly the divergence this file
    // exists to catch — D035 in a new currency.
    return {
      stale_files: parsed['stale_files'] as number,
      index_fresh: parsed['index_fresh'] as boolean,
      freshness_cause: parsed['freshness_cause'] as string | null,
      stale_breakdown: parsed['stale_breakdown'] as Breakdown,
      stale_paths: parsed['stale_paths'] as Paths,
      chunk_count: parsed['chunk_count'] as number,
    };
  } finally {
    await db.destroy();
  }
}

/** Both surfaces, reduced to the three fields they are supposed to agree on. */
async function bothSurfaces(config: ReturnType<typeof resolveConfig>, projectRoot: string): Promise<{
  cli: {
    stale_files: number | null; index_fresh: boolean; freshness_cause: string | null;
    stale_breakdown: Breakdown | null; stale_paths: Paths | null; chunk_count: number | null;
  };
  mcp: {
    stale_files: number; index_fresh: boolean; freshness_cause: string | null;
    stale_breakdown: Breakdown; stale_paths: Paths; chunk_count: number;
  };
}> {
  const mcp = await callMcpStatus(config);
  const cli = await buildStatus({ path: projectRoot });
  return {
    cli: {
      stale_files: cli.stale_files,
      index_fresh: cli.index_fresh,
      freshness_cause: cli.freshness_cause,
      stale_breakdown: cli.stale_breakdown,
      stale_paths: cli.stale_paths === null ? null : {
        changed: [...cli.stale_paths.changed],
        unindexed: [...cli.stale_paths.unindexed],
        deleted: [...cli.stale_paths.deleted],
      },
      chunk_count: cli.chunk_count,
    },
    mcp,
  };
}

let dir: string;
afterEach(() => { if (dir !== undefined) rmSync(dir, { recursive: true, force: true }); });

/** One indexed file, freshly and successfully indexed. */
async function seedIndexed(): Promise<ReturnType<typeof resolveConfig>> {
  dir = mkdtempSync(join(tmpdir(), 'mast-status-parity-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'good.ts'), 'export function good(): number { return 1; }\n');
  const config = resolveConfig({ projectRoot: dir });
  await runIndex(config, { incremental: false });
  return config;
}

describe('mast status and mast_status agree', () => {
  it('on a freshly indexed project', async () => {
    const config = await seedIndexed();
    const { cli, mcp } = await bothSurfaces(config, dir);

    expect(mcp).toEqual(cli);
    expect(cli.index_fresh).toBe(true);
  });

  it('after a file is added and never indexed', async () => {
    const config = await seedIndexed();
    writeFileSync(join(dir, 'src', 'brand-new.ts'), 'export function fresh(): number { return 2; }\n');

    const { cli, mcp } = await bothSurfaces(config, dir);

    expect(mcp).toEqual(cli);
    expect(cli.index_fresh).toBe(false);
    expect(cli.stale_files).toBe(1);
    expect(cli.stale_paths).toEqual({ changed: [], unindexed: ['src/brand-new.ts'], deleted: [] });
  });

  it('after an indexed file is edited', async () => {
    const config = await seedIndexed();
    // The manifest stores whole seconds; advance past it so the edit is
    // unambiguously newer rather than racing the stamp.
    await new Promise((r) => setTimeout(r, 1_100));
    writeFileSync(join(dir, 'src', 'good.ts'), 'export function good(): number { return 999; }\n');

    const { cli, mcp } = await bothSurfaces(config, dir);

    expect(mcp).toEqual(cli);
    expect(cli.index_fresh).toBe(false);
    expect(cli.stale_paths).toEqual({ changed: ['src/good.ts'], unindexed: [], deleted: [] });
  });

  it('after an indexed file is deleted', async () => {
    const config = await seedIndexed();
    rmSync(join(dir, 'src', 'good.ts'));

    const { cli, mcp } = await bothSurfaces(config, dir);

    expect(mcp).toEqual(cli);
    expect(cli.index_fresh).toBe(false);
    expect(cli.stale_paths).toEqual({ changed: [], unindexed: [], deleted: ['src/good.ts'] });
  });

  it('after a file failed to index — the hole #2 leaves behind is visible on both', async () => {
    dir = mkdtempSync(join(tmpdir(), 'mast-status-parity-'));
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'good.ts'), 'export function good(): number { return 1; }\n');
    writeFileSync(join(dir, 'src', 'doomed.ts'), 'export function doomed(): number { return 2; }\n');
    const config = resolveConfig({ projectRoot: dir });

    const failing: typeof extractFile = (path, ...rest) => {
      if (path.endsWith('doomed.ts')) throw new Error('simulated extract failure');
      return extractFile(path, ...rest);
    };
    await runIndex(config, { incremental: false, extractFileFn: failing });

    const { cli, mcp } = await bothSurfaces(config, dir);

    expect(mcp).toEqual(cli);
    // Not fresh: one file on disk is absent from the index. Reporting fresh
    // here is the severity-zero case — a caller cannot tell the difference
    // between "not in the codebase" and "never made it into the index".
    expect(cli.index_fresh).toBe(false);
    expect(cli.stale_files).toBe(1);
  });
});

describe('the chunk count', () => {
  /** The chunks in the index, which is what the number is of. */
  async function chunksStored(config: ReturnType<typeof resolveConfig>): Promise<number> {
    const db = openDatabase(config.resolved_state_dir);
    try {
      return await new SqliteChunkStore(db).chunkCount();
    } finally {
      await db.destroy();
    }
  }

  const stampOf = (config: ReturnType<typeof resolveConfig>): Record<string, unknown> =>
    JSON.parse(readFileSync(join(config.resolved_state_dir, 'index.json'), 'utf-8')) as Record<string, unknown>;

  it('is counted when asked for, since a file read again on its own does not update index.json', async () => {
    const config = await seedIndexed();
    writeFileSync(join(config.resolved_state_dir, 'index.json'), JSON.stringify({ ...stampOf(config), chunk_count: 999 }));

    const { cli, mcp } = await bothSurfaces(config, dir);

    expect([cli.chunk_count, mcp.chunk_count]).toEqual([await chunksStored(config), await chunksStored(config)]);
  });

  it('in index.json follows files that are added, edited and deleted', async () => {
    const config = await seedIndexed();
    writeFileSync(join(dir, 'src', 'two.ts'), 'export function two(): number { return 2; }\nexport class Pair {}\n');
    writeFileSync(join(dir, 'src', 'three.ts'), 'export function three(): number { return 3; }\n');
    await runIndex(config, { incremental: true });
    writeFileSync(join(dir, 'src', 'two.ts'), 'export function two(): number { return 22; }\nexport class Pair {}\nexport class Third {}\n');
    rmSync(join(dir, 'src', 'good.ts'));

    await runIndex(config, { incremental: true });

    expect(stampOf(config)['chunk_count']).toBe(await chunksStored(config));
  });
});

describe('stalePathsSample', () => {
  const paths = (n: number): string[] =>
    Array.from({ length: n }, (_, i) => `src/f${String(i).padStart(3, '0')}.ts`);
  const freshness = (unindexed: string[]): IndexFreshness => ({
    stale: 0, unindexed: unindexed.length, deleted: 0, pendingEdgeRepairs: 0, total: unindexed.length, walked: unindexed.length,
    paths: { changed: [], unindexed, deleted: [] },
  });

  it('caps each category, so an index built for another tree does not print thousands of paths', () => {
    const sample = stalePathsSample(freshness(paths(STALE_PATHS_CAP + 5)));

    expect(sample.unindexed).toEqual(paths(STALE_PATHS_CAP));
  });

  it('returns every path when a category is at the cap', () => {
    const sample = stalePathsSample(freshness(paths(STALE_PATHS_CAP)));

    expect(sample.unindexed).toHaveLength(STALE_PATHS_CAP);
  });
});
