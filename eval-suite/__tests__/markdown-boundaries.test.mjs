import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceHeadingLines } from '../markdown-boundaries-lib.mjs';
import { checkRoot, exitCodeFor, parseArgs, outPathOf, UsageError } from '../markdown-boundaries.mjs';

const SUITE = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('referenceHeadingLines: headings and front matter', () => {
  it('reports the 1-based line of each heading up to the depth', () => {
    const lines = referenceHeadingLines('# A\n\n## B\n\n### C\n', 2);

    expect(lines).toEqual([1, 3]);
  });

  it('reads no heading inside leading front matter', () => {
    const lines = referenceHeadingLines('---\ntitle: x\n# a yaml comment\n---\n\n# Real\n', 2);

    expect(lines).toEqual([6]);
  });

  it('takes a --- opener with trailing spaces for front matter', () => {
    const lines = referenceHeadingLines('---  \ntitle: x\n# a yaml comment\n---\n\n# Real\n', 2);

    expect(lines).toEqual([6]);
  });

  it('closes front matter on a --- closer with trailing whitespace', () => {
    const lines = referenceHeadingLines('---\ntitle: x\n# a yaml comment\n---\t \n\n# Real\n', 2);

    expect(lines).toEqual([6]);
  });

  it('does not take a --- on line 1 with no closer for front matter', () => {
    const lines = referenceHeadingLines('---\n\n# Title\n\nbody\n', 2);

    expect(lines).toEqual([3]);
  });
});


/**
 * A no-break space, written as an escape: the character itself is invisible in a source
 * file, and `no-irregular-whitespace` refuses one. Which of the two follows a `#` is
 * exactly what CommonMark's rule and a `\s` disagree about (D230).
 */
const NBSP = String.fromCharCode(0xa0);

const at = (src, options) => referenceHeadingLines(src, 2, options);

describe('referenceHeadingLines: fences', () => {
  it('reads no heading inside a fenced block', () => {
    expect(at('# A\n\n```\n# not\n```\n\n# B\n')).toEqual([1, 7]);
  });

  it('does not close a fence on a shorter fence', () => {
    expect(at('# A\n\n````md\n```\n# inside\n```\n````\n\n# B\n')).toEqual([1, 9]);
  });

  it('does not close a fence on a line with an info string', () => {
    expect(at('# A\n\n```markdown\n```bash\n# inside\n```\n```\n\n# B\n')).toEqual([1, 9]);
  });

  it('closes a fence on a longer fence of the same character', () => {
    expect(at('# A\n\n```\n# inside\n`````\n\n# B\n')).toEqual([1, 7]);
  });

  it('does not close a backtick fence on a tilde fence', () => {
    expect(at('# A\n\n```\n~~~\n# inside\n```\n\n# B\n')).toEqual([1, 8]);
  });

  it('reads a tilde fence', () => {
    expect(at('# A\n\n~~~\n# inside\n~~~\n\n# B\n')).toEqual([1, 7]);
  });

  it('reads a fence indented by three spaces', () => {
    expect(at('# A\n\n   ```\n# inside\n   ```\n\n# B\n')).toEqual([1, 7]);
  });

  it('does not take a backtick line whose info string holds a backtick for a fence', () => {
    expect(at('# A\n\n```inline```\n\n# B\n\n```\ncode\n```\n\n# C\n')).toEqual([1, 5, 11]);
  });
});

describe('referenceHeadingLines: unclosed openers and the strict reading', () => {
  const UNCLOSED = '# A\n\n```ts\nconst x = 1;\n\n# B\n\n```ts\nconst y = 2;\n';

  it('reads an opener with no closer below it as text, so later headings count', () => {
    expect(at(UNCLOSED)).toEqual([1, 6]);
  });

  it('under strict, runs an opener with no closer to the end of the file', () => {
    expect(at(UNCLOSED, { strict: true })).toEqual([1]);
  });

  it('gives the same lines under strict when every opener has a closer', () => {
    const src = '# A\n\n```\n# inside\n```\n\n# B\n';

    expect(at(src, { strict: true })).toEqual(at(src));
  });
});

