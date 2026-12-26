import type { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { withoutGitOverrides } from '../indexer/git-files.js';
import { canonicalPath } from '../store/paths.js';
import { checkoutOf } from '../store/worktree.js';

const HOOK_NAMES = ['post-commit', 'post-checkout'] as const;

const BEGIN = '# >>> mast >>>';
const END = '# <<< mast <<<';

/**
 * What mast adds to a hook. It never fails, so it cannot stop the rest of a hook
 * that runs under `sh -e`. git runs these hooks from the top of the checkout they
 * fire in, which in a linked worktree is the worktree.
 */
const BLOCK = `${BEGIN}
# Brings the mast index up to date. Written by \`mast install-hooks\`.
mast_bin=mast
if [ -x node_modules/.bin/mast ]; then mast_bin=node_modules/.bin/mast; fi
if command -v "$mast_bin" >/dev/null 2>&1; then
  "$mast_bin" index "$(git rev-parse --show-toplevel)" --incremental || echo "mast: the index was not updated" >&2
else
  echo "mast: not installed here, so the index was not updated" >&2
fi
${END}
`;

/** The whole file `install-hooks` wrote before 1.0.0, over whatever was there. */
const BEFORE_1_0 = '#!/bin/sh\nmast index --incremental\n';

const SHELL_SHEBANG = /^#!.*\b(?:sh|bash|dash|zsh|ksh)\b/;

export interface InstallHooksIo {
  out(line: string): void;
  err(line: string): void;
}

type HookPlan =
  | { readonly kind: 'write'; readonly text: string; readonly status: 'installed' | 'added to the hook already there' | 'updated' }
  | { readonly kind: 'current' }
  | { readonly kind: 'refuse'; readonly why: string };

/** Installs mast's git hooks for the checkout at `root`. Returns the exit code: 1 when any was not installed. */
export function installHooks(root: string, io: InstallHooksIo): number {
  if (!existsSync(join(root, '.git'))) {
    io.err(`mast: ${root} is not the top directory of a git checkout`);
    return 1;
  }
  let hooksDir: string;
  try {
    hooksDir = hooksDirectoryOf(root);
  } catch (caught) {
    io.err(`mast: no hooks were installed: ${whyGitFailed(caught)}`);
    return 1;
  }
  if (!isInRepository(hooksDir, root)) {
    io.err(
      `mast: git takes this repository's hooks from ${hooksDir}, which is outside it and may serve other repositories. ` +
        `Nothing was written. To index from there, add this to its post-commit and post-checkout:\n\n${BLOCK}`,
    );
    return 1;
  }

  // Husky points git at a directory it generates and ignores, whose hooks run the
  // file of the same name one level up. Only that one is kept.
  const isHusky = basename(hooksDir) === '_' && basename(dirname(hooksDir)) === '.husky';
  const directory = isHusky ? dirname(hooksDir) : hooksDir;

  let exitCode = 0;
  for (const name of HOOK_NAMES) {
    const path = join(directory, name);
    const plan = planHook(path, isHusky);
    if (plan.kind === 'refuse') {
      io.err(`mast: ${path} ${plan.why}. It was left as it is. To index from it, make it run:\n\n${BLOCK}`);
      exitCode = 1;
    } else if (plan.kind === 'current') {
      io.out(`${path}: already up to date`);
    } else {
      mkdirSync(directory, { recursive: true });
      writeFileSync(path, plan.text, 'latin1');
      // git skips a hook that is not executable. Husky's are run by `sh`.
      if (!isHusky) chmodSync(path, 0o755);
      io.out(`${path}: ${plan.status}`);
    }
  }
  return exitCode;
}

/** Where git takes the hooks of the checkout at `root` from, `core.hooksPath` and worktrees included. */
function hooksDirectoryOf(root: string): string {
  const path = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
    cwd: root, encoding: 'utf-8', env: withoutGitOverrides(process.env), stdio: ['ignore', 'pipe', 'pipe'],
  });
  return resolve(root, path.replace(/\n$/, ''));
}

function whyGitFailed(caught: unknown): string {
  if (!(caught instanceof Error)) return String(caught);
  if ('code' in caught && caught.code === 'ENOENT') return 'git was not found. Install it, or put it on the PATH';
  // Git's own words, where it had any: what is wrong with the checkout, and often what to do.
  return 'stderr' in caught && typeof caught.stderr === 'string' && caught.stderr !== '' ? caught.stderr.trim() : caught.message;
}

function isInRepository(directory: string, root: string): boolean {
  const homes = [root, checkoutOf(root)?.commonDir ?? root];
  return homes.some((home) => {
    const rel = relative(canonicalPath(home), canonicalPath(directory));
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  });
}

function planHook(path: string, isHusky: boolean): HookPlan {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry === undefined) return { kind: 'write', text: isHusky ? BLOCK : `#!/bin/sh\n${BLOCK}`, status: 'installed' };
  if (entry.isSymbolicLink()) return { kind: 'refuse', why: 'is a link to another file' };

  // One character for each byte, so that a hook in any encoding comes back as it
  // was (D355). mast's own block is ASCII.
  const text = readFileSync(path, 'latin1');
  if (text === BEFORE_1_0) return { kind: 'write', text: `#!/bin/sh\n${BLOCK}`, status: 'updated' };
  // Making it executable would switch on a hook someone switched off.
  if (!isHusky && (statSync(path).mode & 0o111) === 0) return { kind: 'refuse', why: 'is not executable, so git does not run it' };

  const begin = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (begin !== -1 || end !== -1) {
    if (begin === -1 || end < begin) return { kind: 'refuse', why: "holds only half of mast's block" };
    const next = text.slice(0, begin) + BLOCK + text.slice(end + END.length).replace(/^\n/, '');
    return next === text ? { kind: 'current' } : { kind: 'write', text: next, status: 'updated' };
  }

  const firstLine = text.split('\n', 1)[0] ?? '';
  const hasShebang = firstLine.startsWith('#!');
  if (text.includes('\0') || (hasShebang && !SHELL_SHEBANG.test(firstLine))) return { kind: 'refuse', why: 'is not a shell script' };
  // First, not last: a hook may end in `exit` or `exec`, and nothing after that runs.
  const head = hasShebang ? `${firstLine}\n` : '';
  return { kind: 'write', text: head + BLOCK + text.slice(head.length), status: 'added to the hook already there' };
}

export function registerInstallHooksCommand(program: Command): void {
  program
    .command('install-hooks [path]')
    .description('Install git hooks that keep the index fresh after commits and checkouts, in every worktree')
    .action((projectPath: string | undefined) => {
      process.exitCode = installHooks(resolve(projectPath ?? process.cwd()), {
        out: (line) => { process.stdout.write(`${line}\n`); },
        err: (line) => { process.stderr.write(`${line}\n`); },
      });
    });
}
