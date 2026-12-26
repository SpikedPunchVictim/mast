import { describe, it, expect } from 'vitest';
import { scoreSets, countsOf, compareScorecards, formatComparison, sourceBesideDeclaration, reExportEnds, severalEdgesPerMarker } from '../scorecard-lib.mjs';

const meta = (m) => ({ root: 'r', tsconfig: 'tsconfig.json', prefix: '', scored_typescript_files: 3, scored_files: ['a.ts'], repeated_symbol_keys: {}, ...m });
const card = (items) => ({ meta: meta({}), items });
const buckets = (b) => ({ agree: [], wrong: [], lacks: [], extra: [], unjudged: [], ...b });

describe('scoreSets', () => {
  it('splits two sets of keys into what both have, what only the reference has, and what only mast has', () => {
    const scored = scoreSets(['a', 'b', 'c'], ['b', 'c', 'd']);

    expect(scored).toEqual(buckets({ agree: ['b', 'c'], lacks: ['a'], extra: ['d'] }));
  });

  it('counts a key once however often it is given', () => {
    const scored = scoreSets(['a', 'a'], ['a', 'a', 'a']);

    expect(scored.agree).toEqual(['a']);
  });
});

describe('countsOf', () => {
  it('gives the reference total as what agrees plus what mast lacks plus what mast has wrong', () => {
    const counts = countsOf(buckets({ agree: ['a', 'b'], wrong: ['c'], lacks: ['d'], extra: ['e'], unjudged: ['f'] }));

    expect(counts).toEqual({ reference: 4, mast: 5, agree: 2, wrong: 1, lacks: 1, extra: 1, unjudged: 1 });
  });
});

