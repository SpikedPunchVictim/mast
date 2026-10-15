import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffDumps, verdictOf, classifyImportedName, parseArgs, outPathOf, linesOf } from '../replay-check.mjs';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..', '..');

describe('diffDumps', () => {
  it('reports nothing when the replayed graph holds the same lines as the full index', () => {
    const diff = diffDumps(['b', 'a'], ['a', 'b']);

    expect(diff).toEqual({ missing: [], extra: [] });
  });

  it('reports a line only the full index holds as missing', () => {
    const diff = diffDumps(['a'], ['a', 'b']);

    expect(diff).toEqual({ missing: ['b'], extra: [] });
  });

  it('reports a line only the replayed graph holds as extra', () => {
    const diff = diffDumps(['a', 'stale'], ['a']);

    expect(diff).toEqual({ missing: [], extra: ['stale'] });
  });

  // D228: compared as sets, a row an incremental run left twice was a line the
  // replayed dump held one more of, and a set could not see it.
  it('reports a row the replayed graph holds twice as extra (D228)', () => {
    const diff = diffDumps(['a', 'b', 'b'], ['a', 'b']);

    expect(diff).toEqual({ missing: [], extra: ['b'] });
  });

  it('reports a row the full index holds twice as missing, once per copy (D228)', () => {
    const diff = diffDumps(['a'], ['a', 'b', 'b']);

    expect(diff).toEqual({ missing: ['b', 'b'], extra: [] });
  });
});

describe('linesOf', () => {
  const tables = {
    edges: [{ t: 'POTENTIAL_CALL', r: 'import', fp: 'a.ts', fn: 'f', fl: 1, tp: 'b.ts', tn: 'g', tl: 2, cl: 3, cx: 'g()' }],
    stars: [{ f: 'a.ts', t: 'b.ts' }],
    imports: [{ f: 'a.ts', m: './b', s: '["g"]', x: 0, p: 'b.ts', a: '{"h":"g"}' }],
    symbols: [{ k: 'function', p: 'b.ts', n: 'g', l: 2, x: 1, d: 'dh', b: 'bh' }],
    reexportAliases: [{ f: 'a.ts', e: 'h', s: 'g' }],
    unresolvedStars: [{ f: 'a.ts', m: './gone' }],
    chunks: [{ f: 'b.ts', sl: 2, el: 4, t: 'function', n: 'g', pn: null, x: 1, c: 'function g() {}' }],
  };
  // One changed column per case: the lines must differ, or the replay cannot see it (D134).
  const changes = [
    ['the line of a call', 'edges', { cl: 9 }],
    ['an import alias', 'imports', { a: null }],
    ['the name an import is exported as', 'imports', { ea: '["ns"]' }],
    ['a symbol export flag', 'symbols', { x: 0 }],
    ['a symbol line', 'symbols', { l: 5 }],
    ['a symbol declaration hash', 'symbols', { d: 'other' }],
    ['a symbol body hash', 'symbols', { b: 'other' }],
    ['the source of a re-export alias', 'reexportAliases', { s: 'k' }],
    ['the module of an unresolved star', 'unresolvedStars', { m: './other' }],
    ['a chunk export flag', 'chunks', { x: 0 }],
    ['the text of a chunk', 'chunks', { c: 'function g() { return 1; }' }],
    ['the end of a chunk', 'chunks', { el: 5 }],
  ];

  it('gives one line per row', () => {
    expect(linesOf(tables)).toHaveLength(7);
  });

  it.each(changes)('gives another line when %s changes', (_what, table, change) => {
    const changed = { ...tables, [table]: [{ ...tables[table][0], ...change }] };

    expect(diffDumps(linesOf(changed), linesOf(tables)).missing).toHaveLength(1);
  });
});

