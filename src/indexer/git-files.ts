import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkoutOf } from '../store/worktree.js';
import { UserError } from '../user-error.js';

/** Room for the paths of a very large repository; `execFile` stops at 1 MB otherwise. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

/**
 * A predicate over project-relative paths: whether git ignores the file (D068).
 *
 * Git is asked rather than `.gitignore` read. Which file is ignored also
 * depends on the rules of directories above and below, on `.git/info/exclude`
 * and the user's own excludes file, and on what is tracked: git does not ignore
 * a tracked file, whatever its rules say.
 *
 * @throws UserError when git cannot answer. Going on without an answer would
 * index the files the user asked to leave out.
 */
export async function gitIgnoredFilter(projectRoot: string): Promise<(relativePath: string) => boolean> {
  if (checkoutOf(projectRoot) === null) return () => false;
  let paths: readonly string[];
  try {
    paths = await git(projectRoot, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z');
  } catch (err) {
    throw new UserError(
      `respect_gitignore is on, and git could not say which files of ${projectRoot} are ignored: ${err instanceof Error ? err.message.trim() : String(err)}. ` +
        'Install git, or set respect_gitignore to false.',
    );
  }
  // A directory ends with a slash, and is named only when all of it is ignored.
  const ignored = new Set(paths);
  return (relativePath) => {
    if (ignored.has(relativePath)) return true;
    for (let end = relativePath.indexOf('/'); end !== -1; end = relativePath.indexOf('/', end + 1)) {
      if (ignored.has(relativePath.slice(0, end + 1))) return true;
    }
    return false;
  };
}

/** `H <mode> <hash> <stage>\t<path>`. Any other letter marks a file git was told not to look at, or one in conflict. */
const PLAIN_ENTRY = /^H \d+ ([0-9a-f]+) 0\t(.+)$/s;

/**
 * The blob hash of every tracked file git finds unmodified, by project-relative
 * path. Git compares file times and sizes with its own index and reads a file
 * only where those cannot tell, so this costs far less than hashing them all:
 * 1 s against 25 s for the 13,985 files of n8n on a busy disk.
 *
 * Empty when git cannot answer: the caller reads the files instead. A blob is
 * what git stored, which a content filter can make differ from the bytes on
 * disk, so the caller compares sizes too.
 */
export async function unmodifiedBlobs(projectRoot: string): Promise<ReadonlyMap<string, string>> {
  if (checkoutOf(projectRoot) === null) return new Map();
  try {
    // The entries first: a file staged in between is then listed with its old
    // hash, which no longer matches what is on disk by size or by stamp.
    const entries = await git(projectRoot, 'ls-files', '--stage', '-v', '-z');
    const modified = new Set(await git(projectRoot, 'diff-files', '--name-only', '--relative', '-z'));
    const blobs = new Map<string, string>();
    for (const entry of entries) {
      const [, hash, path] = PLAIN_ENTRY.exec(entry) ?? [];
      if (hash !== undefined && path !== undefined && !modified.has(path)) blobs.set(path, hash);
    }
    return blobs;
  } catch {
    return new Map();
  }
}

/** Runs git and returns its NUL-separated output. */
async function git(cwd: string, ...args: readonly string[]): Promise<readonly string[]> {
  const settings = [
    // Starts a watching process for each checkout it is on for.
    'core.fsmonitor=false',
    // The strictest comparison of a file with git's index, whatever the user has set.
    'core.checkStat=default',
    'core.trustctime=true',
  ];
  const { stdout } = await promisify(execFile)('git', [...settings.flatMap((setting) => ['-c', setting]), ...args], {
    cwd,
    env: withoutGitOverrides(process.env),
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  return stdout.split('\0').filter((line) => line !== '');
}

/** A git hook runs with variables that name its own repository, which may be another one. */
export function withoutGitOverrides(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(name)),
  );
}
