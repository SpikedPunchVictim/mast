import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import { assertIndexOfThisVersion } from '../../store/index-stamp.js';
import type { DependenciesResponse } from '../../ast/types.js';
import { buildToolStats, recordToolCall } from '../../telemetry/metrics.js';
import { countTokens, estimateFullFileBound } from '../../telemetry/tokenizer.js';
import { queryDependencies } from '../../graph/queries.js';
import { jitRefreshFile, areStillWaiting, isIndexEmpty, pendingEdgeRepairsField, unindexedFilesField } from './_helpers.js';
import { fileNotIndexedField, storedPath } from './_asked.js';

export function registerDependenciesTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_dependencies',
    'All imports for a file — what it depends on, whether each dependency is external or internal, and the resolved path for monorepo imports.',
    {
      file_path: z.string().describe('Path to the file, relative to the project root'),
    },
    async (args) => {
      assertIndexOfThisVersion(ctx.config.resolved_state_dir);
      const start = Date.now();
      const filePath = storedPath(ctx, args.file_path);

      const { busy } = await jitRefreshFile(ctx.db, ctx.config, filePath);
      const isWaiting = await areStillWaiting(ctx, [filePath]);

      const imports = await queryDependencies(ctx.db, filePath);

      const text = JSON.stringify(imports);
      const tokens = countTokens(text);
      const tokensFullFileBound = estimateFullFileBound([filePath], ctx.config.resolved_project_root);
      const durationMs = Date.now() - start;

      // M6 (§13.8 item 4): checked ONLY on the empty-result path.
      const indexEmptyField = imports.length === 0 && await isIndexEmpty(ctx)
        ? { index_empty: true as const }
        : {};
      const response: DependenciesResponse = {
        file_path: filePath,
        imports,
        // §9.0 TOCTOU policy: omitted when false, never present-and-false.
        ...(busy ? { file_busy_returning_stale_cache: true as const } : {}),
        ...unindexedFilesField(ctx, 'named-lookup', imports.length === 0),
        ...indexEmptyField,
        ...(imports.length === 0 ? await fileNotIndexedField(ctx, filePath) : {}),
        ...(isWaiting ? await pendingEdgeRepairsField(ctx) : {}),
        _stats: buildToolStats('mast_dependencies', tokens, tokensFullFileBound, [filePath], durationMs),
      };
      void recordToolCall(ctx.db, {
        toolName: 'mast_dependencies', tokensReturned: tokens, tokensFullFileBound,
        durationMs, sessionId: ctx.sessionId, status: 'ok',
      }).catch(() => {});
      return { content: [{ type: 'text' as const, text: JSON.stringify(response) }] };
    },
  );
}
