// D279. A linked worktree writes only its own index. A state directory outside it
// — from `--state-dir`, `MAST_STATE_DIR`, or a committed `mast.config.json` shared
// by every worktree — points its writes at another checkout's index.
//
// Measured before the guard, on a scratch repository, from the worktree:
//   `mast index . --state-dir <main>/.mast`
//   files: 3 indexed, 0 skipped  chunks: +3 -2      exit 0
// The main checkout was left holding the worktree's file set, and its own
// `mast_search` then answered `[]` over `src/wip.ts`, which was on disk and
// indexed, carrying no `index_empty` and no `unindexed_files` to say so — this
// package's severity zero. `freshnessCause`'s `root_mismatch` could not see it:
// its predicate is counted content, and a worktree shares almost every file with
// its main checkout, so most paths match.

import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { StateDirOutsideWorktreeError } from '../../store/worktree.js';
import { openDatabase } from '../../graph/db.js';
import { runIndex } from '../index.js';

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/**
 * A main checkout at `<dir>/main` holding `src/wip.ts`, and a linked worktree at
 * `<dir>/wt` that does not have it — the shape a real `git worktree add` produces,
 * and the shape in which the two trees disagree about one file.
 */
function mainAndWorktree(): { main: ResolvedConfig; worktree: ResolvedConfig; outside: string } {
  dir = mkdtempSync(join(tmpdir(), 'mast-worktree-state-'));
  const mainRoot = join(dir, 'main');
  mkdirSync(join(mainRoot, 'src'), { recursive: true });
  mkdirSync(join(mainRoot, '.git'), { recursive: true });
  writeFileSync(join(mainRoot, 'src', 'shared.ts'), 'export function shared(): number { return 1; }\n');
  writeFileSync(join(mainRoot, 'src', 'wip.ts'), 'export function workInProgress(): number { return 9; }\n');

  const gitdir = join(mainRoot, '.git', 'worktrees', 'wt');
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(join(gitdir, 'commondir'), '../..\n');
  const wtRoot = join(dir, 'wt');
  mkdirSync(join(wtRoot, 'src'), { recursive: true });
  writeFileSync(join(wtRoot, '.git'), `gitdir: ${gitdir}\n`);
  writeFileSync(join(wtRoot, 'src', 'shared.ts'), 'export function shared(): number { return 1; }\n');

  const main = resolveConfig({ projectRoot: mainRoot });
  const outside = main.resolved_state_dir;
  return { main, worktree: resolveConfig({ projectRoot: wtRoot, stateDirOverride: outside }), outside };
}

async function fileCountOf(stateDir: string): Promise<number> {
  const db = openDatabase(stateDir);
  try {
    const rows = await db.selectFrom('files').select('path').execute();
    return rows.length;
  } finally {
    await db.destroy();
  }
}

describe('an index run from a worktree whose state directory is outside it', () => {
  it('is refused, naming the worktree and where the directory came from', async () => {
    const { worktree } = mainAndWorktree();

    const run = runIndex(worktree, { incremental: true });

    await expect(run).rejects.toBeInstanceOf(StateDirOutsideWorktreeError);
    await expect(run).rejects.toThrow(/--state-dir/);
  });

  it("leaves the other checkout's index exactly as it was", async () => {
    const { main, worktree, outside } = mainAndWorktree();
    await runIndex(main, { incremental: false });
    const before = await fileCountOf(outside);

    await runIndex(worktree, { incremental: true }).catch(() => undefined);

    // The main checkout's own index, still describing the main checkout.
    expect(await fileCountOf(outside)).toBe(before);
    const db = openDatabase(outside);
    try {
      const paths = (await db.selectFrom('files').select('path').execute()).map((r) => r.path).sort();
      expect(paths).toEqual(['src/shared.ts', 'src/wip.ts']);
    } finally {
      await db.destroy();
    }
  });

  it("still writes the worktree's own index", async () => {
    const { worktree } = mainAndWorktree();
    const own = resolveConfig({ projectRoot: worktree.resolved_project_root });

    await runIndex(own, { incremental: false });

    expect(await fileCountOf(own.resolved_state_dir)).toBe(1);
  });
});

describe('the refresh a read triggers', () => {
  it('does not write into the other checkout, and the read still answers', async () => {
    const { main, worktree, outside } = mainAndWorktree();
    await runIndex(main, { incremental: false });
    const db = openDatabase(outside);
    try {
      // Make the worktree's copy of the file newer than the row, so the JIT path
      // would refresh it — through `populateFile`, which does not pass `runIndex`.
      const stored = await db.selectFrom('files').select(['mtime']).where('path', '=', 'src/shared.ts').executeTakeFirstOrThrow();
      const future = new Date(Date.now() + 60_000);
      utimesSync(join(worktree.resolved_project_root, 'src', 'shared.ts'), future, future);

      const { checkAndRefreshIfStale } = await import('../../mcp/staleness.js');
      const result = await checkAndRefreshIfStale(db, worktree, 'src/shared.ts', stored.mtime);

      expect(result.refreshed).toBe(false);
      const after = await db.selectFrom('files').select(['mtime']).where('path', '=', 'src/shared.ts').executeTakeFirstOrThrow();
      expect(after.mtime).toBe(stored.mtime);
    } finally {
      await db.destroy();
    }
  });
});
