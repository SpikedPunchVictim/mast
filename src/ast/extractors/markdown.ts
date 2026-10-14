import type { Chunk } from '../types.js';
import type { LanguageExtractor, FileExtraction, ExtractorOptions } from '../extractor.js';
import { chunkId, sha256 } from './typescript.js';

// ---------------------------------------------------------------------------
// Markdown extractor — heading-based doc chunking (§10.1)
// ---------------------------------------------------------------------------

/** ATX heading: 1–6 `#` followed by whitespace and the heading text. */
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

/**
 * Fence line: up to three spaces (a tab makes indented code, CommonMark counts it as four
 * columns), a run of 3+ backticks or tildes, then the info string (empty on a closer). The
 * info string is lazy and the tail `\s*` so a CRLF line's `\r` stays out of it: `.` does not
 * match `\r`, and a fence ending in one would otherwise never match or never be bare.
 */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*?)\s*$/;

/** Front matter delimiter: `---` alone on its line. */
const FRONT_MATTER_RE = /^---\s*$/;

interface Fence {
  readonly char: string;
  readonly length: number;
  /** True when nothing but whitespace follows the marker — only such a line can close. */
  readonly isBare: boolean;
}

interface Section {
  /** 1-indexed line of the section's heading (or 1 for the preamble). */
  readonly startLine: number;
  /** Heading path: `file.md > Ancestor > Own Heading` (file name only for preamble). */
  readonly symbolName: string;
}

/**
 * Heading-based chunker for markdown documents.
 *
 * No parser: a line scan with fence tracking is sufficient and avoids
 * shipping a markdown grammar — parsing strategy is internal to each
 * `LanguageExtractor`. Doc chunks carry no symbol graph: `extract` returns
 * empty `symbols` / `imports` / `edges`, and empty `identifierRows` because
 * `identifier_fts` feeds `mast_callers` potential_matches, where prose that
 * merely mentions a symbol name is noise, not a call site — docs participate
 * in search via chunk_fts + vectors only.
 *
 * Chunking rules (documented in MAST_SPEC.md §10.1):
 * - A new chunk starts at every ATX heading of level ≤ `maxHeadingDepth`;
 *   deeper headings fold into the enclosing section's content.
 * - `symbol_name` is the heading path: file name + every ancestor heading +
 *   the section's own heading, joined with " > ".
 * - Content before the first boundary heading becomes a preamble chunk whose
 *   `symbol_name` is the file name alone.
 * - `#` lines inside fenced code blocks (``` or ~~~) are not headings. A fence
 *   closes, as in CommonMark, only on a bare fence of its character at least
 *   as long as the opener; an opener nothing below can close is plain text.
 * - Leading front matter (`---` on line 1 through the next `---`) holds no
 *   headings; it stays in the preamble chunk's content.
 * - A leading byte-order mark is dropped; CRLF reads the same as LF.
 * - Setext headings (`===` / `---` underlines) are not recognised — this
 *   repo's docs use ATX exclusively, and supporting both complicates the
 *   fence-aware scan for no observed payoff.
 * - Sections longer than `chunkSplitThreshold` lines split into overlapping
 *   sub-chunks using the same window/overlap/ID scheme as code declarations,
 *   so no single doc chunk exceeds the token budget the threshold encodes.
 * - No `context_lines` expansion: sections are self-delimiting, and expansion
 *   would duplicate neighbouring sections' text into every chunk.
 * - Doc chunks carry no `declaration_hash`/`body_hash` — there is no symbol
 *   row to compare against, so the incremental "unchanged file" fast path
 *   conservatively rewrites markdown files instead (see indexer/index.ts).
 */
export class MarkdownExtractor implements LanguageExtractor {
  readonly language = 'markdown';
  readonly extensions: readonly string[] = ['.md'];

  extract(src: string, filePath: string, fileMtime: number, options: ExtractorOptions): FileExtraction {
    const chunks = this.extractChunks(src, filePath, fileMtime, options.chunkSplitThreshold, options.markdownHeadingDepth);
    return { language: 'markdown', chunks, symbols: [], imports: [], edges: [], identifierRows: [], starReExports: [] };
  }

