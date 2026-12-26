import { z } from 'zod';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import { assertIndexOfThisVersion } from '../../store/index-stamp.js';
import type { SignatureResult, SignatureResponse } from '../../ast/types.js';
import { buildToolStats, recordToolCall, buildArgsJson, buildResultsJson } from '../../telemetry/metrics.js';
import { countTokens, estimateFullFileBound } from '../../telemetry/tokenizer.js';
import { queryConstantsNamed, queryPartlyReadFiles, querySymbolByName, resolveTypeContext, type ConstantRow, type SymbolRow } from '../../graph/queries.js';
import { extractFileSignatures, type ExtractedSignature } from '../../ast/extract.js';
import { areStillWaiting, extractDoc, jitRefreshFile, isIndexEmpty, DEFAULT_RESULT_LIMIT, pendingEdgeRepairsField, unindexedFilesField } from './_helpers.js';
import { fileNotIndexedField, storedPath } from './_asked.js';

// TypeScript built-in types that are never worth resolving as user-defined types.
const BUILTIN_TYPES = new Set([
  'string', 'number', 'boolean', 'void', 'null', 'undefined', 'never', 'any',
  'unknown', 'object', 'symbol', 'bigint', 'Function', 'Object', 'Promise',
  'Array', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Record', 'Partial', 'Required',
  'Readonly', 'Pick', 'Omit', 'Exclude', 'Extract', 'NonNullable', 'ReturnType',
  'InstanceType', 'Parameters', 'ConstructorParameters', 'Error',
]);


type Declared = Pick<SymbolRow, 'name' | 'file_path' | 'line'> & Partial<Pick<ConstantRow, 'content'>>;

