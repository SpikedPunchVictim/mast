import { describe, it, expect } from 'vitest';
import {
  findHeading,
  renderDirectoryLine,
  renderLineRange,
  renderOutline,
  renderSubtree,
} from '../markdown-outline.js';
import { scanMarkdown } from '../extractors/markdown.js';

// Sizes in these expectations are characters including each line's newline,
// counted by hand from the fixture: the outline's numbers are what an agent
// uses to decide whether a section is worth fetching, so they are pinned.
const DOC = [
  '---',              // 1
  'title: Release plan',
  'status: active',
  'depends_on:',
  '  - T-1',          // 5
  '  - T-2',
  '---',
  '# Plan',
  'Intro.',
  '## Install',       // 10
  'Run it.',
  '```sh',
  '# not a heading',
  '```',
  '### macOS',        // 15
  'brew.',
  '## Usage',
  'Use it.',
].join('\n') + '\n';

describe('renderOutline', () => {
  it('lists every heading level with its subtree lines and size, under a header with the file size', () => {
    const outline = renderOutline('docs/plan.md', scanMarkdown(DOC));

    expect(outline).toBe([
      'docs/plan.md | 18 lines | 163 chars',
      'fm: title=Release plan status=active depends_on=[T-1,T-2]',
      '8-18 92c # Plan',
      '10-16 61c   ## Install',
      '15-16 16c     ### macOS',
      '17-18 17c   ## Usage',
    ].join('\n') + '\n');
  });

  it('cuts a long front-matter value at 60 characters and marks the cut', () => {
    const outline = renderOutline('a.md', scanMarkdown(`---\nsummary: ${'x'.repeat(70)}\n---\n`));

    expect(outline.split('\n')[1]).toBe(`fm: summary=${'x'.repeat(60)}…`);
  });

  it('omits the front-matter line when the file has none', () => {
    const outline = renderOutline('a.md', scanMarkdown('# Only\ntext\n'));

    expect(outline).toBe('a.md | 2 lines | 12 chars\n1-2 12c # Only\n');
  });
});

describe('findHeading', () => {
  const scan = scanMarkdown(DOC + '## Notes\n### macOS\nmore.\n');

  it('finds a heading by its own text, with or without the leading hashes', () => {
    const byText = findHeading(scan, 'Usage');
    const byHashes = findHeading(scan, '## Usage');

    expect([byText.kind, byHashes.kind]).toEqual(['found', 'found']);
    expect(byText.kind === 'found' ? byText.heading.line : 0).toBe(17);
  });

  it('reports every candidate when the text alone names more than one heading', () => {
    const result = findHeading(scan, 'macOS');

    expect(result.kind === 'ambiguous' ? result.candidates.map((h) => h.line) : []).toEqual([15, 20]);
  });

  it('settles the ambiguity with an ancestor path', () => {
    const result = findHeading(scan, 'Notes > macOS');

    expect(result.kind === 'found' ? result.heading.line : 0).toBe(20);
  });

  it('reports a heading that is not there as missing', () => {
    expect(findHeading(scan, 'Uninstall').kind).toBe('missing');
  });

  it('does not take a `#` line inside a fence for a heading', () => {
    expect(findHeading(scan, 'not a heading').kind).toBe('missing');
  });

  // D244: the request was split on every `>`, so a heading whose text holds one
  // could not be named, or named another heading instead, silently.
  it('finds a heading whose own text holds `>` by that text (D244)', () => {
    const result = findHeading(scanMarkdown('# Types\n## Map<K> > V\ntext\n'), 'Map<K> > V');

    expect(result.kind === 'found' ? result.heading.line : 0).toBe(2);
  });

  it('reports both headings when a path and another heading\'s own text read the same (D244)', () => {
    const result = findHeading(scanMarkdown('## Foo\n### Bar\nx\n## Foo > Bar\ny\n'), 'Foo > Bar');

    expect(result.kind === 'ambiguous' ? result.candidates.map((h) => h.line) : []).toEqual([2, 4]);
  });

  // D257: both readings stripped leading `#`s, so a heading whose own text
  // begins with one could not be named by that text at all.
  it('finds a heading whose own text starts with `#`, by that text (D257)', () => {
    const result = findHeading(scanMarkdown('## #hashtag\ntext\n'), '#hashtag');

    expect(result.kind === 'found' ? result.heading.line : 0).toBe(1);
  });

  it('finds a heading whose own text starts with `#`, by an ancestor path (D257)', () => {
    const result = findHeading(scanMarkdown('# Guide\n## #hashtag\ntext\n'), 'Guide > #hashtag');

    expect(result.kind === 'found' ? result.heading.line : 0).toBe(2);
  });

  it('reports both headings when a leading `#` reads as a marker and as text (D257)', () => {
    const result = findHeading(scanMarkdown('## hashtag\n## #hashtag\n'), '#hashtag');

    expect(result.kind === 'ambiguous' ? result.candidates.map((h) => h.line) : []).toEqual([1, 2]);
  });
});

