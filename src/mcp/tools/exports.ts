import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import { assertIndexOfThisVersion } from '../../store/index-stamp.js';
import type { ExportEntry, ExportsResponse } from '../../ast/types.js';
import { join } from 'node:path';
import { buildToolStats, recordToolCall, buildArgsJson, buildResultsJson } from '../../telemetry/metrics.js';
import { countTokens, estimateFullFileBound } from '../../telemetry/tokenizer.js';
import { extractFileSignatures } from '../../ast/extract.js';
import { extractDoc, jitRefreshFile, isIndexEmpty, DEFAULT_RESULT_LIMIT , unindexedFilesField} from './_helpers.js';

export function registerExportsTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_exports',
    'All exported symbols from a single file with type signatures. No function bodies. Use to answer "what does this file expose?" before deciding whether to open it.',
    {
      file_path: z.string().describe('Path to the file, relative to the project root'),
      limit: z.number().int().min(1).max(500).optional().describe('Max exports to return (default: 50). The response reports the real total in `exports_truncated` when it caps.'),
    },
    async (args) => {
      assertIndexOfThisVersion(ctx.config.resolved_state_dir, 'files');
      const start = Date.now();

      const { busy } = await jitRefreshFile(ctx.db, ctx.config, args.file_path);

      const chunks = await ctx.chunkStore.getChunksByFilePath(args.file_path);

      // Body-free signatures (params/return stripped of bodies, §10.2), keyed
      // by symbol name. Falls back to chunk content if a symbol isn't found.
      const sigs = extractFileSignatures(join(ctx.config.resolved_project_root, args.file_path));
      const sigByName = new Map(sigs.map((s) => [s.name, s]));

      // Methods surface through their class_shell — omit them here.
      const topLevel = chunks.filter(
        (c) => c.is_exported && c.chunk_type !== 'method',
      );

      // D043. `topLevel` is already in memory, so the real total is its length —
      // no second COUNT query, unlike F10's identifier-FTS path where the capped
      // fetch genuinely hides the total.
      const limit = args.limit ?? DEFAULT_RESULT_LIMIT;
      const exportsTruncated = topLevel.length > limit ? topLevel.length : undefined;

      const exports: ExportEntry[] = topLevel.slice(0, limit).map((c) => {
        const sig = c.symbol_name !== null ? sigByName.get(c.symbol_name) : undefined;
        return {
          name: c.symbol_name ?? '',
          kind: c.chunk_type === 'class_shell' ? 'class' : c.chunk_type,
          signature: sig?.signature ?? c.content,
          line: c.start_line,
          doc: sig?.doc ?? extractDoc(c.content),
        };
      });

      const text = JSON.stringify(exports);
      const tokens = countTokens(text);
      const tokensFullFileBound = estimateFullFileBound([args.file_path], ctx.config.resolved_project_root);
      const durationMs = Date.now() - start;

      // M6 (§13.8 item 4): checked ONLY on the empty-result path.
      const indexEmptyField = exports.length === 0 && await isIndexEmpty(ctx)
        ? { index_empty: true as const }
        : {};
      const response: ExportsResponse = {
        file_path: args.file_path,
        exports,
        // Omitted when nothing was capped — never present-and-false (F10's convention).
        ...(exportsTruncated !== undefined ? { exports_truncated: exportsTruncated } : {}),
        // §9.0 TOCTOU policy: omitted when false, never present-and-false.
        ...(busy ? { file_busy_returning_stale_cache: true as const } : {}),
        ...unindexedFilesField(ctx, 'named-lookup', exports.length === 0),
        ...indexEmptyField,
        _stats: buildToolStats('mast_exports', tokens, tokensFullFileBound, [args.file_path], durationMs),
      };
      const resultIdentities = exports.map((e) => ({ file_path: args.file_path, symbol_name: e.name }));
      void recordToolCall(ctx.db, {
        toolName: 'mast_exports', tokensReturned: tokens, tokensFullFileBound,
        durationMs, sessionId: ctx.sessionId, status: 'ok',
        argsJson: buildArgsJson(args),
        resultsJson: buildResultsJson(resultIdentities),
      }).catch(() => {});
      return { content: [{ type: 'text' as const, text: JSON.stringify(response) }] };
    },
  );
}