describe('verdictOf', () => {
  const clean = { missing: 0, extra: 0, pendingRepairs: 0, staleFiles: 0, steps: 3, runsThatWroteAFile: 3 };

  it('passes when nothing differs and nothing is left waiting', () => {
    expect(verdictOf(clean)).toEqual({ pass: true, reasons: [] });
  });

  it('fails on a missing line', () => {
    expect(verdictOf({ ...clean, missing: 2 }).pass).toBe(false);
  });

  // Stricter than T12's wording ("nothing missing"): a line a full index does not
  // have is a stale edge, and a stale edge is a wrong answer too.
  it('fails on an extra line', () => {
    expect(verdictOf({ ...clean, extra: 1 }).pass).toBe(false);
  });

  it('fails when repairs are still pending, since the graphs were compared too early', () => {
    expect(verdictOf({ ...clean, pendingRepairs: 4 }).pass).toBe(false);
  });

  // A replay of no commits compares a full index with a full index and proves nothing.
  it('fails when no commit was replayed', () => {
    const verdict = verdictOf({ ...clean, steps: 0 });

    expect(verdict.pass).toBe(false);
    expect(verdict.reasons).toEqual(['no commit was replayed']);
  });

  it('names every reason it failed', () => {
    const verdict = verdictOf({ ...clean, missing: 1, extra: 1 });

    expect(verdict.reasons).toEqual([
      '1 line of the full index is missing after the replay',
      '1 line after the replay is not in the full index',
    ]);
  });

  // D232: every run rewriting nothing compares a full index with a full index, so
  // the check proves nothing. It was reported and left out of the verdict.
  it('fails when no run of the replay wrote a file', () => {
    const verdict = verdictOf({ ...clean, runsThatWroteAFile: 0 });

    expect(verdict.pass).toBe(false);
    expect(verdict.reasons).toEqual(['no run of the replay wrote a file, so the incremental path was never exercised']);
  });

  // A count nobody passed is not a pass: for a check, the silent reading is the wrong one.
  it('fails rather than passing when the count of runs that wrote a file is absent', () => {
    expect(verdictOf({ missing: 0, extra: 0, pendingRepairs: 0, staleFiles: 0, steps: 3 }).pass).toBe(false);
  });
});

describe('classifyImportedName', () => {
  it('is found when an edge to that name is stored', () => {
    expect(classifyImportedName({ importRow: { resolvedPath: 'src/a.ts' }, edgeStored: true })).toBe('found');
  });

  it('is not found when the import resolved to a file and no edge is stored', () => {
    expect(classifyImportedName({ importRow: { resolvedPath: 'src/a.ts' }, edgeStored: false })).toBe('not_found');
  });

  it('is a package or unresolved specifier when the import row has no path', () => {
    expect(classifyImportedName({ importRow: { resolvedPath: null }, edgeStored: false })).toBe('package_or_unresolved');
  });

  it('is without an import row when no import of the file lists the name', () => {
    expect(classifyImportedName({ importRow: null, edgeStored: false })).toBe('no_import_row');
  });

  // An edge found some other way (a same-file declaration) is still an edge.
  it('is found when an edge is stored although no import row lists the name', () => {
    expect(classifyImportedName({ importRow: null, edgeStored: true })).toBe('found');
  });
});

describe('parseArgs', () => {
  it('defaults to 100 commits of this repository', () => {
    const args = parseArgs([]);

    expect(args.commits).toBe(100);
    expect(args.repo).toBeNull();
    expect(args.name).toBe('mast');
    expect(args.out).toBeNull();
  });

  it('reads --out', () => {
    expect(parseArgs(['--out', 'somewhere/r.json']).out).toBe('somewhere/r.json');
  });

  it('refuses --out with no path after it', () => {
    expect(() => parseArgs(['--out'])).toThrow(/--out/);
  });

  it('reads --repo, --commits and --name', () => {
    const args = parseArgs(['--repo', '/tmp/x', '--commits', '20', '--name', 'n8n']);

    expect(args).toMatchObject({ repo: '/tmp/x', commits: 20, name: 'n8n' });
  });

  it('refuses a commit count that is not a positive whole number', () => {
    expect(() => parseArgs(['--commits', '0'])).toThrow(/--commits/);
    expect(() => parseArgs(['--commits', 'ten'])).toThrow(/--commits/);
  });

  it('refuses another repository without a name for its result file', () => {
    expect(() => parseArgs(['--repo', '/tmp/x'])).toThrow(/--name/);
  });

  it('refuses an argument it does not know', () => {
    expect(() => parseArgs(['--comits', '5'])).toThrow(/--comits/);
  });
});

describe('outPathOf', () => {
  it('defaults to the ignored out directory of the suite, named after the run', () => {
    const path = outPathOf({ out: null, name: 'n8n', cwd: '/anywhere' });

    expect(path).toBe(resolve(REPO_ROOT, 'eval-suite', 'out', 'replay-check-n8n.json'));
  });

  it('resolves --out against the directory the script was run from', () => {
    const path = outPathOf({ out: 'r/x.json', name: 'mast', cwd: '/tmp/work' });

    expect(path).toBe('/tmp/work/r/x.json');
  });

  // eval/results/ holds published results, and the T12 evidence is two files there
  // with this script's old default names. A suite run must not be able to replace them.
  it('refuses a path inside eval/results', () => {
    const inside = resolve(REPO_ROOT, 'eval', 'results', 'replay-check-mast.json');

    expect(() => outPathOf({ out: inside, name: 'mast', cwd: '/' })).toThrow(/eval\/results/);
  });

  it('refuses eval/results reached through a relative path', () => {
    const cwd = resolve(REPO_ROOT, 'eval-suite');

    expect(() => outPathOf({ out: '../eval/results/x.json', name: 'mast', cwd })).toThrow(/eval\/results/);
  });
});