describe('referenceHeadingLines: HTML comments, which only the strict reading models', () => {
  const COMMENTED = '# A\n\n<!--\n# not a heading\n-->\n\n# B\n';

  // CommonMark's HTML block type 2: a line opening `<!--` runs to the first line holding
  // `-->`, and no ATX heading starts inside it. The chunker reads one, measured 2026-10-15 —
  // `COMMENTED` gives it `x.md > A | x.md > not a heading | x.md > B` — which is why the
  // model is on the strict side, where CommonMark lives, and is reported rather than failed.
  it('reads no heading inside an HTML comment', () => {
    expect(at(COMMENTED, { strict: true })).toEqual([1, 7]);
  });

  it('reads the heading inside it by default, which is what the chunker reads', () => {
    expect(at(COMMENTED)).toEqual([1, 4, 7]);
  });

  it('closes on a --> on the opener\'s own line, and the rest of that line is still the block', () => {
    expect(at('# A\n\n<!-- # not a heading -->\n\n# B\n', { strict: true })).toEqual([1, 5]);
  });

  it('runs to the end of the file when the comment never closes', () => {
    expect(at('# A\n\n<!--\n# not a heading\n', { strict: true })).toEqual([1]);
  });

  it('does not open a comment on a <!-- inside a fence', () => {
    expect(at('# A\n\n```\n<!--\n```\n\n# B\n', { strict: true })).toEqual([1, 7]);
  });
});

describe('referenceHeadingLines: line endings, byte-order mark, tabs', () => {
  it('reads fences in a file with CRLF line endings', () => {
    expect(at('# A\r\n\r\n```bash\r\n# inside\r\n```\r\n\r\n# B\r\n')).toEqual([1, 7]);
  });

  it('reads front matter in a file with CRLF line endings', () => {
    expect(at('---\r\ntitle: x\r\n# yaml\r\n---\r\n\r\n# Real\r\n')).toEqual([6]);
  });

  it('reads front matter after a byte-order mark', () => {
    expect(at('\uFEFF---\ntitle: x\n# yaml\n---\n\n# Real\n')).toEqual([6]);
  });

  it('reads a heading on line 1 after a byte-order mark', () => {
    expect(at('\uFEFF# Title\n\nx\n## Sub\n')).toEqual([1, 4]);
  });

  it('does not take a fence line indented with a tab for a fence', () => {
    expect(at('# A\n\n\t```\n# H\n```\n\n# B\n')).toEqual([1, 4, 7]);
  });
});

describe('referenceHeadingLines: which line is an ATX heading', () => {
  // The reference read the chunker's own regex here, so it agreed with it line for line on
  // every file of nine corpora and could not report a heading the chunker reads wrongly
  // (D230). It now reads CommonMark's rule, and each case below is one the two disagreed on.
  it('reads a heading indented by up to three spaces', () => {
    expect(at('  ## Required Changes\n\nbody\n')).toEqual([1]);
  });

  it('reads no heading indented by four spaces, which is a code block', () => {
    expect(at('    ## Not a heading\n')).toEqual([]);
  });

  it('reads a bare ## as a heading with no text', () => {
    expect(at('# A\n\n##\n\nbody\n')).toEqual([1, 3]);
  });

  // `\s` is not CommonMark's whitespace, and the old reference's `\s+` made this a heading.
  it('reads no heading where the # is followed by a no-break space', () => {
    expect(at(`#${NBSP}A\n`)).toEqual([]);
  });

  it('reads a heading whose hashes are followed by a tab', () => {
    expect(at('#\tA\n')).toEqual([1]);
  });

  it('reads no heading on an indented ## line inside a fence', () => {
    expect(at('# A\n\n```\n  ## inside\n```\n')).toEqual([1]);
  });
});

