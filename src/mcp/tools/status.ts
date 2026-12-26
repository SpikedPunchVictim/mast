import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import type { StatusResult } from '../../ast/types.js';
import { freshnessCause } from '../../indexer/index.js';
import { readIndexStamp, stampedMastVersion, stampedVersion, stampFreshnessCause } from '../../store/index-stamp.js';
import { queryPartlyReadFiles } from '../../graph/queries.js';
import { measureFreshness, stalePathsSample } from '../../indexer/freshness.js';
import { CURRENT_SCHEMA_VERSION } from '../../store/config.js';
import { CLI_VERSION } from '../../cli/version.js';
import { readWriterRecord } from '../../store/writer-lease.js';

export function registerStatusTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_status',
    'Index health summary: last-indexed time, file/chunk counts, stale file count, freshness cause.',
    // No input parameters.
    {},
    async (_args) => {
      const stamp = readIndexStamp(ctx.config.resolved_state_dir);
      const meta = stamp.kind === 'absent' || stamp.kind === 'unreadable' ? null : stamp.meta;
      const stampCause = stampFreshnessCause(stamp);
      // The same producer `mast status` uses — the two surfaces answer one
      // question and must not compute it twice
      // (`mcp/tools/__tests__/status-surface-parity.test.ts`).
      const freshness = await measureFreshness(ctx.config, ctx.db);
      const stale_files = freshness.total;
      const writerRecord = readWriterRecord(ctx.config.resolved_state_dir);
      const watchedPaths = ctx.watch?.watchedPathCount() ?? null;
      const result: StatusResult = {
        state_dir:      ctx.config.resolved_state_dir,
        // From the binary, never from index.json — see StatusResult.schema_version.
        schema_version: CURRENT_SCHEMA_VERSION,
        index_schema_version: stampedVersion(stamp),
        index_mast_version: stampedMastVersion(stamp),
        // This process's watch, or null when it holds none — never zero, which
        // would read as "a watch holding nothing" (D158).
        watched_paths: watchedPaths,
        project_root: ctx.config.resolved_project_root,
        watch_mode: watchedPaths !== null ? 'watch' : ctx.refreshesOnQuery === true ? 'lazy' : null,
        last_indexed:   meta?.last_indexed ?? null,
        indexed_files:  meta?.file_count ?? 0,
        chunk_count:    await ctx.chunkStore.chunkCount(),
        stale_files,
        stale_breakdown: {
          changed:   freshness.stale,
          unindexed: freshness.unindexed,
          deleted:   freshness.deleted,
        },
        stale_paths:    stalePathsSample(freshness),
        parse_errors:   meta?.parse_errors ?? 0,
        write_errors:   meta?.write_errors ?? 0,
        partly_read_files: await queryPartlyReadFiles(ctx.db),
        pending_edge_repairs: freshness.pendingEdgeRepairs,
        index_fresh:
          meta !== null && stampCause === null && stale_files === 0 && freshness.pendingEdgeRepairs === 0,
        // The stamp first: counts taken over another version's rows describe
        // files, and say nothing about whether the rows are right for this code.
        freshness_cause: stampCause ?? freshnessCause(freshness),
        seed_commit:    meta?.seed_commit,
        // Compared by pid alone: the pid is what a user can match against `ps`.
        // A pid reused by a later process would read as this server; the record
        // does not carry enough to tell, and nothing here relies on it. This
        // report is the one place that does not: the writer lease and the
        // structure lock both act on a pid, and say there why a recycled one
        // cannot make either act on somebody else's lock (D281).
        // `runs_this_version` is the other half, and the one a user acts on: a
        // writer that is another process is ordinary, a writer running another
        // build is the shape D080's index churn came from, and the schema
        // version cannot show it (S-2).
        writer: writerRecord === null
          ? null
          : {
              ...writerRecord,
              is_this_server: writerRecord.pid === process.pid,
              runs_this_version: writerRecord.mast_version === CLI_VERSION,
            },
      };
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
    },
  );
}
