import { copyFileSync, constants, existsSync, linkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { resolveConfig, type ResolvedConfig } from './config.js';
import { readIndexStamp } from './index-stamp.js';
import { isStateDirOutsideWorktree, mainCheckoutPathOf } from './worktree.js';
import { ensureStateDir, replaceJsonFile } from './state-dir.js';

/** What a file's rows depend on besides its bytes. A copy made under another value would keep the old rows. */
const ROWS_DEPEND_ON = ['chunk_split_threshold', 'context_lines', 'markdown_heading_depth'] as const;

/** How long to wait for a writer of the main checkout's index before indexing in full instead. */
const MAIN_WRITER_WAIT_MS = 5_000;

/**
 * Gives a linked worktree that has no index a copy of the main checkout's
 * (ADR 024, T-7). Returns whether it did.
 *
 * The copy describes the main checkout's files. What makes it this worktree's
 * is the incremental run that has to follow: with no manifest here, it compares
 * the content of every file with the hash stored for it, and parses the ones
 * that differ. A checkout with nothing to copy, or an index this version or
 * this configuration would not have made, is left for a full run.
 */
export function seedFromMainCheckout(config: ResolvedConfig): boolean {
  const target = join(config.resolved_state_dir, 'graph.db');
  if (existsSync(target) || isStateDirOutsideWorktree(config)) return false;
  const mainProject = mainCheckoutPathOf(config.resolved_project_root);
  if (mainProject === null || !existsSync(mainProject)) return false;

  const mainConfig = resolveConfig({ projectRoot: mainProject });
  if (mainConfig.resolved_state_dir === config.resolved_state_dir) return false;
  if (ROWS_DEPEND_ON.some((key) => mainConfig[key] !== config[key])) return false;
  const stamp = readIndexStamp(mainConfig.resolved_state_dir);
  const source = join(mainConfig.resolved_state_dir, 'graph.db');
  if (stamp.kind !== 'current' || !existsSync(source)) return false;

  ensureStateDir(config.resolved_state_dir);
  const copy = join(config.resolved_state_dir, `graph.seed-${String(process.pid)}.db`);
  try {
    if (!copyDatabase(source, copy)) return false;
    // Before the rows are, so nothing can read them as this worktree's own
    // (D329): reads refuse this stamp until a run has written the next one.
    replaceJsonFile(join(config.resolved_state_dir, 'index.json'), { ...stamp.meta, awaiting_first_run: true });
    // What the copied links were made with, which this branch may have changed. One left
    // here by an earlier index would describe other links.
    const settings = join(config.resolved_state_dir, 'import_settings.json');
    rmSync(settings, { force: true });
    const theirs = join(mainConfig.resolved_state_dir, 'import_settings.json');
    if (existsSync(theirs)) copyFileSync(theirs, settings);
    // `link` fails where `rename` would replace: another server starting here
    // may have made an index since, and have it open.
    linkSync(copy, target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${copy}${suffix}`, { force: true });
  }
  return true;
}

/** Copies the database at `source`, or returns false when a writer kept it busy. */
function copyDatabase(source: string, copy: string): boolean {
  const from = new Sqlite(source, { fileMustExist: true, timeout: MAIN_WRITER_WAIT_MS });
  try {
    // Holding the write lock, not to write: nobody can commit, and a checkpoint
    // follows a commit, so the file and its log stay a matching pair.
    from.exec('BEGIN IMMEDIATE');
    // A clone where the file system has them (APFS, Btrfs): no bytes are copied.
    //
    // Never `-shm` as well. Closing a handle on a file drops this process's
    // POSIX locks on it, and the server may have this index open. Without the
    // lock on `graph.db` the log is still safe; without the one on `-shm` too,
    // the next process to close the index deletes the log, and what this one
    // writes afterwards is lost while it reports success (ADR 024, X-18).
    copyFileSync(source, copy, constants.COPYFILE_FICLONE);
    if (existsSync(`${source}-wal`)) copyFileSync(`${source}-wal`, `${copy}-wal`, constants.COPYFILE_FICLONE);
    from.exec('ROLLBACK');
  } catch (err) {
    if (String((err as { code?: unknown }).code).startsWith('SQLITE_BUSY')) return false;
    throw err;
  } finally {
    from.close();
  }
  const own = new Sqlite(copy);
  try {
    own.exec('DELETE FROM metrics');
    // Into the one file, which is all that is linked into place.
    own.pragma('journal_mode = DELETE');
  } finally {
    own.close();
  }
  return true;
}
