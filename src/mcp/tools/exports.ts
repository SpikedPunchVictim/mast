import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import { assertIndexOfThisVersion } from '../../store/index-stamp.js';
import type { ExportEntry, ExportsResponse } from '../../ast/types.js';
import type { ChunkRecord } from '../../store/sqliteChunkStore.js';
import { join } from 'node:path';
import { buildToolStats, recordToolCall, buildArgsJson, buildResultsJson } from '../../telemetry/metrics.js';
import { countTokens, estimateFullFileBound } from '../../telemetry/tokenizer.js';
import type { ListedExport } from '../../ast/export-list.js';
import { readFileExports, type FileExports } from '../../ast/extract.js';
import { extractDoc, jitRefreshFile, isIndexEmpty, DEFAULT_RESULT_LIMIT , unindexedFilesField} from './_helpers.js';
import { fileNotIndexedField, storedPath } from './_asked.js';

export function registerExportsTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_exports',
    'All a single file exports, with type signatures and no function bodies: what it declares, and what it re-exports by name (`from` gives the module). `exports_all_of` lists the modules of `export *`, whose names are not repeated here. Use to answer "what does this file expose?" before deciding whether to open it.',
    {
      file_path: z.string().describe('Path to the file, relative to the project root'),
      limit: z.number().int().min(1).max(500).optional().describe('Max exports to return (default: 50). The response reports the real total in `exports_truncated` when it caps.'),
    },
    async (args) => {
      assertIndexOfThisVersion(ctx.config.resolved_state_dir, 'files');
      const start = Date.now();
      const filePath = storedPath(ctx, args.file_path);

      const { busy } = await jitRefreshFile(ctx.db, ctx.config, filePath);

      const chunks = await ctx.chunkStore.getChunksByFilePath(filePath);

      const file = readFileExports(join(ctx.config.resolved_project_root, filePath));
      const all = entriesOf(chunks, file);

      // D043. `all` is already in memory, so the real total is its length — no
      // second COUNT query, unlike F10's identifier-FTS path where the capped
      // fetch genuinely hides the total.
      const limit = args.limit ?? DEFAULT_RESULT_LIMIT;
      const exportsTruncated = all.length > limit ? all.length : undefined;
      const exports = all.slice(0, limit);

      const text = JSON.stringify(exports);
      const tokens = countTokens(text);
      const tokensFullFileBound = estimateFullFileBound([filePath], ctx.config.resolved_project_root);
      const durationMs = Date.now() - start;

      // M6 (§13.8 item 4): checked ONLY on the empty-result path.
      const indexEmptyField = exports.length === 0 && await isIndexEmpty(ctx)
        ? { index_empty: true as const }
        : {};
      const response: ExportsResponse = {
        file_path: filePath,
        exports,
        ...(file.stars.length > 0 ? { exports_all_of: file.stars } : {}),
        ...(file.partlyRead ? { partly_read: true as const } : {}),
        // Omitted when nothing was capped — never present-and-false (F10's convention).
        ...(exportsTruncated !== undefined ? { exports_truncated: exportsTruncated } : {}),
        // §9.0 TOCTOU policy: omitted when false, never present-and-false.
        ...(busy ? { file_busy_returning_stale_cache: true as const } : {}),
        ...unindexedFilesField(ctx, 'named-lookup', exports.length === 0),
        ...indexEmptyField,
        ...(exports.length === 0 ? await fileNotIndexedField(ctx, filePath) : {}),
        _stats: buildToolStats('mast_exports', tokens, tokensFullFileBound, [filePath], durationMs),
      };
      const resultIdentities = exports.map((e) => ({ file_path: filePath, symbol_name: e.name }));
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

/** What the file declares and exports, from the index, and what it exports by name alone, from the file (D361). */
function entriesOf(chunks: readonly ChunkRecord[], file: FileExports): readonly ExportEntry[] {
  // Methods surface through their class_shell — omit them here.
  const declared = chunks.filter((c) => c.is_exported && c.chunk_type !== 'method');
  const entries: ExportEntry[] = [];
  for (const chunk of declared) {
    const name = chunk.symbol_name;
    if (name === null) continue; // A namespace, an overload or an import alias: `listed` has its name.
    // Body-free signatures (params/return stripped of bodies, §10.2). A name
    // can be a type's and a value's at once: the line says which is meant (D379).
    const named = file.signatures.filter((s) => s.name === name);
    const isOnlyOne = declared.filter((c) => c.symbol_name === name).length === 1;
    const sig = named.find((s) => s.line === chunk.start_line) ?? (isOnlyOne ? named[0] : undefined);
    entries.push({
      name,
      kind: chunk.chunk_type === 'class_shell' ? 'class' : chunk.chunk_type,
      signature: sig?.signature ?? chunk.content,
      line: chunk.start_line,
      doc: sig?.doc ?? extractDoc(chunk.content),
    });
  }
  // A namespace or an overload stands beside a declaration of its name. Any
  // other export of a name already here is that declaration's.
  const isListed = (e: ListedExport): boolean =>
    entries.some((entry) => entry.name === e.name && (entry.line === e.line || (e.kind !== 'namespace' && e.kind !== 'function')));
  const byNameAlone = file.listed.filter((e) => !isListed(e)).map((e) => ({ ...e, doc: null }));
  return [...entries, ...byNameAlone].sort((a, b) => a.line - b.line);
}
