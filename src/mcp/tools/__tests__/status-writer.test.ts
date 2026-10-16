// mast_status names the writer (ADR 021, decision 6): the pid, start time and
// versions recorded in writer.json, and whether the server answering is that
// writer, so a user looking for a stray server knows which pid it is.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolveConfig } from '../../../store/config.js';
import { runIndex } from '../../../indexer/index.js';
import { openDatabase, type Db } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import { createFileWriterLease, WRITER_RECORD_FILE } from '../../../store/writer-lease.js';
import { CLI_VERSION } from '../../../cli/version.js';
import type { AppContext } from '../../context.js';
import { registerStatusTool } from '../status.js';

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;

function mockServer() {
  let handler: Handler | null = null;
  const server = {
    tool(_n: string, _d: string, _s: unknown, h: Handler) { handler = h; },
  } as unknown as McpServer;
  return {
    server,
    async call(): Promise<Record<string, unknown>> {
      if (handler === null) throw new Error('status tool not registered');
      const res = await handler({});
      return JSON.parse(res.content[0]!.text) as Record<string, unknown>;
    },
  };
}

/** What a holder of this build records. Read from the manifest, so a version bump does not break it. */
const RECORD = { started_at: '2026-10-14T09:00:00.000Z', mast_version: CLI_VERSION, schema_version: '1.4.0' };

describe('mast_status reports the writer', () => {
  let dir: string;

  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  /**
   * A real index, so the status handler has a graph.db to read, and a held lease
   * whose writer.json is replaced by the given text (null removes it): status
   * believes the record only while the lease is held.
   */
  async function statusWithWriterFile(writerJson: string | null): Promise<Record<string, unknown>> {
    dir = mkdtempSync(join(tmpdir(), 'mast-status-writer-'));
    writeFileSync(join(dir, 'a.ts'), 'export function ok(): number { return 1; }\n');
    const config = resolveConfig({ projectRoot: dir });
    await runIndex(config, { incremental: false });
    const lease = createFileWriterLease({ stateDir: config.resolved_state_dir, identity: RECORD });
    await lease.tryAcquire();
    const recordPath = join(config.resolved_state_dir, WRITER_RECORD_FILE);
    if (writerJson === null) rmSync(recordPath);
    else writeFileSync(recordPath, writerJson);

    const db: Db = openDatabase(config.resolved_state_dir);
    try {
      const ctx: AppContext = {
        db,
        chunkStore: new SqliteChunkStore(db),
        config,
        sessionId: 'status-writer-test',
      };
      const mock = mockServer();
      registerStatusTool(mock.server, ctx);
      return await mock.call();
    } finally {
      await db.destroy();
      await lease.release();
    }
  }

  it('reports no writer when writer.json is absent', async () => {
    const result = await statusWithWriterFile(null);

    expect(result.writer).toBeNull();
  });

  it('reports this server as the writer when the recorded pid is this process', async () => {
    const result = await statusWithWriterFile(JSON.stringify({ pid: process.pid, ...RECORD }));

    expect(result.writer).toEqual({ pid: process.pid, ...RECORD, is_this_server: true, runs_this_version: true });
  });

  it('reports another server as the writer, and not this one, when the recorded pid differs', async () => {
    const otherPid = process.pid + 1;
    const result = await statusWithWriterFile(JSON.stringify({ pid: otherPid, ...RECORD }));

    expect(result.writer).toEqual({ pid: otherPid, ...RECORD, is_this_server: false, runs_this_version: true });
  });

  // The reason the two fields are separate. A writer running another build is
  // not the same finding as a writer running another process, and it is the one
  // that matters: D080's index churn was a server running old code at the
  // current schema, where every version comparison in the tree agrees with
  // itself. A pid alone cannot show it, and neither can `schema_version`.
  it('reports a writer that runs a different build of mast', async () => {
    const otherPid = process.pid + 1;
    const result = await statusWithWriterFile(
      JSON.stringify({ pid: otherPid, started_at: RECORD.started_at, mast_version: '0.0.1-old', schema_version: '1.4.0' }),
    );

    expect(result.writer).toEqual({
      pid: otherPid,
      started_at: RECORD.started_at,
      mast_version: '0.0.1-old',
      schema_version: '1.4.0',
      is_this_server: false,
      runs_this_version: false,
    });
  });

  it('reports no writer when writer.json is malformed', async () => {
    const result = await statusWithWriterFile('{"pid": ');

    expect(result.writer).toBeNull();
  });
});