describe('compareScorecards', () => {
  it('reports a row whose counts did not move when five keys left and five others arrived', () => {
    const before = card({ calls: buckets({ agree: ['a1', 'a2', 'a3', 'a4', 'a5'] }) });
    const after = card({ calls: buckets({ agree: ['b1', 'b2', 'b3', 'b4', 'b5'] }) });

    const [row] = compareScorecards(before, after).rows;

    expect(row.delta.agree).toBe(0);
    expect(row.moves['agree -> absent']).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
    expect(row.moves['absent -> agree']).toEqual(['b1', 'b2', 'b3', 'b4', 'b5']);
  });

  it('names the state a key came from and the state it went to', () => {
    const before = card({ calls: buckets({ lacks: ['x'], wrong: ['y'] }) });
    const after = card({ calls: buckets({ agree: ['x', 'y'] }) });

    const [row] = compareScorecards(before, after).rows;

    expect(row.moves).toEqual({ 'lacks -> agree': ['x'], 'wrong -> agree': ['y'] });
  });

  it('fails when a key that agreed no longer does', () => {
    const before = card({ calls: buckets({ agree: ['x'] }) });
    const after = card({ calls: buckets({ lacks: ['x'] }) });

    const result = compareScorecards(before, after);

    expect(result.lostAgree).toEqual([{ item: 'calls', key: 'x', now: 'lacks' }]);
    expect(result.pass).toBe(false);
  });

  // The corpus changed: the reference no longer has the key either. Had it kept it, the
  // key would be in `lacks`.
  it('does not fail on a key that agreed and that neither side has any more, when the corpus changed', () => {
    const before = { meta: meta({ corpus_hash: 'one' }), items: { calls: buckets({ agree: ['x'] }) } };
    const after = { meta: meta({ corpus_hash: 'two' }), items: { calls: buckets({}) } };

    const result = compareScorecards(before, after);

    expect(result.rows[0].moves).toEqual({ 'agree -> absent': ['x'] });
    expect(result.pass).toBe(true);
  });

  // The same files, so the reference cannot have dropped it by itself: mast lost the file
  // or the symbol the key was judged by.
  it('fails on a key that agreed and that neither side has any more, when the corpus is the same', () => {
    const before = { meta: meta({ corpus_hash: 'one' }), items: { calls: buckets({ agree: ['x'] }) } };
    const after = { meta: meta({ corpus_hash: 'one' }), items: { calls: buckets({}) } };

    const result = compareScorecards(before, after);

    expect(result.lostAgree).toEqual([{ item: 'calls', key: 'x', now: 'absent' }]);
    expect(result.pass).toBe(false);
  });

  it.each(['unjudged', 'extra'])('fails when a key arrives in %s', (bucket) => {
    const before = card({ calls: buckets({}) });
    const after = card({ calls: buckets({ [bucket]: ['x'] }) });

    const result = compareScorecards(before, after);

    expect(result.newUnverified).toEqual([{ item: 'calls', key: 'x', was: 'absent', now: bucket }]);
    expect(result.pass).toBe(false);
  });

  it.each([
    ['root', { root: 'other' }],
    ['tsconfig', { tsconfig: 'packages/cli/tsconfig.json' }],
    ['prefix', { prefix: 'packages/cli/' }],
  ])('refuses two scorecards with a different %s', (field, change) => {
    const before = { meta: meta({}), items: {} };
    const after = { meta: meta(change), items: {} };

    const result = compareScorecards(before, after);

    expect(result.refused).toEqual([expect.stringContaining(field)]);
    expect(result.pass).toBe(false);
  });

  it('refuses a scorecard that scored no file', () => {
    const before = { meta: meta({}), items: {} };
    const after = { meta: meta({ scored_typescript_files: 0, scored_files: [] }), items: {} };

    const result = compareScorecards(before, after);

    expect(result.refused).toEqual([expect.stringContaining('no file')]);
    expect(result.pass).toBe(false);
  });

  // D252: only the second card was checked, so an empty first card was refused for
  // the program it built instead.
  it('refuses a first scorecard that scored no file, for that reason (D252)', () => {
    const before = { meta: meta({ corpus_hash: 'h', scored_typescript_files: 0, scored_files: [], program_files_hash: 'x' }), items: {} };
    const after = { meta: meta({ corpus_hash: 'h', program_files_hash: 'y' }), items: {} };

    expect(compareScorecards(before, after).refused).toEqual(['the first scorecard scored no file']);
  });

  // D250: with no meta on either side every refusal and every loss was skipped.
  it.each([['first', 'before'], ['second', 'after']])('refuses when the %s scorecard has no meta (D250)', (label, side) => {
    const bare = { items: {} };

    const result = compareScorecards(side === 'before' ? bare : card({}), side === 'after' ? bare : card({}));

    expect(result.refused).toEqual([`the ${label} scorecard has no meta`]);
    expect(result.pass).toBe(false);
  });

  // D227: \`run\` writes the card and exits 2 when the tsconfig has errors, and
  // compare passed the card. Its exit code is not seen by whoever reads compare.
  it.each([['first', 'before'], ['second', 'after']])('refuses when the %s scorecard\'s tsconfig had errors (D227)', (_label, side) => {
    const bad = meta({ config_errors: ["Unknown compiler option 'notAnOption'."] });
    const before = { meta: side === 'before' ? bad : meta({}), items: {} };
    const after = { meta: side === 'after' ? bad : meta({}), items: {} };

    const result = compareScorecards(before, after);

    expect(result.refused).toEqual([expect.stringContaining('tsconfig errors')]);
    expect(result.pass).toBe(false);
  });

  // D226: a third getter row was let through, because the listing of repeated
  // keys leaves out a declared accessor pair, and the row count was not read.
  it('fails when more symbol rows repeat a key over the same corpus (D226)', () => {
    const before = { meta: meta({ corpus_hash: 'h', repeated_symbol_rows: 1 }), items: {} };
    const after = { meta: meta({ corpus_hash: 'h', repeated_symbol_rows: 2 }), items: {} };

    const result = compareScorecards(before, after);

    expect(result.repeatedRowsRose).toEqual({ before: 1, after: 2 });
    expect(result.pass).toBe(false);
  });

  it('does not fail on a key that repeats for the first time when the corpus changed', () => {
    const before = { meta: meta({ corpus_hash: 'h', repeated_symbol_rows: 1, repeated_symbol_keys: { 'method a.ts:A.x': 1 } }), items: {} };
    const after = { meta: meta({ corpus_hash: 'k', repeated_symbol_rows: 2, repeated_symbol_keys: { 'method a.ts:A.x': 1, 'method a.ts:A.y': 1 } }), items: {} };

    expect(compareScorecards(before, after).pass).toBe(true);
  });

  // D249: the rise was checked only over the same corpus, and a baseline never shares
  // its corpus with a later run, so a third accessor row passed against it.
  it('fails when a key that already repeated gains a row, when the corpus changed (D249)', () => {
    const before = { meta: meta({ corpus_hash: 'h', repeated_symbol_rows: 1, repeated_symbol_keys: { 'method a.ts:A.x': 1 } }), items: {} };
    const after = { meta: meta({ corpus_hash: 'k', repeated_symbol_rows: 2, repeated_symbol_keys: { 'method a.ts:A.x': 2 } }), items: {} };

    const result = compareScorecards(before, after);

    expect(result.repeatedKeysRose).toEqual([{ key: 'method a.ts:A.x', before: 1, after: 2 }]);
    expect(result.pass).toBe(false);
  });

  it('fails when two repeated keys trade rows over the same corpus, though the total is unchanged (D249)', () => {
    const before = { meta: meta({ corpus_hash: 'h', repeated_symbol_rows: 1, repeated_symbol_keys: { 'method a.ts:A.x': 1 } }), items: {} };
    const after = { meta: meta({ corpus_hash: 'h', repeated_symbol_rows: 1, repeated_symbol_keys: { 'method a.ts:A.y': 1 } }), items: {} };

    expect(compareScorecards(before, after).repeatedKeysRose).toEqual([{ key: 'method a.ts:A.y', before: 0, after: 1 }]);
  });

  // D249: the reference is built over the files mast scored, so a file mast stops
  // indexing takes its keys out of both sides, and over a changed corpus that read as a move.
  it('fails when a file scored before is not scored now, when the corpus changed (D249)', () => {
    const before = { meta: meta({ corpus_hash: 'one', scored_files: ['a.ts', 'scripts/tool.ts'] }), items: { calls: buckets({ agree: ['scripts/tool.ts:tool > a.ts:f'] }) } };
    const after = { meta: meta({ corpus_hash: 'two', scored_files: ['a.ts'] }), items: { calls: buckets({}) } };

    const result = compareScorecards(before, after);

    expect(result.filesNoLongerScored).toEqual(['scripts/tool.ts']);
    expect(result.pass).toBe(false);
  });

  it('names the files no longer scored in the verdict', () => {
    const before = { meta: meta({ scored_files: ['a.ts', 'b.ts'] }), items: {} };
    const after = { meta: meta({ scored_files: ['a.ts'] }), items: {} };

    expect(formatComparison(compareScorecards(before, after))).toContain('b.ts');
  });

  it('refuses a scorecard that does not record the files it scored', () => {
    const { scored_files: _omitted, ...old } = meta({});

    const result = compareScorecards({ meta: old, items: {} }, card({}));

    expect(result.refused).toEqual([expect.stringContaining('files it scored')]);
  });

  // D203: one run of four over the same corpus built a program of 1337 files where the
  // others had 1451, and its reference was three pairs smaller. The corpus hash covers the
  // files scored, not the files the program was built from.
  describe('the program the reference was built from (D203)', () => {
    const same = { corpus_hash: 'one', program_source_files: 1451, program_files_hash: 'aaa' };

    it('refuses two scorecards of the same corpus whose programs hold a different number of files', () => {
      const before = { meta: meta(same), items: {} };
      const after = { meta: meta({ ...same, program_source_files: 1337, program_files_hash: 'bbb' }), items: {} };

      const result = compareScorecards(before, after);

      expect(result.refused).toEqual([expect.stringContaining('1451')]);
      expect(result.pass).toBe(false);
    });

    it('refuses two scorecards of the same corpus whose programs hold the same number of different files', () => {
      const before = { meta: meta(same), items: {} };
      const after = { meta: meta({ ...same, program_files_hash: 'bbb' }), items: {} };

      const result = compareScorecards(before, after);

      expect(result.refused).toEqual([expect.stringContaining('program')]);
      expect(result.pass).toBe(false);
    });

    it('does not refuse two scorecards whose corpus changed and whose programs differ with it', () => {
      const before = { meta: meta(same), items: {} };
      const after = { meta: meta({ corpus_hash: 'two', program_source_files: 1460, program_files_hash: 'bbb' }), items: {} };

      expect(compareScorecards(before, after).pass).toBe(true);
    });

    it('passes two scorecards of the same corpus and the same program', () => {
      const before = { meta: meta(same), items: {} };

      expect(compareScorecards(before, { meta: meta(same), items: {} }).pass).toBe(true);
    });

    // Cards made before the hash was recorded: the count is all there is to compare.
    it('falls back to the count when a card made before the hash was recorded is compared with one that has it', () => {
      const old = { meta: meta({ corpus_hash: 'one', program_source_files: 1451 }), items: {} };
      const current = { meta: meta({ ...same, program_source_files: 1337, program_files_hash: 'bbb' }), items: {} };

      expect(compareScorecards(old, current).refused).toEqual([expect.stringContaining('1337')]);
    });

    it('passes an old card against a current one when the counts agree, since nothing says they differ', () => {
      const old = { meta: meta({ corpus_hash: 'one', program_source_files: 1451 }), items: {} };

      expect(compareScorecards(old, { meta: meta(same), items: {} }).pass).toBe(true);
    });

    // D251: the program is built from the files mast scored, so mast dropping a file
    // changed it, and the refusal blamed the reference and hid the losses.
    it('does not refuse when the program differs because mast scored a different set of files (D251)', () => {
      const before = { meta: meta({ ...same, scored_files: ['a.ts', 'src/use.ts'] }), items: { 'file: indexed': buckets({ agree: ['a.ts', 'src/use.ts'] }) } };
      const after = { meta: meta({ ...same, scored_files: ['a.ts'], program_files_hash: 'bbb' }), items: { 'file: indexed': buckets({ agree: ['a.ts'], lacks: ['src/use.ts'] }) } };

      const result = compareScorecards(before, after);

      expect(result.refused).toEqual([]);
      expect(result.lostAgree).toEqual([{ item: 'file: indexed', key: 'src/use.ts', now: 'lacks' }]);
    });

    it('says in the verdict that the cards are not comparable', () => {
      const before = { meta: meta(same), items: {} };
      const after = { meta: meta({ ...same, program_source_files: 1337, program_files_hash: 'bbb' }), items: {} };

      expect(formatComparison(compareScorecards(before, after))).toContain('FAIL: not comparable');
    });
  });

  it('fails when a key is wrong that was not wrong before', () => {
    const before = card({ calls: buckets({ unjudged: ['x'] }) });
    const after = card({ calls: buckets({ wrong: ['x'] }) });

    const result = compareScorecards(before, after);

    expect(result.newWrong).toEqual([{ item: 'calls', key: 'x', was: 'unjudged' }]);
    expect(result.pass).toBe(false);
  });

  it('passes when keys only move toward agreeing, and when nothing moves', () => {
    const before = card({ calls: buckets({ lacks: ['x'], agree: ['y'] }) });
    const after = card({ calls: buckets({ agree: ['x', 'y'] }) });

    expect(compareScorecards(before, after).pass).toBe(true);
    expect(compareScorecards(before, before).pass).toBe(true);
  });

  it('compares an item only one of the two runs has against an empty one', () => {
    const before = card({});
    const after = card({ symbols: buckets({ agree: ['s'] }) });

    const [row] = compareScorecards(before, after).rows;

    expect(row.item).toBe('symbols');
    expect(row.delta.agree).toBe(1);
  });
});

