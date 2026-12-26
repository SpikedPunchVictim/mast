import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * Makes sure the state directory exists, and that git ignores what is in it: the
 * index is large, belongs to one machine, and was one `git add -A` away from
 * being committed.
 *
 * The `.gitignore` goes only into a directory that is mast's own: one it makes
 * here, or one called `.mast`. `state_dir` can name a directory that holds other
 * things, and there it would hide them from git. One that is already there is
 * left as it is, so a team that wants the index tracked can empty it.
 */
export function ensureStateDir(stateDir: string): void {
  const isNew = mkdirSync(stateDir, { recursive: true }) !== undefined;
  if (!isNew && basename(stateDir) !== '.mast') return;
  try {
    writeFileSync(join(stateDir, '.gitignore'), '# Made by mast. Everything here can be rebuilt.\n*\n', { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}

/**
 * Writes `value` to the JSON file `path` in one step. Several processes share a state
 * directory: a plain write empties the file first, and a server starting at that moment
 * read nothing and ended with a stack trace (D356).
 */
export function replaceJsonFile(path: string, value: unknown): void {
  const next = `${path}.${String(process.pid)}`;
  writeFileSync(next, JSON.stringify(value, null, 2));
  renameSync(next, path);
}
