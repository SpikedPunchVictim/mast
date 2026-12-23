// `mast serve` flag semantics.
//
// These pin a *default*, which is the part that has no other guard: nothing in
// the type system distinguishes "watch defaults on" from "watch defaults off",
// and commander's boolean-pair defaulting depends on the order the two options
// are declared in (`--watch` first leaves it undefined, which is how serve
// tells "not said" from either answer; `--no-watch` first makes it true).
import { describe, it, expect } from 'vitest';
import { Command } from 'commander';
import { refreshesOnQuery, type ServeOptions } from '../../mcp/server.js';
import { registerServeCommand, type ProjectPlace } from '../serve.js';

/** Parse `mast serve <argv>` and return the ServeOptions the command would run. */
async function parseServe(argv: readonly string[], place: ProjectPlace = 'repository'): Promise<ServeOptions> {
  let captured: ServeOptions | null = null;
  const program = new Command();
  program.exitOverride();
  registerServeCommand(program, async (options) => { captured = options; }, () => place);

  await program.parseAsync(['node', 'mast', 'serve', ...argv]);

  if (captured === null) throw new Error('serve action did not run');
  return captured;
}

describe('mast serve — watch', () => {
  it.each([
    ['not in a git repository, where each question refreshes the index', [], 'repository', false],
    ['in a folder outside git', [], 'no-repository', true],
    ['in a repository with --watch', ['--watch'], 'repository', true],
    ['not outside git with --no-watch', ['--no-watch'], 'no-repository', false],
    ['not in a repository with --no-watch', ['--no-watch'], 'repository', false],
    // M7: a config committed with `--watch` is shared by every worktree of the
    // repository, and would start one watcher in each.
    ['not in a linked worktree', [], 'worktree', false],
    ['not in a linked worktree even with --watch', ['--watch'], 'worktree', false],
  ] as const)('watches %s', async (_when, argv, place, expected) => {
    expect((await parseServe(argv, place)).watch).toBe(expected);
  });
});

describe('mast serve — startup reindex', () => {
  it('reindexes at startup by default', async () => {
    const options = await parseServe([]);

    expect(options.noStartupReindex).toBe(false);
  });

  it('accepts --no-startup-reindex', async () => {
    const options = await parseServe(['--no-startup-reindex']);

    expect(options.noStartupReindex).toBe(true);
  });
});

describe('mast serve — bringing the index up to date at each question', () => {
  it.each([
    ['in a repository', [], 'repository', true],
    ['not where it watches', ['--watch'], 'repository', false],
    ['not in a folder outside git, which is watched', [], 'no-repository', false],
    ['with --no-watch', ['--no-watch'], 'no-repository', true],
    ['in a linked worktree', [], 'worktree', true],
    // Nothing else would bring the index up to date: only both flags ask for that.
    ['with --no-startup-reindex alone', ['--no-startup-reindex'], 'repository', true],
    ['with --no-startup-reindex alone in a linked worktree', ['--no-startup-reindex'], 'worktree', true],
    ['not with --no-watch --no-startup-reindex, which serve the index as it is', ['--no-watch', '--no-startup-reindex'], 'repository', false],
  ] as const)('happens %s', async (_when, argv, place, expected) => {
    expect(refreshesOnQuery(await parseServe(argv, place))).toBe(expected);
  });
});
