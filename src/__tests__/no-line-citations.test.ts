import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The three spellings a line citation takes in this repository. The first was the only one the
 * original sweep matched, which is why the other two survived it (D272): a check written against
 * the form in front of you reports a clean tree as soon as the author writes it a second way.
 */
const CITATION = /[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|mts|cts|js|jsx|md|json|sql|sh):\d+(?:-\d+)?/g;
/** Prose: `(line 25)`, `(lines 123–129)`, `(from line 50)`. */
const PROSE_CITATION = /\((?:from )?lines? \d+/g;
/** A document cited by line where there is no extension to match on: `ADR 021:125`. */
const REFERENCE_CITATION = /\b[A-Z][A-Z0-9_-]+ \d+:\d+/g;

/**
 * Line numbers that are not citations but the evidence itself, and so are left alone. A quote that
 * is edited stops matching and fails the test below, which is the moment to look at whether it is
 * still one.
 */
const NOT_A_CITATION = [
  // `mast_outline` prints `<start>-<end> <chars>c <heading>`.
  '18c a.md > Guide',
  // `mast_signature` prints `type_context` as `Name -> path:line`.
  'Shape -> src/a-decoy.ts:1, Circle -> src/a-decoy.ts:2',
  // vitest prints `file:line` in a failure line.
  'vi.waitFor.timeout src/indexer/__tests__/watcher.test.ts:80',
  // D157's measurement of where a chunk starts, which is a span and not an address.
  '(lines 18 to 22)',
  // D147's graph key. Edges are stored as `path:name@line`, so the number is inside the key.
  '(line 66, `method@64`)',
];

/**
 * The append-only records. A line number in one of these is an observation made about a document
 * at a version — "the registration (line 5151) says" — not an address the reader is meant to
 * follow, and rewriting it would falsify a record of what was read. CLAUDE.md names these as
 * append-only, or as committed published artifacts. The rule binds every other document; these
 * are the same category as a stack trace.
 */
const DATED_RECORDS: readonly RegExp[] = [
  /^adr\/proposals\/.*\/PLAN-EXCERPT\.md$/,
  /^\.agents\//,
  /^\.history\//,
  /^eval\/results\//,
  /^eval\/spikes\//,
  /^eval\/GITNEXUS_COMPARISON\.md$/,
];

function isDatedRecord(path: string): boolean {
  return DATED_RECORDS.some((pattern) => pattern.test(path));
}

/** The tracked Markdown, which is this repository's documentation. */
function markdownFiles(): string[] {
  return execFileSync('git', ['ls-files', '*.md'], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((line) => line !== '');
}

/**
 * Every citation on a line outside a fenced code block. A fence is skipped because that is
 * where a document quotes a program's output, and there the line number is what was printed.
 */
function citationsIn(path: string, source: string): string[] {
  const found: string[] = [];
  let fence: string | null = null;
  source.split('\n').forEach((line, index) => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]?.[0];
    if (marker !== undefined && (fence === null || marker === fence)) fence = fence === null ? marker : null;
    if (fence !== null || NOT_A_CITATION.some((quote) => line.includes(quote))) return;
    for (const pattern of [CITATION, PROSE_CITATION, REFERENCE_CITATION]) {
      for (const match of line.matchAll(pattern)) found.push(`${path}:${index + 1}  ${match[0]}`);
    }
  });
  return found;
}

/**
 * No living document in this repository cites a line number, and the reason is measured rather
 * than assumed: every ledger citation the 0.6.0 tracker was assembled with had drifted within a
 * day, and a line number that resolves looks exactly like one that resolves correctly (D270).
 * Rows and symbols are addressed by ID, qualified path, heading or name instead; see CLAUDE.md.
 *
 * The rule is enforced here rather than trusted to memory because the failure mode is silence:
 * nothing goes red when a citation rots, it simply starts pointing at a different paragraph.
 *
 * Markdown only. A `path:line` inside a code comment is swept by hand — in a string literal the
 * same text is usually real data (a chunk id, an expected search hit, a parsed tool response) and
 * a regex cannot tell the two apart. That distinction stays a reviewer's judgement.
 */
describe('documentation cites no line numbers', () => {
  const files = markdownFiles();
  const living = files.filter((path) => !isDatedRecord(path));

  // A walk of no files passes every check below.
  it('finds the Markdown this checks', () => {
    expect(files).toContain('docs/defects/LEDGER.md');
    expect(files).toContain('CLAUDE.md');
    expect(files.length).toBeGreaterThan(40);
  });

  // The exemption list is small; a pattern that quietly matched the tree would make the check below
  // pass by checking nothing.
  it('leaves the dated records aside and checks the rest', () => {
    expect(living).toContain('docs/defects/LEDGER.md');
    expect(living).toContain('adr/proposals/release-0.6.0/TRACKER.md');
    expect(living.length).toBeGreaterThan(files.length / 2);
  });

  it('has no citation carrying a line number', () => {
    const offences = living.flatMap((path) =>
      citationsIn(path, readFileSync(join(REPO_ROOT, path), 'utf8')),
    );

    expect(offences).toEqual([]);
  });

  // The readers below are the whole check, so each is given a case that must fail and one that must
  // not — a regex that matched nothing would otherwise report a clean repository.
  it('reads a citation but not a quoted fence', () => {
    const source = [
      'See `src/graph/populate.ts:2446` for the walk.',
      '```',
      'src/a.ts:1  alphaFunction  function  (exported)',
      '```',
      '',
      'A bare path with no line is `src/graph/populate.ts`.',
    ].join('\n');

    expect(citationsIn('x.md', source)).toEqual(['x.md:1  src/graph/populate.ts:2446']);
  });

  it('reads the two spellings the first sweep missed', () => {
    const source = 'Row M5 (line 25), deferred; ADR 021:125, "Not decided here".';

    expect(citationsIn('x.md', source)).toEqual(['x.md:1  (line 25', 'x.md:1  ADR 021:125']);
  });

  it('does not read a time of day, a ratio or an intrinsic line 1', () => {
    const source = 'Begins 19:27, paired 1:1, and the front matter is `---` on line 1.';

    expect(citationsIn('x.md', source)).toEqual([]);
  });
});
