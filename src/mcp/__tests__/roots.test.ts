import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { indexFull, makeProject, editFile, writeFiles } from '../../indexer/__tests__/graph-fixture.js';
import { resolveConfig } from '../../store/config.js';
import { createCaptureServer, type CapturedTool } from '../capture-server.js';
import { openServedRoot } from '../root-index.js';
import { READS_NO_LINKS, registerRoutedTools } from '../root-routing.js';
import { configForRoot } from '../roots.js';
import { createServedRoots, type ServedRoot, type ServedRoots } from '../served-roots.js';
import { createTurns } from '../turns.js';
import { SeededIndexError } from '../../store/index-stamp.js';

const FILES = {
  'src/a.ts': 'export function target(): number { return 1; }\n',
  'src/b.ts': "import { target } from './a.js';\nexport function callsIt(): number { return target(); }\n",
};

function git(cwd: string, ...args: readonly string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'ignore' });
}

describe('one server for every worktree of a repository', () => {
  let main: string;
  let worktree: string;
  let home: ServedRoot;
  let others: ServedRoots;
  let tools: ReadonlyMap<string, CapturedTool>;

  beforeEach(async () => {
    main = makeProject('roots');
    writeFiles(main, { ...FILES, '.gitignore': '.mast/\n' });
    git(main, 'init', '-q');
    git(main, 'add', '.');
    git(main, 'commit', '-qm', 'one');
    worktree = `${main}-wt`;
    git(main, 'worktree', 'add', '-q', worktree, '-b', 'other');
    await indexFull(main);

    const homeConfig = resolveConfig({ projectRoot: main });
    const turns = createTurns();
    home = await openServedRoot(homeConfig, turns);
    others = createServedRoots((config) => openServedRoot(config, turns));
    const routed = createCaptureServer();
    const server: McpServer = routed.server;
    registerRoutedTools(server, { home, homeConfig, others, turns: createTurns(), readSettings: () => resolveConfig({ projectRoot: main }) });
    tools = routed.tools;
  });

  afterEach(async () => {
    await others.closeAll();
    await home.close();
    rmSync(worktree, { recursive: true, force: true });
    rmSync(main, { recursive: true, force: true });
  });

  async function ask(tool: string, args: Record<string, string>): Promise<string> {
    const found = tools.get(tool);
    if (found === undefined) throw new Error(`no ${tool}`);
    return (await found.handler(args)).content.map((block) => block.text).join('\n');
  }

  it('shows an edit in a worktree to a question about that worktree, on the next call, and to no other', async () => {
    await ask('mast_search', { query: 'target', root: worktree });
    editFile(worktree, 'src/a.ts', 'export function target(): number { return 1; }\nexport function onlyInWorktree(): void {}\n');

    expect(await ask('mast_search', { query: 'onlyInWorktree', root: worktree })).toContain('src/a.ts');
    expect(await ask('mast_search', { query: 'onlyInWorktree' })).not.toContain('src/a.ts');
  });

  it('shows a caller added in the main checkout to a question about it, and not to one about the worktree', async () => {
    writeFiles(main, { 'src/c.ts': "import { target } from './a.js';\nexport function newCaller(): number { return target(); }\n" });

    expect(await ask('mast_callers', { symbol: 'target' })).toContain('newCaller');
    const inWorktree = await ask('mast_callers', { symbol: 'target', root: worktree });
    expect(inWorktree).toContain('callsIt');
    expect(inWorktree).not.toContain('newCaller');
  });

  it('forgets a caller whose file a worktree deleted', async () => {
    await ask('mast_callers', { symbol: 'target', root: worktree });
    rmSync(join(worktree, 'src/b.ts'));

    expect(await ask('mast_callers', { symbol: 'target', root: worktree })).not.toContain('callsIt');
    expect(await ask('mast_callers', { symbol: 'target' })).toContain('callsIt');
  });

  it('reports the checkout it answered for', async () => {
    expect(await ask('mast_status', { root: worktree })).toContain(JSON.stringify(resolveConfig({ projectRoot: realpathSync(worktree) }).resolved_state_dir));
  });

  /** A connection goes on reading an index that is gone from disk, and nothing in the answer would say so (D350). */
  it.each(['the main checkout', 'a worktree'])('stops answering from an index that was deleted, in %s', async (which) => {
    const root = which === 'a worktree' ? worktree : main;
    await ask('mast_callers', { symbol: 'target', root });
    rmSync(join(root, '.mast'), { recursive: true });
    writeFiles(root, { 'src/c.ts': "import { target } from './a.js';\nexport function newCaller(): number { return target(); }\n" });

    expect(await ask('mast_callers', { symbol: 'target', root })).toContain('newCaller');
  });

  describe.each(['the main checkout', 'a worktree'])('a mast.config.json edited while the server runs, in %s (D374)', (which) => {
    const root = (): string => (which === 'a worktree' ? worktree : main);
    const callers = (): Promise<string> => ask('mast_callers', { symbol: 'target', ...(which === 'a worktree' ? { root: worktree } : {}) });
    const configure = (settings: object): void => { writeFiles(root(), { 'mast.config.json': JSON.stringify(settings) }); };

    it('leaves out what a new exclude pattern names, and takes it back when the pattern goes', async () => {
      expect(await callers()).toContain('callsIt');

      configure({ exclude_patterns: ['src/b.ts'] });
      expect(await callers()).not.toContain('callsIt');

      rmSync(join(root(), 'mast.config.json'));
      expect(await callers()).toContain('callsIt');
    });

    it('applies to mast_reindex', async () => {
      await callers();
      configure({ file_extensions: ['.ts', '.md'], exclude_patterns: ['src/b.ts'] });

      await ask('mast_reindex', which === 'a worktree' ? { root: worktree } : {});

      expect(await callers()).not.toContain('callsIt');
    });

    it('says which file is wrong while it cannot be read, and answers again once it can', async () => {
      await callers();
      writeFiles(root(), { 'mast.config.json': '{"exclude_patterns": [' });
      await expect(callers()).rejects.toThrow(/mast\.config\.json is not valid JSON/);

      configure({});
      expect(await callers()).toContain('callsIt');
    });
  });

  it('indexes nothing in a checkout it was asked to serve as it is', async () => {
    writeFiles(main, { 'src/c.ts': "import { target } from './a.js';\nexport function newCaller(): number { return target(); }\n" });
    const asItIs = await openServedRoot(resolveConfig({ projectRoot: main }), createTurns(), { servesAsIs: true });
    try {
      expect(await asItIs.beforeQuery()).toBe(true);
      const answer = await asItIs.tools.get('mast_callers')?.handler({ symbol: 'target' });

      expect(JSON.stringify(answer)).toContain('callsIt');
      expect(JSON.stringify(answer)).not.toContain('newCaller');
    } finally {
      await asItIs.close();
    }
  });

  it('links a worktree by its own tsconfig.json, not by the one its copied index was made with', async () => {
    const leadingTo = (dir: string): string => JSON.stringify({ compilerOptions: { paths: { '@app/*': [`./${dir}/*`] } } });
    writeFiles(main, {
      'tsconfig.json': leadingTo('old'),
      'old/m.ts': 'export function fromOld(): number { return 1; }\n',
      'new/m.ts': 'export function fromNew(): number { return 2; }\n',
      'src/use.ts': "import { fromNew } from '@app/m';\nexport function usesNew(): number { return fromNew(); }\n",
    });
    git(main, 'add', '.');
    git(main, 'commit', '-qm', 'two');
    await indexFull(main);
    const second = `${main}-wt2`;
    git(main, 'worktree', 'add', '-q', '--detach', second);
    try {
      writeFiles(second, { 'tsconfig.json': leadingTo('new') });

      const answer = JSON.parse((await ask('mast_callers', { symbol: 'fromNew', root: second })).split('\n')[0] ?? '') as { verified_callers: readonly { caller_symbol: string }[] };

      expect(answer.verified_callers.map((caller) => caller.caller_symbol)).toEqual(['usesNew']);
    } finally {
      rmSync(second, { recursive: true, force: true });
    }
  });

  it('answers for a worktree made again at the same path', async () => {
    await ask('mast_callers', { symbol: 'target', root: worktree });
    git(main, 'worktree', 'remove', '--force', worktree);
    git(main, 'worktree', 'add', '-q', '--detach', worktree);
    writeFiles(worktree, { 'src/c.ts': "import { target } from './a.js';\nexport function newCaller(): number { return target(); }\n" });

    expect(await ask('mast_callers', { symbol: 'target', root: worktree })).toContain('newCaller');
  });

  it('takes a directory inside a checkout to mean that checkout', async () => {
    const homeConfig = resolveConfig({ projectRoot: main });

    expect(configForRoot(homeConfig, join(main, 'src'))).toBe(homeConfig);
    expect(configForRoot(homeConfig, join(worktree, 'src')).resolved_project_root).toBe(configForRoot(homeConfig, worktree).resolved_project_root);
  });

  it('refuses another repository, a directory in none, and a path that is not there', async () => {
    const foreign = makeProject('foreign');
    try {
      await expect(ask('mast_search', { query: 'target', root: foreign })).rejects.toThrow('not a checkout of the repository');
      git(foreign, 'init', '-q');
      await expect(ask('mast_search', { query: 'target', root: foreign })).rejects.toThrow('not a checkout of the repository');
      symlinkSync(foreign, join(main, 'link'));
      await expect(ask('mast_search', { query: 'target', root: join(main, 'link') })).rejects.toThrow('not a checkout of the repository');
      await expect(ask('mast_search', { query: 'target', root: join(foreign, 'gone') })).rejects.toThrow('does not exist');
    } finally {
      rmSync(foreign, { recursive: true, force: true });
    }
  });

  it('refuses a worktree whose index would be the main checkout\'s', () => {
    writeFiles(worktree, { 'mast.config.json': JSON.stringify({ state_dir: join(main, '.mast') }) });

    expect(() => configForRoot(resolveConfig({ projectRoot: main }), worktree)).toThrow('another checkout');
  });

  it('answers from an index not linked yet only with the tools that read no links', async () => {
    const stampPath = join(main, '.mast', 'index.json');
    writeFileSync(stampPath, JSON.stringify({ ...JSON.parse(readFileSync(stampPath, 'utf8')), awaiting_links: true }));
    const calls: Record<string, Record<string, string>> = {
      mast_search: { query: 'target' }, mast_exports: { file_path: 'src/a.ts' }, mast_project_skeleton: {},
      mast_signature: { symbol: 'target' }, mast_callers: { symbol: 'target' }, mast_dependencies: { file_path: 'src/a.ts' },
      mast_implementors: { interface_name: 'target' }, mast_rename_impact: { symbol: 'target' },
    };

    const answered: string[] = [];
    for (const [name, args] of Object.entries(calls)) {
      const handler = home.tools.get(name)?.handler;
      if (handler === undefined) throw new Error(`no ${name}`);
      await handler(args).then(() => answered.push(name), (err: unknown) => { expect(err).toBeInstanceOf(SeededIndexError); });
    }

    expect(answered.sort()).toEqual([...READS_NO_LINKS].sort());
  });
});