// D245: a trailing `#` run was stripped whether or not a space came before it.
// CommonMark strips a closing sequence only after a space.
describe('heading text', () => {
  it('keeps a `#` that ends a word', () => {
    expect(scanMarkdown('## Learn C#\n').headings.map((h) => h.text)).toEqual(['Learn C#']);
  });

  it('drops a closing sequence written after a space', () => {
    expect(scanMarkdown('## Usage ##\n').headings.map((h) => h.text)).toEqual(['Usage']);
  });

  // D256: the opener's space was taken by the opener, so a heading of only a
  // closing sequence kept it as its text.
  it('reads a heading made only of a closing sequence as empty', () => {
    expect(scanMarkdown('### ###\n## #\n').headings.map((h) => h.text)).toEqual(['', '']);
  });
});

describe('renderSubtree', () => {
  it('returns the heading with its subsections, under a located header', () => {
    const scan = scanMarkdown(DOC);
    const found = findHeading(scan, 'Install');
    if (found.kind !== 'found') throw new Error('fixture heading missing');

    const text = renderSubtree('docs/plan.md', scan, found.heading);

    expect(text).toBe(
      'docs/plan.md:10-16 61c  plan.md > Plan > Install\n' +
      '## Install\nRun it.\n```sh\n# not a heading\n```\n### macOS\nbrew.\n',
    );
  });
});

describe('renderLineRange', () => {
  it('returns exactly the lines asked for, labelled with the section the first one is in', () => {
    const text = renderLineRange('docs/plan.md', scanMarkdown(DOC), 11, 12);

    expect(text).toBe('docs/plan.md:11-12 14c  plan.md > Plan > Install\nRun it.\n```sh\n');
  });

  it('labels lines before the first heading with the file name alone', () => {
    const text = renderLineRange('docs/plan.md', scanMarkdown(DOC), 2, 2);

    expect(text).toBe('docs/plan.md:2-2 20c  plan.md\ntitle: Release plan\n');
  });

  it('stops at the end of the file when the range runs past it', () => {
    const text = renderLineRange('docs/plan.md', scanMarkdown(DOC), 18, 40);

    expect(text).toBe('docs/plan.md:18-18 8c  plan.md > Plan > Usage\nUse it.\n');
  });
});

describe('renderDirectoryLine', () => {
  it('gives the front-matter title and the status, epic and dependency fields', () => {
    expect(renderDirectoryLine('docs/plan.md', scanMarkdown(DOC)))
      .toBe('docs/plan.md | Release plan | status=active depends_on=[T-1,T-2]\n');
  });

  it('falls back to the first top-level heading when there is no title', () => {
    expect(renderDirectoryLine('a.md', scanMarkdown('intro\n# Title Here\n'))).toBe('a.md | Title Here\n');
  });
});