describe('formatComparison', () => {
  it('prints every row, and the keys behind a failure', () => {
    const before = card({ calls: buckets({ agree: ['x'] }), symbols: buckets({ agree: ['s'] }) });
    const after = card({ calls: buckets({ lacks: ['x'] }), symbols: buckets({ agree: ['s'] }) });

    const text = formatComparison(compareScorecards(before, after));

    expect(text).toContain('calls');
    expect(text).toContain('symbols');
    expect(text).toContain('agree -> lacks');
    expect(text).toContain('x');
    expect(text).toContain('FAIL');
  });
});

// The compiler reads `lib.d.ts`; the code that runs, and that mast's edge ends in, is the
// `lib.js` beside it (D162).
describe('sourceBesideDeclaration', () => {
  const has = (...paths) => (path) => paths.includes(path);

  it.each([
    ['src/lib.d.ts', 'src/lib.js'],
    ['src/lib.d.ts', 'src/lib.jsx'],
    ['src/lib.d.mts', 'src/lib.mjs'],
    ['src/lib.d.cts', 'src/lib.cjs'],
  ])('names the script beside a declaration file: %s -> %s', (declaration, script) => {
    expect(sourceBesideDeclaration(declaration, has(script))).toBe(script);
  });

  it('keeps a declaration file that has no script beside it', () => {
    expect(sourceBesideDeclaration('src/lib.d.ts', has('src/other.js'))).toBe('src/lib.d.ts');
  });

  it('keeps a file that is not a declaration file', () => {
    expect(sourceBesideDeclaration('src/lib.ts', has('src/lib.js'))).toBe('src/lib.ts');
  });

  it('does not pair a `.d.mts` with a `.js`', () => {
    expect(sourceBesideDeclaration('src/lib.d.mts', has('src/lib.js'))).toBe('src/lib.d.mts');
  });
});

