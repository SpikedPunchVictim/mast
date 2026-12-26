import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffDumps, verdictOf, classifyImportedName, parseArgs, outPathOf, linesOf, realTablesOf, unclassifiedTables, DUMPED_TABLES, TABLES_WITHOUT_LINES } from '../replay-check.mjs';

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
    files: [{ p: 'a.ts', l: 'typescript', w: '1.4.0' }],
    edges: [{ t: 'POTENTIAL_CALL', r: 'import', fp: 'a.ts', fn: 'f', fl: 1, tp: 'b.ts', tn: 'g', tl: 2, cl: 3, cx: 'g()', oo: null }],
    stars: [{ f: 'a.ts', t: 'b.ts' }],
    imports: [{ f: 'a.ts', m: './b', s: '["g"]', x: 0, p: 'b.ts', a: '{"h":"g"}' }],
    symbols: [{ k: 'function', p: 'b.ts', n: 'g', l: 2, x: 1, d: 'dh', b: 'bh', fd: null, st: null, dx: 0 }],
    reexportAliases: [{ f: 'a.ts', e: 'h', s: 'g' }],
    unresolvedStars: [{ f: 'a.ts', m: './gone' }],
    chunks: [{ f: 'b.ts', id: 'cid', sl: 2, el: 4, t: 'function', n: 'g', pn: null, x: 1, lg: 'typescript', c: 'function g() {}' }],
    chunkFts: [{ f: 'b.ts', c: 'cid', n: 'g', t: 'function g() {}' }],
    identifierFts: [{ f: 'b.ts', c: 'cid', i: 'g b.ts' }],
    memberTypes: [{ f: 'a.ts', o: 'Box', m: 'open', st: 0, c: 1, aw: 0, se: 0, tf: 'b.ts', tn: 'T', tl: 7, arg: null, ta: null, p: 0 }],
    constantTypes: [{ f: 'a.ts', n: 'k', ty: 'b.ts:T@7' }],
    madeConstants: [{ f: 'a.ts', n: 'k', x: 1, mf: 'b.ts', mn: 'make', ml: 3, tf: 'b.ts', tn: 'T', tl: 7 }],
    boundConstants: [{ f: 'a.ts', n: 'k', x: 0, m: 'run', tf: 'b.ts', tn: 'T', tl: 7 }],
    moduleAugmentations: [{ f: 'a.ts', m: './b', n: 'T' }],
    chainReads: [{ f: 'a.ts', tf: 'b.ts', tn: 'T', tl: 7 }],
    fileFaces: [{ f: 'a.ts', x: '0123456789ab' }],
  };
  // One changed column per case: the lines must differ, or the replay cannot see it (D134).
  // Every column of every dumped table is here but the ids, `chunks.file_mtime`, and
  // `files.mtime` with the four `files` FTS bounds — the last two because two indexes of one
  // tree measured differently on them (D134).
  const changes = [
    ['the language of a file', 'files', { l: 'markdown' }],
    ['the version that wrote a file', 'files', { w: '0.5.0' }],
    ['the line of a call', 'edges', { cl: 9 }],
    ['the context of a call', 'edges', { cx: 'other' }],
    ['whether an edge is one of several', 'edges', { oo: 1 }],
    ['an import alias', 'imports', { a: null }],
    ['the name an import is exported as', 'imports', { ea: '["ns"]' }],
    ['a symbol export flag', 'symbols', { x: 0 }],
    ['a symbol line', 'symbols', { l: 5 }],
    ['a symbol declaration hash', 'symbols', { d: 'other' }],
    ['a symbol body hash', 'symbols', { b: 'other' }],
    ['a symbol field list', 'symbols', { fd: 'x: number' }],
    ['a symbol static flag', 'symbols', { st: 1 }],
    ['a symbol default-export flag', 'symbols', { dx: 1 }],
    ['the source of a re-export alias', 'reexportAliases', { s: 'k' }],
    ['the module of an unresolved star', 'unresolvedStars', { m: './other' }],
    ['a chunk export flag', 'chunks', { x: 0 }],
    ['the text of a chunk', 'chunks', { c: 'function g() { return 1; }' }],
    ['the end of a chunk', 'chunks', { el: 5 }],
    ['a chunk id', 'chunks', { id: 'other' }],
    ['a chunk language', 'chunks', { lg: 'javascript' }],
    ['the symbol a chunk belongs to', 'chunks', { n: 'h' }],
    ['the symbol name of an FTS row', 'chunkFts', { n: 'h' }],
    ['the text an FTS row indexes', 'chunkFts', { t: 'function h() {}' }],
    ['an identifier index row', 'identifierFts', { i: 'g h' }],
    ['the member a stored type is for', 'memberTypes', { m: 'close' }],
    ['whether a stored member type was awaited', 'memberTypes', { aw: 1 }],
    ['a stored member type argument', 'memberTypes', { ta: 1 }],
    ['a constant type', 'constantTypes', { ty: 'b.ts:U@7' }],
    // A row whose type was deleted is a row all the same, and reads as itself.
    ['a constant type that has gone', 'constantTypes', { ty: '(a type that is gone)' }],
    ['what makes a constant', 'madeConstants', { mn: 'build' }],
    ['whether a made constant is exported', 'madeConstants', { x: 0 }],
    ['the member a constant is bound to', 'boundConstants', { m: 'stop' }],
    ['an augmented module', 'moduleAugmentations', { m: './c' }],
    ['the type an augmentation names', 'moduleAugmentations', { n: 'U' }],
    ['a chain read', 'chainReads', { tn: 'U' }],
    ['what a file shows others', 'fileFaces', { x: 'ba9876543210' }],
  ];

  it('gives one line per row', () => {
    expect(linesOf(tables)).toHaveLength(17);
  });

  it.each(changes)('gives another line when %s changes', (_what, table, change) => {
    const changed = { ...tables, [table]: [{ ...tables[table][0], ...change }] };

    expect(diffDumps(linesOf(changed), linesOf(tables)).missing).toHaveLength(1);
  });
});

