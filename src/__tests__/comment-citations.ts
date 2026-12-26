/**
 * A line citation that lives inside a comment, and the machinery that tells a
 * comment from the code beside it.
 *
 * WHY THIS EXISTS. `no-line-citations.test.ts` used to say that this distinction
 * "stays a reviewer's judgement" because "no regex tells the two apart" — that a
 * `path:line` inside a string literal is usually real data (a chunk id, an
 * expected search hit, a line of `mast_outline` output), and the same text inside
 * a comment is a citation. The first half is true and this module keeps it: a
 * citation is only ever reported when it lies wholly inside a comment. The second
 * half is false. A regular expression cannot tell them apart; a character-level
 * state machine can, and does — `commentMasks` below is one, and it reports
 * nothing here that is not a citation. The hand sweep that took its place was the
 * weaker instrument, and it is what left a substantial share behind (D272).
 *
 * The scanner is adapted from `citation-drift.mjs` in the grizzly-experiment
 * repository (`.agents/review-feedback/scripts/`), which has run it over that
 * repo's whole tree since 2026-09-18. Its reasoning is kept with it: the cheap
 * tests are all wrong here — a line starting `*` is usually a block-comment body
 * but can be a multiplication continuation, a trailing `// see Foo.ts:N` is a
 * comment on a line of code, and a `//` inside a string literal opens nothing.
 * See `docs/provenance/`.
 */

/**
 * The three spellings a line citation takes in this repository, as one producer:
 * the Markdown check and the code-comment check both read them from here, so the
 * two cannot come to check different things (S-05).
 *
 * The first was the only one the original sweep matched, which is why the other
 * two survived it (D272): a check written against the form in front of you
 * reports a clean tree as soon as the author writes it a second way. Each is
 * spelled here as a shape and not as an instance, since an instance in this file
 * would be a citation this file reports.
 */
export const CITATION = /[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|mts|cts|js|jsx|md|json|sql|sh):\d+(?:-\d+)?(?:,\d+)*/g;
/** Prose: `(line N)`, `(lines N–M)`, `(from line N)`. */
export const PROSE_CITATION = /\((?:from )?lines? \d+/g;
/** A document cited by line where there is no extension to match on: `ADR NNN:N`. */
export const REFERENCE_CITATION = /\b[A-Z][A-Z0-9_-]+ \d+:\d+/g;

/** The three, in the order the checks report them. */
export const CITATION_PATTERNS: readonly RegExp[] = [CITATION, PROSE_CITATION, REFERENCE_CITATION];

/**
 * Per-line "is this character inside a comment?" masks for a TS/JS source file.
 *
 * A single pass tracking four states — code, string, line comment, block comment —
 * because the cheap tests are all wrong here: a line starting `*` is usually a
 * block-comment body but can be a multiplication continuation; a trailing
 * `// see Foo.ts:N` is a comment on a line of code; and a `//` inside a string
 * literal opens nothing. Strings are only recognised from code, so a quote inside
 * a comment cannot desync the scan.
 *
 * Each mask is indexed by UTF-16 code unit, matching the `line[i]` a caller will
 * slice with, and blanking by index is what keeps a match's offsets aligned with
 * the line it came from.
 */
export function commentMasks(text: string): Uint8Array[] {
  const masks: Uint8Array[] = [];
  let mask: number[] = [];
  let mode: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tick' = 'code';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const d = text[i + 1];
    if (c === '\n') {
      masks.push(Uint8Array.from(mask));
      mask = [];
      if (mode === 'line') mode = 'code';
      continue;
    }
    mask.push(mode === 'line' || mode === 'block' ? 1 : 0);
    if (mode === 'code') {
      if (c === '/' && d === '/') { mode = 'line'; mask[mask.length - 1] = 1; }
      else if (c === '/' && d === '*') { mode = 'block'; mask[mask.length - 1] = 1; }
      else if (c === "'") mode = 'sq';
      else if (c === '"') mode = 'dq';
      else if (c === '`') mode = 'tick';
    } else if (mode === 'block') {
      if (c === '*' && d === '/') { mask.push(1); i++; mode = 'code'; }
    } else if (c === '\\') {
      mask.push(0);
      i++;
    } else if ((mode === 'sq' && c === "'") || (mode === 'dq' && c === '"') || (mode === 'tick' && c === '`')) {
      mode = 'code';
    }
  }
  masks.push(Uint8Array.from(mask));
  return masks;
}

/** The comment characters of a line with everything else blanked. Offsets are preserved. */
export function commentOnly(line: string, mask: Uint8Array | undefined): string {
  if (mask === undefined) return '';
  let out = '';
  for (let i = 0; i < line.length; i++) out += mask[i] === 1 ? line[i] : ' ';
  return out;
}

/**
 * Every citation on a line of code that lies wholly inside a comment, as
 * `<line>  <match>`, in the shape the Markdown check reports its own.
 *
 * A `path:line:column` is a stack frame — output pasted from a run, which is
 * recorded evidence rather than a reference, and rewriting it falsifies the
 * transcript. The same rule that protects a dated record protects it.
 */
export function citationsInCodeComments(path: string, source: string): string[] {
  const masks = commentMasks(source);
  const lines = source.split('\n');
  const found: string[] = [];
  lines.forEach((line, index) => {
    const mask = masks[index];
    const comment = commentOnly(line, mask);
    if (comment.trim() === '') return;
    for (const pattern of CITATION_PATTERNS) {
      for (const match of comment.matchAll(pattern)) {
        // The text must lie wholly in the comment: a match that starts or ends in
        // code is data the comment merely quotes.
        let whole = true;
        for (let k = match.index; k < match.index + match[0].length; k++) {
          if (mask?.[k] !== 1) { whole = false; break; }
        }
        if (!whole) continue;
        if (/^:\d/.test(comment.slice(match.index + match[0].length))) continue;
        found.push(`${path}:${index + 1}  ${match[0]}`);
      }
    }
  });
  return found;
}