export function registerSignatureTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_signature',
    'Declaration, TSDoc, and resolved parameter type context for a named symbol. Returns an array — always pass file_path to disambiguate when you expect a single result.',
    {
      symbol: z.string().describe('Symbol name to look up (e.g. "handleLogin", "AuthService")'),
      file_path: z.string().nullable().optional().describe('Narrow to a specific file; omit to search across the whole codebase'),
      limit: z.number().int().min(1).max(500).optional().describe('Max declarations to return (default: 50). The response reports the real total in `results_truncated` when it caps.'),
    },
    async (args) => {
      assertIndexOfThisVersion(ctx.config.resolved_state_dir);
      const start = Date.now();
      const filePath = args.file_path == null ? null : storedPath(ctx, args.file_path);

      // §9.0 TOCTOU policy. When `file_path` narrows the query, every result
      // necessarily comes from that one file, so a single busy check up front
      // covers all of them (`topLevelBusy` below). When omitted, results can
      // span many files and each gets its own JIT call inside the loop.
      let topLevelBusy = false;
      if (filePath != null) {
        const r = await jitRefreshFile(ctx.db, ctx.config, filePath);
        topLevelBusy = r.busy;
      }

      // A constant and an enum have a chunk and no symbol row (D367).
      const allSymbols: readonly Declared[] = [
        ...await querySymbolByName(ctx.db, args.symbol, filePath ?? undefined),
        ...await queryConstantsNamed(ctx.db, args.symbol, filePath ?? undefined),
      ];

      // D043: capped HERE, before the loop below, not after it. The loop parses
      // a file and resolves type context PER SYMBOL, which is where the 78
      // seconds went on n8n's `execute` (580 declarations across 516 files).
      // Trimming the response afterwards would have fixed the payload and left
      // the latency — and the latency is what made the tool unusable over MCP,
      // where it blew the client's 60 s timeout and returned nothing at all.
      const limit = args.limit ?? DEFAULT_RESULT_LIMIT;
      const symbols = allSymbols.slice(0, limit);
      const resultsTruncated = allSymbols.length > limit ? allSymbols.length : undefined;

      // Type context is found through the imports of the declaring files. The
      // re-exports it follows from there can be waiting too, so what is said
      // about waiting files below covers them all (D353).
      await areStillWaiting(ctx, symbols.map((sym) => sym.file_path));

      // Parse each referenced file at most once for its signatures.
      const sigsByFile = new Map<string, readonly ExtractedSignature[]>();
      const sigsFor = (relPath: string): readonly ExtractedSignature[] => {
        let s = sigsByFile.get(relPath);
        if (s === undefined) {
          s = extractFileSignatures(join(ctx.config.resolved_project_root, relPath));
          sigsByFile.set(relPath, s);
        }
        return s;
      };

      const results: SignatureResult[] = [];
      let namesTypes = false;
      for (const sym of symbols) {
        // Per-result busy flag: when file_path is omitted, each symbol's own
        // file is JIT-refreshed independently, so its busy status must not
        // leak onto results from other (unaffected) files.
        let resultBusy = topLevelBusy;
        if (filePath == null) {
          const r = await jitRefreshFile(ctx.db, ctx.config, sym.file_path);
          resultBusy = r.busy;
        }

        const sigs = sigsFor(sym.file_path);
        // Prefer an exact name+line match; fall back to name only.
        const sig =
          sigs.find((s) => s.name === sym.name && s.line === sym.line) ??
          (sym.content === undefined ? sigs.find((s) => s.name === sym.name) : undefined);

        const params = sig?.params ?? [];
        const returnType = sig?.returnType ?? null;
        // type_context is resolved from the parameter/return TYPES only — not
        // the body — so it no longer pulls in unrelated identifiers (§9).
        // The names come off the syntax tree. They were once every capitalised
        // word of the type text, which missed `userId` and `My_Shape` and took
        // a property key for a type (D149).
        const typeNames = (sig?.typeNames ?? []).filter((name) => !BUILTIN_TYPES.has(name));
        if (typeNames.length > 0) namesTypes = true;
        const typeContext = await resolveTypeContext(ctx.db, typeNames, sym.file_path);

        results.push({
          symbol: sym.name,
          file_path: sym.file_path,
          line: sym.line,
          signature: sig?.signature ?? sym.content ?? '',
          doc: sig?.doc ?? (sym.content === undefined ? null : extractDoc(sym.content)),
          params,
          return_type: returnType,
          type_context: typeContext,
          // §9.0 TOCTOU policy: omitted when false, never present-and-false.
          ...(resultBusy ? { file_busy_returning_stale_cache: true as const } : {}),
        });
      }

      const filesReferenced = [...new Set(results.map((r) => r.file_path))];
      const text = JSON.stringify(results);
      const tokens = countTokens(text);
      const tokensFullFileBound = estimateFullFileBound(filesReferenced, ctx.config.resolved_project_root);
      const durationMs = Date.now() - start;

      // M6 (§13.8 item 4): checked ONLY on the empty-result path. Independent
      // of the F14 busy-envelope flag above — both name different failure
      // modes ("busy, can't tell you" vs "nothing indexed") and either, both,
      // or neither may fire on the same empty response.
      const indexEmptyField = results.length === 0 && await isIndexEmpty(ctx)
        ? { index_empty: true as const }
        : {};
      const partlyRead = results.length === 0 ? await queryPartlyReadFiles(ctx.db) : { count: 0, paths: [] };
      const response: SignatureResponse = {
        results,
        // Omitted when nothing was capped — never present-and-false (F10's convention).
        ...(resultsTruncated !== undefined ? { results_truncated: resultsTruncated } : {}),
        // F14: with zero results the per-result busy carrier vanishes, and a
        // stale index would read as "symbol doesn't exist" — surface the
        // top-level busy signal on the envelope in exactly that case.
        ...(topLevelBusy && results.length === 0
          ? { file_busy_returning_stale_cache: true as const }
          : {}),
        ...unindexedFilesField(ctx, 'named-lookup', results.length === 0),
        ...indexEmptyField,
        ...(results.length === 0 && filePath !== null ? await fileNotIndexedField(ctx, filePath) : {}),
        ...(partlyRead.count > 0 ? { partly_read_files: partlyRead } : {}),
        ...(namesTypes ? await pendingEdgeRepairsField(ctx) : {}),
        _stats: buildToolStats('mast_signature', tokens, tokensFullFileBound, filesReferenced, durationMs),
      };
      // Identity pairs — the "did this signature call target a symbol/file
      // an earlier search surfaced?" evidence for the capsule instrumentation
      // decision (IMPLEMENTATION_PLAN_VEXP.md §P, 2026-07-15).
      const resultIdentities = results.map((r) => ({ file_path: r.file_path, symbol_name: r.symbol }));
      void recordToolCall(ctx.db, {
        toolName: 'mast_signature', tokensReturned: tokens, tokensFullFileBound,
        durationMs, sessionId: ctx.sessionId, status: 'ok',
        argsJson: buildArgsJson(args),
        resultsJson: buildResultsJson(resultIdentities),
      }).catch(() => {});
      return { content: [{ type: 'text' as const, text: JSON.stringify(response) }] };
    },
  );
}
