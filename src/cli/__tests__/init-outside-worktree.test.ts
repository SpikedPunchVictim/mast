// D291. `mast init` prepared the state directory and printed "Initialised"
// before `runIndex` reached the D279 guard, so from a linked worktree it wrote
// `config.json` and the lock marker into another checkout — and `--no-index`,
// which never reaches `runIndex` at all, exited 0 having done it. The guard
// belongs in the command, ahead of its first write.
//
// Measured before the fix, on a scratch main checkout and worktree:
//   `mast init <wt> --state-dir <main>/.mast`   exit 1, config.json written
//   `mast init <wt> --state-dir <main>/.mast --no-index`
//                                               exit 0, config.json written

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerInitCommand } from '../init.js';
import { StateDirOutsideWorktreeError } from '../../store/worktree.js';

let dir: string | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/**
 * The layouts git writes for a main checkout at `<dir>/main` and a linked
 * worktree at `<dir>/wt`, with the main checkout's state directory as the
 * outside target — the shared `mast.config.json` shape D279 measured.
 */
function mainAndWorktree(): { worktreeRoot: string; outside: string } {
  dir = mkdtempSync(join(tmpdir(), 'mast-init-worktree-'));
  const mainRoot = join(dir, 'main');
  mkdirSync(join(mainRoot, '.git'), { recursive: true });
  writeFileSync(join(mainRoot, 'shared.ts'), 'export const shared = 1;\n');

  const gitdir = join(mainRoot, '.git', 'worktrees', 'wt');
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(join(gitdir, 'commondir'), '../..\n');

  const worktreeRoot = join(dir, 'wt');
  mkdirSync(worktreeRoot, { recursive: true });
  writeFileSync(join(worktreeRoot, '.git'), `gitdir: ${gitdir}\n`);

  return { worktreeRoot, outside: join(mainRoot, '.mast') };
}

async function runInit(
  args: readonly string[],
): Promise<{ outcome: Promise<unknown>; printed: string[] }> {
  const printed: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
    printed.push(String(chunk));
    return true;
  });
  const program = new Command().exitOverride();
  registerInitCommand(program);
  return { outcome: program.parseAsync(['node', 'mast', 'init', ...args]), printed };
}

describe.each([
  ['an index run', [] as const],
  ['--no-index, which never reaches runIndex', ['--no-index'] as const],
])('mast init from a worktree with an outside state directory, on %s (D291)', (_label, extra) => {
  it('is refused before anything is written', async () => {
    const { worktreeRoot, outside } = mainAndWorktree();
    const { outcome } = await runInit([worktreeRoot, '--state-dir', outside, ...extra]);

    await expect(outcome).rejects.toBeInstanceOf(StateDirOutsideWorktreeError);
    expect(existsSync(outside)).toBe(false);
  });

  it('never prints the Initialised line for a directory it did not prepare', async () => {
    const { worktreeRoot, outside } = mainAndWorktree();
    const { outcome, printed } = await runInit([worktreeRoot, '--state-dir', outside, ...extra]);

    await outcome.catch(() => undefined);

    expect(printed.join('')).not.toContain('Initialised');
  });
});

describe("mast init from a worktree with its own state directory (D291)", () => {
  it('still initialises and reports where it wrote', async () => {
    const { worktreeRoot } = mainAndWorktree();
    const own = join(worktreeRoot, '.mast');

    const { outcome, printed } = await runInit([worktreeRoot, '--no-index']);
    await outcome;

    expect(existsSync(join(own, 'config.json'))).toBe(true);
    expect(printed.join('')).toContain(`Initialised ${own}`);
  });
});
