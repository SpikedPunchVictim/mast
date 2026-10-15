import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** `file.ts:1234` or `file.md:12-34` — a citation that decays the moment a line is added above it. */
const CITATION = /[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|mts|cts|js|jsx|md|json|sql|sh):\d+(?:-\d+)?/g;

/**
 * The lines where a line number is not a citation but the subject: verbatim quotes of a
 * program's own output, which prints `path:line`. A quote that is edited stops matching and
 * fails the test below, which is the moment to look at whether it is still a quote.
 */
const QUOTED_OUTPUT = [
  // `mast_outline` prints `<line>-<line> <chars>c <heading>`.
  '18c a.md > Guide',
  // `mast_signature` prints `type_context` as `Shape -> src/a-decoy.ts:1, Circle -> ...`.
  'Shape -> src/a-decoy.ts:1, Circle -> src/a-decoy.ts:2',
  // vitest prints `file:line` in a failure line.
  'vi.waitFor.timeout src/indexer/__tests__/watcher.test.ts:80',
];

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
    if (fence !== null || QUOTED_OUTPUT.some((quote) => line.includes(quote))) return;
    for (const match of line.matchAll(CITATION)) found.push(`${path}:${index + 1}  ${match[0]}`);
  });
  return found;
}

/**
 * No document in this repository cites a line number, and the reason is measured rather than
 * assumed: every ledger citation the 0.6.0 tracker was assembled with had drifted within a day,
 * and a line number that resolves looks exactly like one that resolves correctly (D270). Rows
 * and symbols are addressed by ID, qualified path, heading or name instead; see CLAUDE.md.
 *
 * The rule is enforced here rather than trusted to memory because the failure mode is silence:
 * nothing goes red when a citation rots, it simply starts pointing at a different paragraph.
 */
describe('documentation cites no line numbers', () => {
  const files = markdownFiles();

  // A walk of no files passes every check below.
  it('finds the Markdown this checks', () => {
    expect(files).toContain('docs/defects/LEDGER.md');
    expect(files).toContain('CLAUDE.md');
    expect(files.length).toBeGreaterThan(40);
  });

  it('has no citation carrying a line number', () => {
    const offences = files.flatMap((path) => citationsIn(path, readFileSync(join(REPO_ROOT, path), 'utf8')));

    expect(offences).toEqual([]);
  });

  // The reader below is the whole check, so it is given a case that must fail and one that must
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
});
