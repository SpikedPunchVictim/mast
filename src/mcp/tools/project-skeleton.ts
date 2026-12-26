import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import { assertIndexOfThisVersion } from '../../store/index-stamp.js';
import type { EmptyBecauseField, ProjectSkeletonResponse } from '../../ast/types.js';
import { buildToolStats, recordToolCall } from '../../telemetry/metrics.js';
import { countTokens, estimateFullFileBound } from '../../telemetry/tokenizer.js';
import { hasFilesUnder, queryProjectSkeleton } from '../../graph/queries.js';
import { nothingToFindField, storedPath, storedPattern } from './_asked.js';
import { globToRegex, isIndexEmpty, unindexedFilesField } from './_helpers.js';

export function registerProjectSkeletonTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_project_skeleton',
    'All file paths in the project with their exported top-level symbol names. Returns names only — no signatures or bodies. Use early in a task for architectural orientation.',
    {
      directory: z.string().nullable().optional().describe('Scope to a subtree of the project (e.g. "api/services/auth")'),
      max_depth: z.number().int().min(1).optional().describe('Max directory depth relative to `directory` (default: unlimited)'),
      file_pattern: z.string().nullable().optional().describe('Glob from the project root to further restrict files returned: **/*.{ts,tsx}'),
    },
    async (args) => {
      assertIndexOfThisVersion(ctx.config.resolved_state_dir, 'files');
      const start = Date.now();

      const directory = args.directory == null ? '' : storedPath(ctx, args.directory);
      const prefix = directory === '' ? '' : `${directory}/`;
      const { max_depth: maxDepth } = args;
      const filePattern = args.file_pattern == null ? null : storedPattern(ctx, args.file_pattern);
      const pattern = filePattern === null ? null : globToRegex(filePattern);
      const rows = (await queryProjectSkeleton(ctx.db, prefix)).filter((r) =>
        (maxDepth === undefined || r.file_path.slice(prefix.length).split('/').length <= maxDepth) &&
        (pattern === null || pattern.test(r.file_path)));

      // Group by file_path, preserving declaration order.
      const fileMap = new Map<string, Set<string>>();
      for (const row of rows) {
        const symbols = fileMap.get(row.file_path) ?? new Set();
        symbols.add(row.symbol_name);
        fileMap.set(row.file_path, symbols);
      }

      const files = [...fileMap.entries()].map(([file_path, exports]) => ({
        file_path,
        exports: [...exports],
      }));

      const text = JSON.stringify(files);
      const tokens = countTokens(text);
      const durationMs = Date.now() - start;
      const filesReferenced = files.map((f) => f.file_path);
      const tokensFullFileBound = estimateFullFileBound(filesReferenced, ctx.config.resolved_project_root);

      // M6 (§13.8 item 4): checked ONLY on the empty-result path.
      const indexEmptyField = files.length === 0 && await isIndexEmpty(ctx)
        ? { index_empty: true as const }
        : {};
      const response: ProjectSkeletonResponse = {
        files,
        ...indexEmptyField,
        ...(files.length === 0 ? await emptyField(ctx, directory, filePattern) : {}),
        ...unindexedFilesField(ctx, 'exhaustive-set', files.length === 0),
        _stats: buildToolStats('mast_project_skeleton', tokens, tokensFullFileBound, filesReferenced, durationMs),
      };
      void recordToolCall(ctx.db, {
        toolName: 'mast_project_skeleton', tokensReturned: tokens, tokensFullFileBound,
        durationMs, sessionId: ctx.sessionId, status: 'ok',
      }).catch(() => {});
      return { content: [{ type: 'text' as const, text: JSON.stringify(response) }] };
    },
  );
}

async function emptyField(ctx: AppContext, directory: string, filePattern: string | null): Promise<EmptyBecauseField> {
  if (directory !== '' && !await hasFilesUnder(ctx.db, `${directory}/`)) {
    return await isIndexEmpty(ctx) ? {} : { empty_because: `no indexed file is under ${directory}/. Directories are relative to the project root.` };
  }
  return nothingToFindField(ctx, null, filePattern);
}
