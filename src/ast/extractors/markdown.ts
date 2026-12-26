import type { Chunk } from '../types.js';
import type { LanguageExtractor, FileExtraction, ExtractorOptions } from '../extractor.js';
import { chunkId, sha256 } from './typescript.js';

// ---------------------------------------------------------------------------
// Markdown extractor — heading-based doc chunking (§10.1)
// ---------------------------------------------------------------------------

/**
 * ATX heading, as CommonMark has it: up to three spaces of indent, 1–6 `#`, then a space, a
 * tab or the end of the line. Three things follow from reading the rule and not a looser
 * one, and all three are lines that started no section before 2026-10-15 (D230):
 *
 *  - the indent, which the chunker required to be absent, so `  ## Required Changes` was
 *    body text (26 lines in 16 files of 5,505 across nine corpora, measured 2026-10-15);
 *  - `\s` is not CommonMark's whitespace, so a `#` followed by a no-break space is a
 *    paragraph and not a heading;
 *  - an opener may have no text after it, which makes a bare `##` a heading with none.
 *
 * A closing `#` run is dropped only after whitespace, so `## Learn C#` keeps its `#` (D245).
 * A text that is all `#` is a closing run with no text before it, and is emptied where the
 * regex is read (D256).
 *
 * The tail is `[ \t]*\r?$` and not `\s*$` for the reason `FENCE_RE` below gives: a CRLF
 * line's `\r` must be absorbed without becoming the heading's text.
 */
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?)(?:[ \t]+#+)?)?[ \t]*\r?$/;

/**
 * Fence line: up to three spaces (a tab makes indented code, CommonMark counts it as four
 * columns), a run of 3+ backticks or tildes, then the info string (empty on a closer). The
 * info string is lazy and the tail `\s*` so a CRLF line's `\r` stays out of it: `.` does not
 * match `\r`, and a fence ending in one would otherwise never match or never be bare.
 */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*?)\s*$/;
/** One or more list markers and the space after them. Four spaces before the first make it code, not a list. */
const LIST_MARKERS_RE = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]{1,4})+/;

/** Front matter delimiter: `---` alone on its line. */
const FRONT_MATTER_RE = /^---\s*$/;

/** A front-matter `key: value` line; the value may be empty (a list follows). */
const FRONT_MATTER_FIELD_RE = /^([A-Za-z_][\w.-]*):\s*(.*?)\s*$/;

