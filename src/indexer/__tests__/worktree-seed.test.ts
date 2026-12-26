import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QueryError, runQuery } from '../../cli/query.js';
import { extractFile } from '../../ast/extract.js';
import { openDatabase } from '../../graph/db.js';
import { bootstrapState } from '../../mcp/startup.js';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { assertIndexOfThisVersion, SeededIndexError } from '../../store/index-stamp.js';
import { seedFromMainCheckout } from '../../store/seed.js';
import { runIndex } from '../index.js';
import { dumpGraph, dumpSymbols, editFile, indexFull, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// T-7 of ADR 024: a new worktree starts from a copy of the main checkout's
// index, and its first run reads only what differs.
// ---------------------------------------------------------------------------

describe('a new linked worktree of an indexed checkout', () => {
  let main: string;
  let worktree: string;

  beforeEach(async () => {
    main = makeProject('seed-main');
    worktree = `${main}-wt`;
    writeFiles(main, {
      '.gitignore': '.mast/\n',
      'src/a.ts': 'export function fn(): number { return 1; }\n',
      'src/b.ts': `import { fn } from './a.js';\nexport function use(): void { fn(); }\n`,
      'src/c.ts': 'export const only = 1;\n',
    });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'first');
    await runIndex(configOf(main), { incremental: false });
    git('worktree', 'add', '-q', '--detach', worktree);
  });

  afterEach(() => {
    rmSync(main, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  });

  function git(...args: string[]): string {
    return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: main, encoding: 'utf-8', env: { PATH: process.env['PATH'] } }).trim();
  }

  function configOf(root: string): ResolvedConfig {
    return resolveConfig({ projectRoot: root });
  }

  /** Against a plain copy of the files: a worktree may not be indexed into another directory (D279). */
  async function expectWorktreeEqualsFullIndex(): Promise<void> {
    const copy = `${worktree}-copy`;
    try {
      cpSync(join(worktree, 'src'), join(copy, 'src'), { recursive: true });
      await indexFull(copy);
      expect(await dumpGraph(configOf(worktree), { withResolution: true })).toEqual(await dumpGraph(configOf(copy), { withResolution: true }));
      expect(await dumpSymbols(worktree)).toEqual(await dumpSymbols(copy));
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  }

  it('answers the first question asked from the command line', async () => {
    editFile(worktree, 'src/a.ts', 'export function onlyInTheWorktree(): number { return 1; }\n');
    const said: string[] = [];

    const answer = await runQuery('mast_search', JSON.stringify({ query: 'onlyInTheWorktree' }), { path: worktree, warn: (message) => said.push(message) });

    expect(answer).toContain('src/a.ts');
    expect(said).toEqual([expect.stringContaining('copied the index of the main checkout')]);
    await expectWorktreeEqualsFullIndex();
  });

  it('is told to index when the main checkout has nothing to copy', async () => {
    rmSync(join(main, '.mast'), { recursive: true, force: true });

    await expect(runQuery('mast_search', '{"query":"fn"}', { path: worktree })).rejects.toThrow(QueryError);

    expect(existsSync(join(worktree, '.mast'))).toBe(false);
  });

  it('can be removed without --force once it is indexed', async () => {
    writeFiles(main, { '.gitignore': '' });
    git('commit', '-qam', 'ignore nothing');
    git('-C', worktree, 'checkout', '-q', '--detach', git('rev-parse', 'HEAD'));
    await runIndex(configOf(worktree), { incremental: true });

    git('worktree', 'remove', worktree);

    expect(existsSync(worktree)).toBe(false);
  });

  /** Runs an incremental index of the worktree and returns the files it parsed. */
  async function parsedByFirstRun(): Promise<string[]> {
    const parsed: string[] = [];
    await runIndex(configOf(worktree), {
      incremental: true,
      extractFileFn: (...args) => {
        parsed.push(args[0].slice(args[0].indexOf('/src/') + 1));
        return extractFile(...args);
      },
    });
    return parsed;
  }

  it('gets no copy when the server was told not to index at startup', async () => {
    await bootstrapState(configOf(worktree), { seedWorktree: false });

    expect(existsSync(join(worktree, '.mast', 'graph.db'))).toBe(false);
  });

  it('parses nothing when no file differs', async () => {
    expect(await parsedByFirstRun()).toEqual([]);

    await expectWorktreeEqualsFullIndex();
  });

  it('parses what differs, and drops what is gone', async () => {
    writeFiles(worktree, { 'src/a.ts': 'export function fn(): string { return ""; }\n', 'src/d.ts': 'export const added = 1;\n' });
    rmSync(join(worktree, 'src/c.ts'));

    const parsed = await parsedByFirstRun();

    expect(parsed).toEqual(expect.arrayContaining(['src/a.ts', 'src/d.ts']));
    await expectWorktreeEqualsFullIndex();
  });

  it('takes nothing from an edit the main checkout has not committed', async () => {
    editFile(main, 'src/a.ts', 'export function changedInMain(): void {}\n');
    await runIndex(configOf(main), { incremental: true });

    await parsedByFirstRun();

    await expectWorktreeEqualsFullIndex();
  });

  it('is seeded when a server starts in it', async () => {
    await bootstrapState(configOf(worktree), { seedPath: '/nonexistent' });

    const db = openDatabase(configOf(worktree).resolved_state_dir);
    try {
      expect(await db.selectFrom('files').select('path').execute()).toHaveLength(3);
    } finally {
      await db.destroy();
    }
  });

  it('refuses to answer from the copy until a run has compared it with this worktree\'s files (D329)', async () => {
    const stateDir = configOf(worktree).resolved_state_dir;

    seedFromMainCheckout(configOf(worktree));

    expect(() => { assertIndexOfThisVersion(stateDir); }).toThrow(SeededIndexError);
    await parsedByFirstRun();
    expect(() => { assertIndexOfThisVersion(stateDir); }).not.toThrow();
  });

  it('leaves the main checkout\'s index as it was, and no file of its own behind', async () => {
    const mainState = configOf(main).resolved_state_dir;
    const before = readFileSync(join(mainState, 'index.json'), 'utf-8');

    seedFromMainCheckout(configOf(worktree));

    expect(readFileSync(join(mainState, 'index.json'), 'utf-8')).toBe(before);
    expect(readdirSync(configOf(worktree).resolved_state_dir).filter((name) => name.includes('seed'))).toEqual([]);
  });

  it('does not carry over the main checkout\'s usage metrics', async () => {
    const mainDb = openDatabase(configOf(main).resolved_state_dir);
    await mainDb.insertInto('metrics').values({ tool_name: 'mast_search', call_timestamp: 1, tokens_returned: 1, tokens_full_file_upper_bound: 1, duration_ms: 1, mode: null, session_id: 's', status: 'ok' }).execute();
    await mainDb.destroy();

    seedFromMainCheckout(configOf(worktree));

    const db = openDatabase(configOf(worktree).resolved_state_dir);
    try {
      expect(await db.selectFrom('metrics').selectAll().execute()).toEqual([]);
    } finally {
      await db.destroy();
    }
  });

  it('never replaces an index the worktree already has', async () => {
    await runIndex(configOf(worktree), { incremental: false });

    expect(seedFromMainCheckout(configOf(worktree))).toBe(false);
  });

  it.each([
    ['the main checkout has no index', () => { rmSync(configOf(main).resolved_state_dir, { recursive: true }); }],
    ['the main checkout splits chunks differently', () => { writeFiles(main, { 'mast.config.json': '{"chunk_split_threshold": 7}' }); }],
  ])('is indexed in full when %s', async (_why, arrange) => {
    arrange();

    expect(seedFromMainCheckout(configOf(worktree))).toBe(false);
    expect(existsSync(join(configOf(worktree).resolved_state_dir, 'graph.db'))).toBe(false);
  });

  it('does not seed the main checkout itself', async () => {
    rmSync(configOf(main).resolved_state_dir, { recursive: true });

    expect(seedFromMainCheckout(configOf(main))).toBe(false);
  });

  it('can be searched once its files are written, and asked about callers only once they are linked', async () => {
    const config = resolveConfig({ projectRoot: worktree });
    await seedFromMainCheckout(config);
    editFile(worktree, 'src/a.ts', 'export function fn(): number { return 2; }\n');
    const stateDir = config.resolved_state_dir;
    let checked = false;

    await runIndex(config, { incremental: true, onFilesWritten: () => {
      expect(() => { assertIndexOfThisVersion(stateDir, 'files'); }).not.toThrow();
      expect(() => { assertIndexOfThisVersion(stateDir); }).toThrow(SeededIndexError);
      checked = true;
    } });

    expect(checked).toBe(true);
    expect(() => { assertIndexOfThisVersion(stateDir); }).not.toThrow();
  });
});