describe('checkRoot', () => {
  const makeRoot = (files) => {
    const root = mkdtempSync(join(tmpdir(), 'md-boundaries-'));
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), body);
    }
    return root;
  };
  // A chunker that reads every `# ` line, fences or not, so a fenced heading is a difference.
  const naive = (src) => src.split('\n').flatMap((l, i) => (l.startsWith('# ') ? [i + 1] : []));

  it('counts the .md files and names the ones whose lines differ', () => {
    const root = makeRoot({ 'ok.md': '# A\n', 'bad.md': '```\n# in\n```\n' });

    const result = checkRoot(root, naive, { depth: 2 });

    expect({ files: result.files, differ: result.differ.map((d) => d.file) }).toEqual({ files: 2, differ: ['bad.md'] });
  });

  it('reports both sides of a difference', () => {
    const root = makeRoot({ 'bad.md': '```\n# in\n```\n' });

    const [difference] = checkRoot(root, naive, { depth: 2 }).differ;

    expect({ built: difference.built, reference: difference.reference }).toEqual({ built: [2], reference: [] });
  });

  it('skips node_modules and .git', () => {
    const root = makeRoot({ 'node_modules/p/README.md': '# x\n', '.git/x.md': '# x\n', 'a.md': '# A\n' });

    expect(checkRoot(root, naive, { depth: 2 }).files).toBe(1);
  });

  it('lists under strict the files the strict reading would change, apart from the differing ones', () => {
    const root = makeRoot({ 'stray.md': '# A\n\n```\n# B\n' });
    const lenientChunker = (src) => referenceHeadingLines(src, 2);

    const result = checkRoot(root, lenientChunker, { depth: 2, strict: true });

    expect({ differ: result.differ, strictOnly: result.strictOnly.map((d) => d.file) }).toEqual({ differ: [], strictOnly: ['stray.md'] });
  });

  it('leaves strictOnly empty without strict', () => {
    const root = makeRoot({ 'stray.md': '# A\n\n```\n# B\n' });

    expect(checkRoot(root, (src) => referenceHeadingLines(src, 2), { depth: 2 }).strictOnly).toEqual([]);
  });
});

describe('parseArgs', () => {
  it('takes roots, --strict and --out', () => {
    expect(parseArgs(['a', '--strict', 'b', '--out', 'x.json'])).toEqual({ roots: ['a', 'b'], strict: true, out: 'x.json' });
  });

  it('rejects no roots', () => {
    expect(() => parseArgs([])).toThrow(UsageError);
  });

  it('rejects --out with no path', () => {
    expect(() => parseArgs(['a', '--out'])).toThrow(UsageError);
  });

  it('rejects an unknown flag', () => {
    expect(() => parseArgs(['a', '--lenient'])).toThrow(UsageError);
  });
});

describe('outPathOf', () => {
  it('defaults to eval-suite/out', () => {
    expect(outPathOf({ out: null, cwd: '/x' })).toBe(join(SUITE, 'out', 'markdown-boundaries.json'));
  });

  it('refuses a path inside eval/results', () => {
    expect(() => outPathOf({ out: join(SUITE, '..', 'eval', 'results', 'x.json'), cwd: '/x' })).toThrow(UsageError);
  });

  it('resolves a relative path against the working directory', () => {
    expect(outPathOf({ out: 'r.json', cwd: '/tmp/w' })).toBe('/tmp/w/r.json');
  });
});

// D232: a root with no Markdown under it printed `0 md files, 0 differ` and exited
// 0, so a check that had read nothing was indistinguishable from one that agreed.
describe('exitCodeFor', () => {
  it('fails a root with no Markdown file in it, which the check cannot have read', () => {
    expect(exitCodeFor([{ files: 0, differ: [], strictOnly: [] }])).toBe(1);
  });

  it('passes a root whose two readings agree over files it did read', () => {
    expect(exitCodeFor([{ files: 3, differ: [], strictOnly: [] }])).toBe(0);
  });

  it('fails a root whose readings differ', () => {
    expect(exitCodeFor([{ files: 3, differ: [{ file: 'a.md' }], strictOnly: [] }])).toBe(1);
  });
});