/** A front-matter list item: `- value`, indented or not. */
const FRONT_MATTER_ITEM_RE = /^\s*-\s+(.*?)\s*$/;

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
 * in search via chunk_fts only.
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
    return { language: 'markdown', chunks, symbols: [], imports: [], edges: [], identifierRows: [], starReExports: [], partlyRead: false };
  }

  extractChunks(
    src: string,
    filePath: string,
    fileMtime: number,
    chunkSplitThreshold: number,
    maxHeadingDepth: number,
  ): Chunk[] {
    if (src.trim() === '') return [];

    const { lines, headings } = scanMarkdown(src);
    const fileName = fileNameOf(filePath);
    const sections: Section[] = [];
    for (const heading of headings) {
      if (heading.level > maxHeadingDepth) continue; // folds into the current section
      // First boundary heading below line 1 implies a preamble chunk.
      if (sections.length === 0 && heading.line > 1) {
        sections.push({ startLine: 1, symbolName: fileName });
      }
      const path = [fileName, ...heading.ancestors, heading.text].join(' > ');
      sections.push({ startLine: heading.line, symbolName: path });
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

/** One ATX heading as {@link scanMarkdown} found it. */
export interface MarkdownHeading {
  /** 1-indexed line of the heading. */
  readonly line: number;
  readonly level: number;
  readonly text: string;
  /** Texts of the enclosing headings, outermost first; levels a document skips leave no hole. */
  readonly ancestors: readonly string[];
  /** Last line before the next heading of any level. */
  readonly ownEnd: number;
  /** Last line before the next heading of this level or shallower: the heading's subsections included. */
  readonly subtreeEnd: number;
}

/** What one fence- and front-matter-aware pass over a Markdown file finds. */
export interface MarkdownScan {
  /** The file's lines; a terminating newline adds no empty last line. */
  readonly lines: readonly string[];
  /**
   * Leading front matter as flat `key → value`. A YAML list under a key reads as
   * `[a,b]`; anything nested deeper is not represented. Empty when there is none.
   */
  readonly frontMatter: ReadonlyMap<string, string>;
  /** Every ATX heading of every level, in file order. */
  readonly headings: readonly MarkdownHeading[];
}

/**
 * The heading scan behind both the doc chunker and the outline and section
 * tools, so that a heading the index chunks on is the same heading an outline
 * shows. Rules are those listed on {@link MarkdownExtractor}.
 */
export function scanMarkdown(src: string): MarkdownScan {
  // A byte-order mark would hide front matter and a heading on line 1 (D217).
  const lines = src.replace(/^\uFEFF/, '').split('\n');
  // Drop a trailing empty element produced by a terminating newline so the
  // last section's end line matches the real last line of the file.
  if (lines[lines.length - 1] === '') lines.pop();

  const bodyStart = frontMatterEnd(lines);
  const found: { line: number; level: number; text: string; ancestors: string[] }[] = [];
  // Last-seen heading text per level (1-indexed). Sparse when a document skips
  // levels (e.g. `#` straight to `###`) — holes are filtered from paths.
  const headingStack: (string | undefined)[] = [];
  const fences = lines.map(parseFence);
  const longestBareBelow = longestBareFenceBelow(fences);
  let open: Fence | undefined;

  for (let i = bodyStart; i < lines.length; i++) {
    const fence = fences[i];
    if (open !== undefined) {
      // CommonMark: only a bare fence of the opener's character, at least as long, closes it.
      if (fence !== undefined && fence.isBare && fence.char === open.char && fence.length >= open.length) {
        open = undefined;
      }
      continue;
    }
    const inList = parseListFence(lines[i] ?? '');
    if (inList !== undefined) {
      i = lastLineOfListFence(lines, i, inList);
      continue;
    }
    // An opener nothing below can close is read as text, not as a fence running to the end
    // of the file as CommonMark has it: in both files where this fires on the roots measured
    // (D216, spike s51), running to the end would drop headings the author wrote.
    if (fence !== undefined && (longestBareBelow.get(fence.char)?.[i + 1] ?? 0) >= fence.length) {
      open = fence;
      continue;
    }

    const heading = HEADING_RE.exec(lines[i] ?? '');
    if (heading === null) continue;
    const level = (heading[1] ?? '').length;
    // `### ###` is an empty heading: its opener took the space, so the regex's
    // closing run, which needs a space before it, cannot match (D256).
    const text = /^#+$/.test(heading[2] ?? '') ? '' : (heading[2] ?? '');
    headingStack.splice(level - 1);
    const ancestors = headingStack.filter((t): t is string => t !== undefined);
    headingStack[level - 1] = text;
    found.push({ line: i + 1, level, text, ancestors });
  }

  // One pass with a stack of headings whose subtree is still open: a heading
  // closes every open one at its level or deeper.
  const subtreeEnds = found.map(() => lines.length);
  const openSubtrees: { readonly index: number; readonly level: number }[] = [];
  found.forEach((heading, index) => {
    let top = openSubtrees.at(-1);
    while (top !== undefined && top.level >= heading.level) {
      subtreeEnds[top.index] = heading.line - 1;
      openSubtrees.pop();
      top = openSubtrees.at(-1);
    }
    openSubtrees.push({ index, level: heading.level });
  });
  const headings = found.map((heading, k): MarkdownHeading => {
    const next = found[k + 1];
    return {
      ...heading,
      ownEnd: next !== undefined ? next.line - 1 : lines.length,
      subtreeEnd: subtreeEnds[k] ?? lines.length,
    };
  });
  return { lines, frontMatter: frontMatterFields(lines.slice(1, Math.max(bodyStart - 1, 1))), headings };
}

/** Flat `key: value` lines, and `- item` lines under a bare `key:` as `[a,b]`. */
function frontMatterFields(lines: readonly string[]): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  let lastKey: string | undefined;
  for (const line of lines) {
    const pair = FRONT_MATTER_FIELD_RE.exec(line);
    if (pair !== null) {
      lastKey = pair[1] ?? '';
      fields.set(lastKey, pair[2] ?? '');
      continue;
    }
    const item = FRONT_MATTER_ITEM_RE.exec(line);
    if (item === null || lastKey === undefined) continue;
    const listed = fields.get(lastKey) ?? '';
    const items = listed.startsWith('[') && listed.endsWith(']') ? `${listed.slice(1, -1)},` : '';
    fields.set(lastKey, `[${items}${item[1] ?? ''}]`);
  }
  return fields;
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

interface ListFence extends Fence {
  /** The column the text of the list item starts at. */
  readonly indent: number;
}

/** A fence opened on the line of a list item's marker: `- \`\`\`js`, `1. ~~~`, `- - \`\`\``. */
function parseListFence(line: string): ListFence | undefined {
  const markers = LIST_MARKERS_RE.exec(line)?.[0];
  const fence = markers === undefined ? undefined : parseFence(line.slice(markers.length));
  return markers === undefined || fence === undefined ? undefined : { ...fence, indent: columnsOf(markers) };
}

/**
 * The last line of the code a list item's fence opens (D380). As CommonMark
 * has it, the closing fence may be indented as far as the item's text and
 * three more, and a line indented less than that text ends the item, and the
 * code with it, whether or not a closing fence was seen.
 */
function lastLineOfListFence(lines: readonly string[], openedAt: number, fence: ListFence): number {
  for (let i = openedAt + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() === '') continue;
    const indent = columnsOf(/^[ \t]*/.exec(line)?.[0] ?? '');
    if (indent < fence.indent) return i - 1;
    const closing = indent <= fence.indent + 3 ? parseFence(line.trimStart()) : undefined;
    if (closing !== undefined && closing.isBare && closing.char === fence.char && closing.length >= fence.length) return i;
  }
  return lines.length - 1;
}

/** The width of `text` on screen, a tab going to the next multiple of four. */
function columnsOf(text: string): number {
  return [...text].reduce((column, char) => (char === '\t' ? column + 4 - (column % 4) : column + 1), 0);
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