  extractChunks(
    src: string,
    filePath: string,
    fileMtime: number,
    chunkSplitThreshold: number,
    maxHeadingDepth: number,
  ): Chunk[] {
    if (src.trim() === '') return [];

    // A byte-order mark would hide front matter and a heading on line 1 (D217).
    const lines = src.replace(/^\uFEFF/, '').split('\n');
    // Drop a trailing empty element produced by a terminating newline so the
    // last section's end_line matches the real last line of the file.
    if (lines[lines.length - 1] === '') lines.pop();

    const fileName = fileNameOf(filePath);
    const sections: Section[] = [];
    // Last-seen heading text per level (1-indexed); shallower ancestors form
    // the heading path of each new section. Sparse when a document skips
    // levels (e.g. `#` straight to `###`) — holes are filtered from paths.
    const headingStack: (string | undefined)[] = [];
    const fences = lines.map(parseFence);
    const longestBareBelow = longestBareFenceBelow(fences);
    let open: Fence | undefined;

    for (let i = frontMatterEnd(lines); i < lines.length; i++) {
      const line = lines[i] ?? '';

      const fence = fences[i];
      if (open !== undefined) {
        // CommonMark: only a bare fence of the opener's character, at least as long, closes it.
        if (fence !== undefined && fence.isBare && fence.char === open.char && fence.length >= open.length) {
          open = undefined;
        }
        continue;
      }
      // An opener nothing below can close is read as text, not as a fence running to the end
      // of the file as CommonMark has it: in both files where this fires on the roots measured
      // (D216, spike s51), running to the end would drop headings the author wrote.
      if (fence !== undefined && (longestBareBelow.get(fence.char)?.[i + 1] ?? 0) >= fence.length) {
        open = fence;
        continue;
      }

      const heading = HEADING_RE.exec(line);
      if (heading === null) continue;
      const level = (heading[1] ?? '').length;
      const text = heading[2] ?? '';

      // Track ancestors at every level so folded deep headings still
      // contribute to the path of later, shallower-or-equal siblings' children.
      headingStack.splice(level - 1);
      headingStack[level - 1] = text;

      if (level > maxHeadingDepth) continue; // folds into the current section

      // First boundary heading below line 1 implies a preamble chunk.
      if (sections.length === 0 && i > 0) {
        sections.push({ startLine: 1, symbolName: fileName });
      }
      const ancestors = headingStack.slice(0, level).filter((t): t is string => t !== undefined);
      const path = [fileName, ...ancestors].join(' > ');
      sections.push({ startLine: i + 1, symbolName: path });
    }

    // No headings at all — the whole file is one preamble chunk.
    if (sections.length === 0) {
      sections.push({ startLine: 1, symbolName: fileName });
    }

    const chunks: Chunk[] = [];
    for (let s = 0; s < sections.length; s++) {
      const section = sections[s];
      if (section === undefined) continue;
      const next = sections[s + 1];
      const endLine = next !== undefined ? next.startLine - 1 : lines.length;
      pushSectionChunks(chunks, {
        lines,
        filePath,
        fileMtime,
        chunkSplitThreshold,
        symbolName: section.symbolName,
        startLine: section.startLine,
        endLine,
      });
    }
    return chunks;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Basename of a relative path — the heading-path root. */
function fileNameOf(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? filePath : filePath.slice(idx + 1);
}

function parseFence(line: string): Fence | undefined {
  const match = FENCE_RE.exec(line);
  if (match === null) return undefined;
  const marker = match[1] ?? '';
  const info = match[2] ?? '';
  // CommonMark: a backtick fence's info string holds no backtick, so ```inline``` is code text.
  if (marker.startsWith('`') && info.includes('`')) return undefined;
  return { char: marker.charAt(0), length: marker.length, isBare: info.trim() === '' };
}

/**
 * Per fence character, the longest bare fence at or below each line (index `lines.length`
 * holds 0), so whether an opener can ever be closed is one lookup rather than a scan.
 */
function longestBareFenceBelow(fences: readonly (Fence | undefined)[]): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const char of ['`', '~']) {
    const longest = new Array<number>(fences.length + 1).fill(0);
    for (let i = fences.length - 1; i >= 0; i--) {
      const fence = fences[i];
      const here = fence !== undefined && fence.isBare && fence.char === char ? fence.length : 0;
      longest[i] = Math.max(here, longest[i + 1] ?? 0);
    }
    result.set(char, longest);
  }
  return result;
}

/**
 * Index of the first line after leading front matter: a `---` on line 1 through the next
 * `---` (D215 — a YAML `# comment` there is not a heading). 0 when line 1 opens none, or
 * when nothing closes it, in which case the `---` is an ordinary line.
 */
function frontMatterEnd(lines: readonly string[]): number {
  if (!FRONT_MATTER_RE.test(lines[0] ?? '')) return 0;
  for (let i = 1; i < lines.length; i++) {
    if (FRONT_MATTER_RE.test(lines[i] ?? '')) return i + 1;
  }
  return 0;
}

interface PushSectionOpts {
  readonly lines: readonly string[];
  readonly filePath: string;
  readonly fileMtime: number;
  readonly chunkSplitThreshold: number;
  readonly symbolName: string;
  readonly startLine: number;
  readonly endLine: number;
}

/**
 * Push one doc chunk — or N overlapping sub-chunks when the section exceeds
 * `chunkSplitThreshold` lines. Mirrors the code-side split rule (window =
 * threshold, 10-line overlap, sub-index-qualified chunk IDs) so downstream
 * consumers see one consistent scheme.
 */
function pushSectionChunks(chunks: Chunk[], opts: PushSectionOpts): void {
  const { lines, filePath, fileMtime, symbolName, startLine, endLine } = opts;
  const base = {
    file_path: filePath,
    chunk_type: 'doc' as const,
    symbol_name: symbolName,
    parent_symbol: null,
    is_exported: false,
    language: 'markdown' as const,
    file_mtime: fileMtime,
  };

  if (endLine - startLine + 1 <= opts.chunkSplitThreshold) {
    chunks.push({
      ...base,
      chunk_id: chunkId(filePath, startLine),
      start_line: startLine,
      end_line: endLine,
      content: lines.slice(startLine - 1, endLine).join('\n'),
    });
    return;
  }

  const OVERLAP_LINES = 10;
  let subStart = startLine;
  let subIndex = 0;
  while (subStart <= endLine) {
    const subEnd = Math.min(subStart + opts.chunkSplitThreshold - 1, endLine);
    chunks.push({
      ...base,
      chunk_id: sha256(`${filePath}:${startLine}:${subIndex}`),
      start_line: subStart,
      end_line: subEnd,
      content: lines.slice(subStart - 1, subEnd).join('\n'),
    });
    if (subEnd >= endLine) break;
    subStart = subEnd - OVERLAP_LINES + 1;
    subIndex++;
  }
}
