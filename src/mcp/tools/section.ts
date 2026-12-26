import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import type { SectionError, SectionResponse } from '../../ast/types.js';
import type { MarkdownHeading, MarkdownScan } from '../../ast/extractors/markdown.js';
import { findHeading, headingPathOf, renderLineRange, renderSubtree } from '../../ast/markdown-outline.js';
import { buildToolStats, recordToolCall, buildArgsJson, buildResultsJson } from '../../telemetry/metrics.js';
import { countTokens, estimateFullFileBound } from '../../telemetry/tokenizer.js';
import { readMarkdownFile } from './_markdown-file.js';

// Line ranges are accepted as well as headings because s03 found that only 89
// of 655 recorded range reads lined up with a section: a heading-only tool
// returned 1.7x what sessions actually read (median).
const DESCRIPTION =
  'Text of parts of Markdown files, several per call: by heading ("Install", or "Guide > Install" when the name repeats; ' +
  'subsections included) or by exact start_line and end_line. Use it after mast_outline on a .md file of about ' +
  '6,000 characters or more; for a smaller file, read the file directly.';

const PART_SCHEMA = z.object({
  file_path: z.string().describe('Markdown file, relative to the project root'),
  heading: z.string().optional().describe('Heading text, or a ">"-separated path ending in it'),
  start_line: z.number().int().min(1).optional().describe('First line (1-indexed); give with end_line instead of heading'),
  end_line: z.number().int().min(1).optional().describe('Last line, inclusive'),
});

type PartRequest = z.infer<typeof PART_SCHEMA>;

type PartResult =
  | { readonly ok: true; readonly relativePath: string; readonly text: string }
  | { readonly ok: false; readonly error: string; readonly candidates?: readonly string[] };

export function registerSectionTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_section',
    DESCRIPTION,
    { sections: z.array(PART_SCHEMA).min(1).max(20).describe('The parts to return, in order') },
    async (args) => {
      const start = Date.now();
      const texts: string[] = [];
      const errors: SectionError[] = [];
      const filesRead: string[] = [];

      for (const request of args.sections) {
        const result = readPart(ctx.config.resolved_project_root, request);
        if (result.ok) {
          texts.push(result.text);
          filesRead.push(result.relativePath);
        } else {
          errors.push({
            ...echo(request),
            error: result.error,
            ...(result.candidates !== undefined ? { candidates: result.candidates } : {}),
          });
        }
      }

      const sections = texts.join('');
      const tokens = countTokens(sections);
      const tokensFullFileBound = estimateFullFileBound(filesRead, ctx.config.resolved_project_root);
      const durationMs = Date.now() - start;
      const response: SectionResponse = {
        sections,
        ...(errors.length > 0 ? { errors } : {}),
        _stats: buildToolStats('mast_section', tokens, tokensFullFileBound, [...new Set(filesRead)], durationMs),
      };
      void recordToolCall(ctx.db, {
        toolName: 'mast_section', tokensReturned: tokens, tokensFullFileBound,
        durationMs, sessionId: ctx.sessionId, status: 'ok',
        argsJson: buildArgsJson(args),
        resultsJson: buildResultsJson(filesRead.map((file_path) => ({ file_path, symbol_name: null }))),
      }).catch(() => {});
      return { content: [{ type: 'text' as const, text: JSON.stringify(response) }] };
    },
  );
}

function readPart(projectRoot: string, request: PartRequest): PartResult {
  const { heading, start_line: startLine, end_line: endLine } = request;
  const lineFields = [startLine, endLine].filter((line) => line !== undefined).length;
  const isOneKind = heading !== undefined ? lineFields === 0 : lineFields === 2;
  if (!isOneKind) return { ok: false, error: 'give either heading, or start_line and end_line' };

  const read = readMarkdownFile(projectRoot, request.file_path);
  if (!read.ok) return read;
  if (heading !== undefined) return headingPart(read.relativePath, read.scan, heading);
  return linePart(read.relativePath, read.scan, startLine ?? 1, endLine ?? 1);
}

function headingPart(path: string, scan: MarkdownScan, heading: string): PartResult {
  const found = findHeading(scan, heading);
  if (found.kind === 'missing') {
    return { ok: false, error: `no heading "${heading}"; call mast_outline for the headings this file has` };
  }
  if (found.kind === 'ambiguous') {
    return {
      ok: false,
      error: `heading is ambiguous; ${disambiguationHint(scan, found.candidates)}`,
      candidates: found.candidates.map((h) => `${String(h.line)}-${String(h.subtreeEnd)} ${headingPathOf(path, h)}`),
    };
  }
  return { ok: true, relativePath: path, text: renderSubtree(path, scan, found.heading) };
}

function linePart(path: string, scan: MarkdownScan, startLine: number, endLine: number): PartResult {
  if (endLine < startLine) return { ok: false, error: `end_line ${String(endLine)} is before start_line ${String(startLine)}` };
  if (startLine > scan.lines.length) {
    return { ok: false, error: `start_line ${String(startLine)} is past the end of the file (${String(scan.lines.length)} lines)` };
  }
  return { ok: true, relativePath: path, text: renderLineRange(path, scan, startLine, endLine) };
}

/** Name a candidate by its nearest ancestor, or point at line ranges when that path does not name it alone. */
function disambiguationHint(scan: MarkdownScan, candidates: readonly MarkdownHeading[]): string {
  const [first] = candidates;
  const parent = first?.ancestors.at(-1);
  if (first !== undefined && parent !== undefined) {
    const path = `${parent} > ${first.text}`;
    // The hint is a promise about what `findHeading` resolves, so ask it rather
    // than assume it. Siblings under one parent share this path (D237); the path
    // can be the request that was just ambiguous, because it is also another
    // heading's whole text (D255); and an ancestor whose own text holds `>`
    // cannot be spelled in a path at all (D255). A line holds one heading, so
    // the line is the candidate's identity here.
    const again = findHeading(scan, path);
    if (again.kind === 'found' && again.heading.line === first.line) {
      return `name it with an ancestor, e.g. "${path}"`;
    }
  }
  return 'ask by start_line and end_line from the candidates';
}

/** The request's own fields, without any it left out (exactOptionalPropertyTypes). */
function echo(request: PartRequest): Omit<SectionError, 'error' | 'candidates'> {
  return {
    file_path: request.file_path,
    ...(request.heading !== undefined ? { heading: request.heading } : {}),
    ...(request.start_line !== undefined ? { start_line: request.start_line } : {}),
    ...(request.end_line !== undefined ? { end_line: request.end_line } : {}),
  };
}
