import type { MarkdownHeading, MarkdownScan } from './extractors/markdown.js';

// Renderers behind `mast_outline` and `mast_section` (ADR doc-search-quality,
// M4 as narrowed after spike s03). The formats are the ones s03 costed against
// grizzly's recorded reads: plain lines rather than JSON objects, because the
// saving s03 measured depends on an outline staying near 500 characters.

/** Front-matter fields a directory outline shows after the title, in this order. */
const DIRECTORY_FIELDS = ['status', 'epic', 'depends_on'] as const;

/** Longest front-matter value an outline prints whole, as s03 costed it; a longer one is cut and marked. */
const FRONT_MATTER_VALUE_CHARS = 60;

export type HeadingLookup =
  | { readonly kind: 'found'; readonly heading: MarkdownHeading }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly MarkdownHeading[] }
  | { readonly kind: 'missing' };

/**
 * One file's outline: a header with its size, its front matter, then every
 * heading at every level as `<start>-<end> <chars>c <indent><hashes> <text>`,
 * where the range and size cover the heading's subsections. The sizes are what
 * let a caller choose a section without fetching it.
 */
export function renderOutline(path: string, scan: MarkdownScan): string {
  const out = [`${path} | ${String(scan.lines.length)} lines | ${String(charsIn(scan, 1, scan.lines.length))} chars`];
  if (scan.frontMatter.size > 0) {
    out.push(`fm: ${[...scan.frontMatter].map(([key, value]) => `${key}=${shortened(value)}`).join(' ')}`);
  }
  for (const heading of scan.headings) {
    const size = charsIn(scan, heading.line, heading.subtreeEnd);
    const marker = `${'  '.repeat(heading.level - 1)}${'#'.repeat(heading.level)}`;
    out.push(`${String(heading.line)}-${String(heading.subtreeEnd)} ${String(size)}c ${marker} ${heading.text}`);
  }
  return `${out.join('\n')}\n`;
}

/**
 * One file's line in a directory outline: `<path> | <title> | <fields>`. The
 * title is the front-matter `title`, else the first top-level heading; empty
 * parts are dropped from the end.
 */
export function renderDirectoryLine(path: string, scan: MarkdownScan): string {
  const title = scan.frontMatter.get('title') ?? scan.headings.find((h) => h.level === 1)?.text ?? '';
  const fields = DIRECTORY_FIELDS.flatMap((key) => {
    const value = scan.frontMatter.get(key);
    return value === undefined ? [] : [`${key}=${value}`];
  }).join(' ');
  const parts = [path, title, fields];
  while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  return `${parts.join(' | ')}\n`;
}

/**
 * The heading a `>`-separated path names. The last part is the heading's own
 * text and any parts before it are its nearest ancestors, so `macOS` and
 * `Install > macOS` both name `### macOS` under `## Install`. Leading `#`s on a
 * part are read both ways — as the outline's level marker and as the part's own
 * text — so a heading whose text begins with one is named by that text. A
 * heading whose text holds `>` is named by that text; an ancestor whose text
 * holds one cannot be named in a path. More than one match is reported, never
 * chosen between.
 */
export function findHeading(scan: MarkdownScan, headingPath: string): HeadingLookup {
  const trimmed = headingPath.trim();
  // A leading `#` is the outline's level marker when a caller copies one of its
  // lines (`1-1 13c # First task`), and is the heading's own first character when
  // its text begins with one (`## #hashtag`). Every reading is taken both ways,
  // for the whole request and for each part of a path, so that neither is lost:
  // a request that names one heading one way and another the other comes back
  // ambiguous, which is never chosen between. D244 kept both readings of `>` for
  // the same reason; D257 is the same miss for `#`.
  const texts = [trimmed, withoutLevelMarkers(trimmed)];
  const parts = headingPath.split('>').map((part) => part.trim());
  const paths = [parts, parts.map(withoutLevelMarkers)];
  // A heading's own text may hold `>`, so the whole request is also read as one
  // heading's text (D244).
  const candidates = scan.headings.filter((heading) => {
    const path = [...heading.ancestors, heading.text];
    return texts.includes(heading.text) || paths.some((reading) => endsWith(path, reading));
  });
  const [only] = candidates;
  if (only === undefined) return { kind: 'missing' };
  return candidates.length === 1 ? { kind: 'found', heading: only } : { kind: 'ambiguous', candidates };
}

/** The text with the leading `#`s the outline prints as a level marker taken off. */
function withoutLevelMarkers(text: string): string {
  return text.replace(/^#+\s*/, '');
}

/** A heading and its subsections, after a `<path>:<start>-<end> <chars>c  <heading path>` header. */
export function renderSubtree(path: string, scan: MarkdownScan, heading: MarkdownHeading): string {
  return renderLines(path, scan, heading.line, heading.subtreeEnd, headingPathOf(path, heading));
}

/**
 * Exactly lines `start`..`end` (1-indexed, inclusive; an `end` past the file
 * stops at its last line), labelled with the heading path of the section the
 * first line is in. The caller checks `start` is inside the file.
 */
export function renderLineRange(path: string, scan: MarkdownScan, start: number, end: number): string {
  const last = Math.min(end, scan.lines.length);
  const enclosing = scan.headings.filter((heading) => heading.line <= start).at(-1);
  const label = enclosing === undefined ? fileNameOf(path) : headingPathOf(path, enclosing);
  return renderLines(path, scan, start, last, label);
}

function renderLines(path: string, scan: MarkdownScan, start: number, end: number, label: string): string {
  const header = `${path}:${String(start)}-${String(end)} ${String(charsIn(scan, start, end))}c  ${label}`;
  return `${header}\n${scan.lines.slice(start - 1, end).map((line) => `${line}\n`).join('')}`;
}

function shortened(value: string): string {
  return value.length > FRONT_MATTER_VALUE_CHARS ? `${value.slice(0, FRONT_MATTER_VALUE_CHARS)}…` : value;
}

/** Characters in lines `start`..`end`, each counted with its newline. */
function charsIn(scan: MarkdownScan, start: number, end: number): number {
  return scan.lines.slice(start - 1, end).reduce((total, line) => total + line.length + 1, 0);
}

/** `<file name> > <ancestors> > <heading>`, the label the index gives the heading's chunk. */
export function headingPathOf(path: string, heading: MarkdownHeading): string {
  return [fileNameOf(path), ...heading.ancestors, heading.text].join(' > ');
}

function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function endsWith(whole: readonly string[], tail: readonly string[]): boolean {
  if (tail.length > whole.length) return false;
  const offset = whole.length - tail.length;
  return tail.every((part, i) => whole[offset + i] === part);
}