// D225: the walk read RE_EXPORTS through a Map keyed by the marker, so a marker
// with two edges kept the one stored last, and a wrong edge was hidden or the
// right one reported as lacking, by row order.
describe('reExportEnds', () => {
  const symbols = new Map([
    [1, { kind: 'export' }],
    [2, { kind: 'function' }],
    [3, { kind: 'function' }],
    [4, { kind: 'export' }],
  ]);

  it('follows every edge of a marker, whichever was stored first', () => {
    const ends = reExportEnds([{ from_id: 1, to_id: 2 }, { from_id: 1, to_id: 3 }], symbols);

    expect(ends.map((e) => [e.fromId, e.endId])).toEqual([[1, 2], [1, 3]]);
  });

  it('follows a marker that leads to a marker to the declaration at the end', () => {
    const ends = reExportEnds([{ from_id: 1, to_id: 4 }, { from_id: 4, to_id: 3 }], symbols);

    expect(ends.filter((e) => e.fromId === 1).map((e) => e.endId)).toEqual([3]);
  });

  // D248: D225's walk returned on an id it had seen without a pair, so a wrong edge
  // that closes a cycle was not reported at all.
  it('reports a marker whose edge leads back to itself', () => {
    const ends = reExportEnds([{ from_id: 1, to_id: 2 }, { from_id: 1, to_id: 1 }], symbols);

    expect(ends.map((e) => [e.fromId, e.endId])).toEqual([[1, 2], [1, 1]]);
  });

  it('reports a marker whose chain leads back into itself through another marker', () => {
    const ends = reExportEnds([{ from_id: 1, to_id: 2 }, { from_id: 1, to_id: 4 }, { from_id: 4, to_id: 1 }], symbols);

    expect(ends.filter((e) => e.fromId === 1).map((e) => e.endId)).toEqual([2, 1]);
  });

  it('reports a declaration reached along two paths once', () => {
    const five = new Map([...symbols, [5, { kind: 'export' }]]);

    const ends = reExportEnds([{ from_id: 1, to_id: 4 }, { from_id: 1, to_id: 5 }, { from_id: 4, to_id: 3 }, { from_id: 5, to_id: 3 }], five);

    expect(ends.filter((e) => e.fromId === 1).map((e) => e.endId)).toEqual([3]);
  });
});

// D248 remainder: the item above keys on the declaration a chain ends on, so a
// marker whose second edge leads back to the same declaration agrees there — as
// in the fixture above, where both of marker 1's edges reach 3 — and a wrong
// middle hop goes unseen.
describe('severalEdgesPerMarker', () => {
  it('names a marker with a second edge, whichever the second one reaches', () => {
    const edges = [{ from_id: 1, to_id: 2 }, { from_id: 1, to_id: 4 }, { from_id: 4, to_id: 3 }];

    expect(severalEdgesPerMarker(edges)).toEqual([1]);
  });

  it('names nothing when every marker has one edge', () => {
    expect(severalEdgesPerMarker([{ from_id: 1, to_id: 2 }, { from_id: 4, to_id: 3 }])).toEqual([]);
  });
});
