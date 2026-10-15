/**
 * The reference reading of a Markdown file's heading lines, written apart from the chunker.
 *
 * Pure, and importing nothing from `src/` or `dist/`: if it shared the chunker's code it
 * could not disagree with it. The rules are CommonMark's fence rules plus YAML front
 * matter, which CommonMark does not have.
 */

/**
 * CommonMark's ATX heading line: up to three spaces of indent, one to six `#`, then a space,
 * a tab or the end of the line.
 *
 * This is deliberately not the regex the chunker reads. It was, until 2026-10-15, and the
 * two agreed line for line on every file of nine corpora — which is what made the check
 * blind on the one rule it exists to watch (D230). The three differences it was blind to:
 * an indent, which the chunker did not allow; `\s`, which is not CommonMark's whitespace,
 * and so made a `#` followed by a no-break space a heading; and a third, an opener
 * with no text, which made a bare `##` nothing at all. Only the line is read here, never
 * the text, so the closing `#` run that D245 and D256 settled on the chunker's side is
 * not restated.
 * D245 and D256 settled on the chunker's side is not restated.
 */
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
// Up to three SPACES: a tab counts as four columns in CommonMark, which makes indented code.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// CommonMark's HTML block type 2. The chunker models no HTML block at all, so this is read
// under `strict` only — see the strict branch in `referenceHeadingLines`.
const COMMENT_OPEN = /^ {0,3}<!--/;

/** The fence marker and info string on `line`, or null when it is not a fence line. */
function fenceOf(line) {
  const m = FENCE.exec(line);
  if (!m) return null;
  // A backtick fence's info string holds no backtick: ```inline``` is a code span.
  if (m[1][0] === '`' && m[2].includes('`')) return null;
  return { marker: m[1], info: m[2] };
}

function closes(fence, opener) {
  return fence.marker[0] === opener.marker[0] && fence.marker.length >= opener.marker.length && fence.info.trim() === '';
}

/**
 * 1-based line numbers of the ATX headings of at most `depth` `#`s, outside fences, leading
 * front matter and — under `strict` — HTML comments.
 *
 * `strict` is CommonMark, and this reading departs from it in two places by default, both of
 * them the chunker's own departures: an opener with no closer below it is plain text rather
 * than running to the end of the file (a stray opener must not hide every heading below it),
 * and a `#` line inside an HTML comment is a heading. The default is the chunker's reading on
 * both, so the two agree where the chunker is deliberate and the difference is reported by
 * `markdown-boundaries.mjs --strict` rather than failing a run (D230).
 */
export function referenceHeadingLines(text, depth, { strict = false } = {}) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const found = [];
  let start = 0;
  // Trailing whitespace is allowed on both delimiters because the chunker's
  // FRONT_MATTER_RE is /^---\s*$/ (src/ast/extractors/markdown.ts); a stricter reading
  // would report a false difference on such a file.
  const isDelimiter = (line) => line !== undefined && /^---\s*$/.test(line);
  if (isDelimiter(lines[0])) {
    const end = lines.findIndex((line, i) => i > 0 && isDelimiter(line));
    if (end > 0) start = end + 1;
  }
  let opener = null;
  let inComment = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (inComment) {
      if (line.includes('-->')) inComment = false;
      continue;
    }
    const fence = fenceOf(line);
    if (opener) {
      if (fence && closes(fence, opener)) opener = null;
      continue;
    }
    // CommonMark's HTML block type 2 — a line opening `<!--` runs to the first line holding
    // `-->`, and the rest of that line is still the block — so no ATX heading starts inside
    // one. The chunker models no HTML block and reads one (measured 2026-10-15: it gives
    // `x.md > A | x.md > not a heading | x.md > B` for a `#` between comment markers), and
    // the default reading here is the chunker's, so the two agree on that and the difference
    // is left to the strict reading to report rather than to fail. Under `strict` a `<!--`
    // inside a fence opens nothing: the fence branch above has already taken the line.
    if (strict && COMMENT_OPEN.test(line)) {
      if (!line.includes('-->')) inComment = true;
      continue;
    }
    if (fence) {
      const hasCloser = strict || lines.slice(i + 1).some((later) => {
        const candidate = fenceOf(later);
        return candidate !== null && closes(candidate, fence);
      });
      if (hasCloser) {
        opener = fence;
        continue;
      }
    }
    const h = HEADING.exec(line);
    if (h !== null && h[1].length <= depth) found.push(i + 1);
  }
  return found;
}
