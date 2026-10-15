import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import type { OutlineError, OutlineResponse } from '../../ast/types.js';
import { renderDirectoryLine, renderOutline } from '../../ast/markdown-outline.js';
import { walkProject } from '../../indexer/walker.js';
import { buildToolStats, recordToolCall, buildArgsJson, buildResultsJson } from '../../telemetry/metrics.js';
import { countTokens, estimateFullFileBound } from '../../telemetry/tokenizer.js';
import { DEFAULT_RESULT_LIMIT } from './_helpers.js';
import { isMarkdownPath, readMarkdownFile, resolveInsideRoot } from './_markdown-file.js';

// The size guidance in the description is s03's break-even: replaying
// grizzly's single whole-file reads, outline + one section was no larger in 66
// of 73 reads of files of 6,000 chars or more, and larger in 10 of 16 under
// 3,000. That assumes one median section was then needed; s03 could not see
// which parts were actually used.
const NO_WALKED_MARKDOWN =
  'no .md file under this directory is in the walk; a directory the walk leaves out (node_modules, an exclude pattern, ' +
  'a dot directory not in include_dot_dirs) is not listed, so name its files one by one';

const DESCRIPTION =
  'Outline Markdown without reading it. For a .md file: every heading with its line range and size in characters, ' +
  'plus front matter. For a directory: one line per .md file under it, with its title and status fields. ' +
  'Use it on a file of about 6,000 characters or more that you would otherwise read whole, then fetch only the part ' +
  'you need with mast_section. For a smaller file, or a one-line lookup, read the file directly: the outline costs as much.';

export function registerOutlineTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_outline',
    DESCRIPTION,
    {
      paths: z.array(z.string()).min(1).max(20).describe('Markdown files or directories, relative to the project root'),
      limit: z.number().int().min(1).max(500).optional().describe('Max directory lines to return (default: 50). The response reports the real total in `files_truncated` when it caps.'),
    },
    async (args) => {
      const start = Date.now();
      const root = ctx.config.resolved_project_root;
      const limit = args.limit ?? DEFAULT_RESULT_LIMIT;
      const parts: string[] = [];
      const errors: OutlineError[] = [];
      const filesRead: string[] = [];
      let directoryLines = 0;
      let directoryFiles = 0;
      let capped = false;
      // One walk per call, however many directories it names.
      let markdownFiles: readonly string[] | undefined;

      for (const requested of args.paths) {
        const resolved = resolveInsideRoot(root, requested);
        if (resolved.ok && resolved.isDirectory) {
          // The indexer's own walk, so a directory outline leaves out exactly
          // what the index leaves out (node_modules, the state dir, dot dirs).
          const prefix = resolved.relativePath === '' ? '' : `${resolved.relativePath}/`;
          markdownFiles ??= (await walkProject(ctx.config))
            .map((entry) => entry.relativePath)
            .filter((path) => isMarkdownPath(path));
          const files = markdownFiles.filter((path) => path.startsWith(prefix));
          // An empty outline would read the same for a directory with no Markdown and for one
          // the walk leaves out, whose files are still outlined when named (D241).
          if (files.length === 0) {
            errors.push({ path: requested, error: NO_WALKED_MARKDOWN });
            continue;
          }
          directoryFiles += files.length;
          for (const path of files) {
            if (directoryLines >= limit) {
              capped = true;
              break;
            }
            const read = readMarkdownFile(root, path);
            if (!read.ok) {
              errors.push({ path, error: read.error });
              continue;
            }
            parts.push(renderDirectoryLine(read.relativePath, read.scan));
            filesRead.push(read.relativePath);
            directoryLines++;
          }
          continue;
        }
        const read = readMarkdownFile(root, requested);
        if (!read.ok) {
          errors.push({ path: requested, error: read.error });
          continue;
        }
        parts.push(renderOutline(read.relativePath, read.scan));
        filesRead.push(read.relativePath);
      }

      const outline = parts.join('');
      const tokens = countTokens(outline);
      const tokensFullFileBound = estimateFullFileBound(filesRead, root);
      const durationMs = Date.now() - start;
      const response: OutlineResponse = {
        outline,
        ...(errors.length > 0 ? { errors } : {}),
        ...(capped ? { files_truncated: directoryFiles } : {}),
        _stats: buildToolStats('mast_outline', tokens, tokensFullFileBound, filesRead, durationMs),
      };
      void recordToolCall(ctx.db, {
        toolName: 'mast_outline', tokensReturned: tokens, tokensFullFileBound,
        durationMs, sessionId: ctx.sessionId, status: 'ok',
        argsJson: buildArgsJson(args),
        resultsJson: buildResultsJson(filesRead.map((file_path) => ({ file_path, symbol_name: null }))),
      }).catch(() => {});
      return { content: [{ type: 'text' as const, text: JSON.stringify(response) }] };
    },
  );
}
