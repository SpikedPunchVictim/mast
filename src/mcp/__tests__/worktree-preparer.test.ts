import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { indexFull, makeProject, writeFiles } from '../../indexer/__tests__/graph-fixture.js';
import { resolveConfig } from '../../store/config.js';
import { openServedRoot } from '../root-index.js';
import { createServedRoots, type ServedRoots } from '../served-roots.js';
import { createTurns, type Turns } from '../turns.js';
import { createWorktreePreparer, RECENT_USE_MS } from '../worktree-preparer.js';

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' });
};

describe('preparing worktrees before a question about them', () => {
  let main: string;
  let turns: Turns;
  let others: ServedRoots;
  const worktrees: string[] = [];
  const warnings: string[] = [];

  beforeEach(() => {
    main = makeProject('prepare');
    writeFiles(main, { '.gitignore': '.mast/\n', 'src/a.ts': 'export function target(): number { return 1; }\n' });
    git(main, 'init', '-q');
    git(main, 'add', '-A');
    git(main, 'commit', '-qm', 'one');
    turns = createTurns();
    others = createServedRoots((config) => openServedRoot(config, turns));
  });

  afterEach(async () => {
    await others.closeAll();
    for (const dir of [...worktrees, main]) rmSync(dir, { recursive: true, force: true });
    worktrees.length = 0;
    warnings.length = 0;
  });

  const addWorktree = (name: string): string => {
    const path = `${main}-${name}`;
    git(main, 'worktree', 'add', '-q', path, '-b', name);
    worktrees.push(path);
    return path;
  };
  const preparer = (root = main): ReturnType<typeof createWorktreePreparer> =>
    createWorktreePreparer({ homeConfig: resolveConfig({ projectRoot: root }), others, turns, onWarn: (m) => warnings.push(m) });
  const stampOf = (root: string): Record<string, unknown> | null => {
    const path = join(root, '.mast', 'index.json');
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> : null;
  };

  it('gives a new worktree an index of its own, and holds none open', async () => {
    await indexFull(main);
    const worktree = addWorktree('wt');

    await preparer().look();

    expect(stampOf(worktree)).toMatchObject({ file_count: 1 });
    expect(stampOf(worktree)).not.toHaveProperty('awaiting_first_run');
    expect(stampOf(worktree)).not.toHaveProperty('awaiting_links');
    expect(others.openCount()).toBe(0);
    expect(warnings).toEqual([]);
  });

  it('finds a worktree made after the first look, and prepares each once', async () => {
    await indexFull(main);
    const first = addWorktree('first');
    const prepare = preparer();
    await prepare.look();
    const indexedAt = stampOf(first)?.['last_indexed'];
    writeFiles(first, { 'src/b.ts': 'export const later = 1;\n' });
    const second = addWorktree('second');

    await prepare.look();

    expect(stampOf(second)).not.toBeNull();
    expect(stampOf(first)?.['last_indexed']).toBe(indexedAt);
  });

  it('leaves alone a worktree not used lately', async () => {
    await indexFull(main);
    const worktree = addWorktree('old');
    const long = new Date(Date.now() - RECENT_USE_MS - 60_000);
    for (const name of ['HEAD', 'index', 'logs/HEAD']) utimesSync(join(main, '.git', 'worktrees', `${main.split('/').at(-1) ?? ''}-old`, name), long, long);

    await preparer().look();

    expect(stampOf(worktree)).toBeNull();
  });

  it('waits for the main checkout to be indexed, since a worktree would have to be indexed in full without it', async () => {
    const worktree = addWorktree('early');
    const prepare = preparer();

    await prepare.look();
    expect(existsSync(join(worktree, '.mast'))).toBe(false);

    await indexFull(main);
    await prepare.look();
    expect(stampOf(worktree)).not.toBeNull();
  });

  it('prepares none from a server started in a worktree, or each would prepare all', async () => {
    await indexFull(main);
    const [here, there] = [addWorktree('here'), addWorktree('there')];

    await preparer(here).look();

    expect(stampOf(there)).toBeNull();
  });

  it('prepares again one that was removed and made anew at the same path', async () => {
    await indexFull(main);
    const worktree = addWorktree('again');
    const prepare = preparer();
    await prepare.look();
    git(main, 'worktree', 'remove', '--force', worktree);
    git(main, 'worktree', 'add', '-q', worktree, 'again');

    await prepare.look();

    expect(stampOf(worktree)).not.toBeNull();
  });

  it('pauses while a question about another checkout is under way', async () => {
    await indexFull(main);
    const worktree = addWorktree('paused');
    let answer: () => void = () => {};
    const question = turns.awaited(() => new Promise<void>((resolve) => { answer = resolve; }));

    const prepared = others.visit(resolveConfig({ projectRoot: worktree }), (served) => served.prepare());
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    expect(stampOf(worktree)).toHaveProperty('awaiting_first_run');

    answer();
    await Promise.all([question, prepared]);
    expect(stampOf(worktree)).not.toHaveProperty('awaiting_first_run');
  });

  it('answers a question about the worktree it is preparing, rather than pausing for it', async () => {
    await indexFull(main);
    const worktree = addWorktree('asked');
    writeFiles(worktree, { 'src/b.ts': 'export const added = 1;\n' });
    const config = resolveConfig({ projectRoot: worktree });
    let upToDate = false;

    await others.visit(config, async (served) => {
      const prepared = served.prepare();
      upToDate = await others.use(config, (root) => root.beforeQuery());
      await prepared;
    });

    expect(upToDate).toBe(true);
    expect(others.openCount()).toBe(1);
  });

  it('starts no other worktree once it is stopped', async () => {
    await indexFull(main);
    const worktree = addWorktree('late');
    const prepare = preparer();

    await prepare.stop();
    await prepare.look();

    expect(stampOf(worktree)).toBeNull();
  });
});