describe('verdictOf', () => {
  const clean = { missing: 0, extra: 0, pendingRepairs: 0, staleFiles: 0, steps: 3, runsThatWroteAFile: 3, unclassifiedTables: [] };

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

  // A schema table the dump neither reads nor names is a row nothing compared, which is
  // the fault D229 found in the prose and the fix makes executable.
  it('fails and names the tables of the schema the dump does not classify', () => {
    const verdict = verdictOf({ ...clean, unclassifiedTables: ['module_augmentations', 'metrics'] });

    expect(verdict.pass).toBe(false);
    expect(verdict.reasons).toEqual(['2 table(s) of the schema the dump does not classify: module_augmentations, metrics']);
  });

  it('fails rather than passing when whether the dump classifies every table is absent', () => {
    expect(verdictOf({ missing: 0, extra: 0, pendingRepairs: 0, staleFiles: 0, steps: 3, runsThatWroteAFile: 3 }).pass).toBe(false);
  });
});

describe('realTablesOf', () => {
  // What `sqlite_master` holds for an index built by the shipped schema: the tables, the
  // two FTS5 virtual tables, and the five shadow tables FTS5 makes for each of them.
  const master = [
    { name: 'files', sql: 'CREATE TABLE files (id INTEGER PRIMARY KEY)' },
    { name: 'chunks', sql: 'CREATE TABLE chunks (chunk_id TEXT PRIMARY KEY)' },
    { name: 'chunk_fts', sql: "CREATE VIRTUAL TABLE chunk_fts USING fts5(content)" },
    { name: 'chunk_fts_data', sql: "CREATE TABLE 'chunk_fts_data'(id INTEGER PRIMARY KEY, block BLOB)" },
    { name: 'chunk_fts_idx', sql: "CREATE TABLE 'chunk_fts_idx'(segid, term, pgno)" },
    { name: 'chunk_fts_config', sql: "CREATE TABLE 'chunk_fts_config'(k PRIMARY KEY, v) WITHOUT ROWID" },
    { name: 'identifier_fts', sql: 'CREATE VIRTUAL TABLE identifier_fts USING fts5(identifiers)' },
    { name: 'identifier_fts_data', sql: "CREATE TABLE 'identifier_fts_data'(id INTEGER PRIMARY KEY, block BLOB)" },
    { name: 'sqlite_sequence', sql: 'CREATE TABLE sqlite_sequence(name,seq)' },
  ];

  it("keeps the tables and the virtual tables, and drops their shadow tables and sqlite_sequence", () => {
    expect(realTablesOf(master)).toEqual(['chunk_fts', 'chunks', 'files', 'identifier_fts']);
  });

  // D294. The filter removed every virtual table before `unclassifiedTables` could see
  // it, so an FTS index added later was in neither list and the D229 guard passed.
  it('names a virtual table the lists do not classify, so the guard can fail over it (D294)', () => {
    const withNewFts = [
      ...master,
      { name: 'symbol_fts', sql: 'CREATE VIRTUAL TABLE symbol_fts USING fts5(name)' },
      { name: 'symbol_fts_data', sql: "CREATE TABLE 'symbol_fts_data'(id INTEGER PRIMARY KEY, block BLOB)" },
    ];

    expect(realTablesOf(withNewFts)).toContain('symbol_fts');
    expect(unclassifiedTables(realTablesOf(withNewFts))).toEqual(['symbol_fts']);
  });

  it('is empty for an empty schema, rather than naming something that is not there', () => {
    expect(realTablesOf([])).toEqual([]);
  });
});

// D229: the dump was described as "every row of an index a tool reads" while seven tables
// the tools read were not in it, and nothing listed what it did read. The claim is now two
// named lists and a check that the schema has not grown past them.
describe('unclassifiedTables', () => {
  it('is empty when every table of the schema is dumped or named as one without lines', () => {
    expect(unclassifiedTables([...DUMPED_TABLES, ...Object.keys(TABLES_WITHOUT_LINES)])).toEqual([]);
  });

  it('names a table that is in neither list', () => {
    expect(unclassifiedTables(['files', 'a_table_added_later', 'metrics'])).toEqual(['a_table_added_later']);
  });

  it('names them in order, so the message does not depend on the schema\'s', () => {
    expect(unclassifiedTables(['zebra', 'ant'])).toEqual(['ant', 'zebra']);
  });

  it('has no table in both lists, which would let a dumped table be read as one left out', () => {
    expect(DUMPED_TABLES.filter((t) => t in TABLES_WITHOUT_LINES)).toEqual([]);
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
