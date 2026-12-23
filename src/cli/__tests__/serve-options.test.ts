// `mast serve` flag semantics.
//
// These pin a *default*, which is the part that has no other guard: nothing in
// the type system distinguishes "watch defaults on" from "watch defaults off",
// and commander's boolean-pair defaulting depends on the order the two options
// are declared in (`--no-watch` first makes the default true; `--watch` first
// leaves it undefined). A reordering during an unrelated edit would silently
// return the server to the opt-in behaviour these tests exist to replace.
import { describe, it, expect } from 'vitest';
import { Command } from 'commander';
import { refreshesOnQuery, type ServeOptions } from '../../mcp/server.js';
import { registerServeCommand } from '../serve.js';

/** Parse `mast serve <argv>` and return the ServeOptions the command would run. */
async function parseServe(argv: readonly string[], inWorktree = false): Promise<ServeOptions> {
  let captured: ServeOptions | null = null;
  const program = new Command();
  program.exitOverride();
  registerServeCommand(program, async (options) => { captured = options; }, () => inWorktree);

  await program.parseAsync(['node', 'mast', 'serve', ...argv]);

  if (captured === null) throw new Error('serve action did not run');
  return captured;
}

describe('mast serve — watch', () => {
  it('watches by default, so an index cannot silently fall behind an editing session', async () => {
    const options = await parseServe([]);

    expect(options.watch).toBe(true);
  });

  it('accepts --no-watch to opt out', async () => {
    const options = await parseServe(['--no-watch']);

    expect(options.watch).toBe(false);
  });

  it('still accepts an explicit --watch, which existing MCP client configs pass', async () => {
    const options = await parseServe(['--watch']);

    expect(options.watch).toBe(true);
  });
});

// M7: one watcher per repository, not one per worktree. `--watch` does not
// override it: the flag is documented as selecting the default, and a config
// committed with it is shared by every worktree of the repository.
describe('mast serve — watch in a linked worktree', () => {
  it('does not watch in a worktree by default', async () => {
    const options = await parseServe([], true);

    expect(options.watch).toBe(false);
  });

  it('does not watch in a worktree even when --watch is passed', async () => {
    const options = await parseServe(['--watch'], true);

    expect(options.watch).toBe(false);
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
    ['not where it watches', [], false, false],
    ['with --no-watch', ['--no-watch'], false, true],
    ['in a linked worktree', [], true, true],
    ['not with --no-watch --no-startup-reindex, which serve the index as it is', ['--no-watch', '--no-startup-reindex'], false, false],
  ] as const)('happens %s', async (_when, argv, inWorktree, expected) => {
    expect(refreshesOnQuery(await parseServe(argv, inWorktree))).toBe(expected);
  });
});
