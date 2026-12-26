import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { extractFile } from '../ast/extract.js';
import { gitBlobHash } from '../store/file-stamp.js';
import { isRetryableBusySnapshot } from '../graph/busy.js';
import type { Db } from '../graph/db.js';
import { findClassesAtOrBelow, findConstantsBoundTo, listPendingEdgeRepairs, listUnannouncedFiles } from '../graph/importer-repair.js';
import { withBoundedWriteWait } from '../graph/populate.js';
import type { ResolvedConfig } from '../store/config.js';
import { withLock } from '../store/lock.js';
import { isStateDirOutsideWorktree } from '../store/worktree.js';
import { GaveWay, newEdgeRepairMemo, repairEdgesAfterWrites, type ReResolveRecords } from './edge-repair.js';
import { areWorthThreads, sharedExtractionPool } from './extraction-pool.js';
import { getImportResolver } from './import-resolver.js';
import { importSettingsKey } from './import-settings.js';
import type { KeptRecords } from './kept-records.js';

// ---------------------------------------------------------------------------
// The files on the waiting list (`edge_repair_pending`), outside an index run
// (ADR 024, T-5c).
//
// A file that links to X nearly always contains the name X, so a question
// about X needs only the waiting files that do. Measured on n8n and vscode:
// none of 6,405 missing links was in a waiting file that did not name the
// symbol (adr/proposals/lazy-worktree-freshness/spikes/s05-query-scope).
// ---------------------------------------------------------------------------

/** Files read before other work in this process gets a turn. */
const READS_PER_TURN = 200;

/**
 * The names a file can know `symbol` by: its own, and every name it is
 * re-exported under. A member is always called by its own name, except a
 * constructor, which is called by its class's. For a member, the names of
 * {@link carriersOf} are added.
 */
async function namesOf(db: Db, symbol: string): Promise<ReadonlySet<string>> {
  const parts = symbol.split('.');
  const last = parts.at(-1) ?? symbol;
  const isConstructor = last === 'constructor' && parts.length > 1;
  const names = new Set([isConstructor ? (parts.at(-2) ?? last) : last]);
  if (parts.length > 1 && !isConstructor) {
    for (const name of await carriersOf(db, parts.at(-2) ?? last, last)) names.add(name);
    return names;
  }

  const isDefault = await db
    .selectFrom('symbols')
    .select('id')
    .where('name', 'in', [...names])
    .where('is_default_export', '=', 1)
    .limit(1)
    .executeTakeFirst();
  if (isDefault !== undefined) names.add('default');
  await addReexportedNames(db, names);
  return names;
}

/** Adds every name that one of `names` is exported again under. */
async function addReexportedNames(db: Db, names: Set<string>): Promise<void> {
  // A set grows while it is walked, so this follows a chain of renames.
  for (const name of names) {
    const rows = await db.selectFrom('reexport_aliases').select('exported_name').distinct().where('source_name', '=', name).execute();
    for (const row of rows) names.add(row.exported_name);
  }
}

/**
 * The names by which a file that never says `member` can still decide who calls it (D352): its
 * class, as a parent, a declared type or what a file passes on, the classes below that one, and
 * the constants the member is bound to.
 */
async function carriersOf(db: Db, owner: string, member: string): Promise<ReadonlySet<string>> {
  const names = new Set([owner]);
  const declaring = await db.selectFrom('symbols as s').innerJoin('files as f', 'f.id', 's.file_id').select(['f.path', 's.name']).where('s.name', '=', owner).execute();
  for (const { name } of await findClassesAtOrBelow(db, declaring)) names.add(name);
  for (const { name } of await findConstantsBoundTo(db, new Set([member]))) names.add(name);
  await addReexportedNames(db, names);
  return names;
}

/** The files of `paths` that import the default of a module which exports one of `names` as its default. */
async function importingDefault(db: Db, projectRoot: string, names: ReadonlySet<string>): Promise<ReadonlySet<string>> {
  const givingIt = await db
    .selectFrom('symbols as s')
    .innerJoin('files as t', 't.id', 's.file_id')
    .select('t.path')
    // A marker row is a barrel passing some default on; which one is not looked at.
    .where((eb) => eb.or([
      eb.and([eb('s.is_default_export', '=', 1), eb('s.name', 'in', [...names])]),
      eb.and([eb('s.kind', '=', 'export'), eb('s.name', '=', 'default')]),
    ]))
    .execute();
  const giving = new Set(givingIt.map((row) => row.path));
  const rows = await db
    .selectFrom('edge_repair_pending as p')
    .innerJoin('files as f', 'f.id', 'p.file_id')
    .innerJoin('imports as i', 'i.file_id', 'p.file_id')
    .select(['f.path', 'i.module', 'i.resolved_path'])
    .where('i.symbols', 'like', '%"default"%')
    .execute();
  // Stored as leading nowhere when the file it names was made after it.
  const target = (row: (typeof rows)[number]): string | null => row.resolved_path ?? getImportResolver(projectRoot).resolve(row.module, row.path).resolvedPath;
  return new Set(rows.filter((row) => giving.has(target(row) ?? '')).map((row) => row.path));
}

/**
 * The waiting files that can hold a link to `symbol`, or decide where one
 * leads, in path order. May list a file that does neither; one that cannot be
 * read is listed.
 */
export async function waitingFilesNaming(db: Db, config: ResolvedConfig, symbol: string): Promise<readonly string[]> {
  const waiting = await listPendingEdgeRepairs(db);
  if (waiting.length === 0) return [];
  const names = await namesOf(db, symbol);
  const byDefault = names.has('default') ? await importingDefault(db, config.resolved_project_root, names) : new Set<string>();
  const written = [...names].filter((name) => name !== 'default');
  const found: string[] = [];
  for (const [i, path] of waiting.entries()) {
    if (i > 0 && i % READS_PER_TURN === 0) await nextTurn();
    if (byDefault.has(path) || mayName(join(config.resolved_project_root, path), written)) found.push(path);
  }
  return found;
}

function mayName(absolutePath: string, names: readonly string[]): boolean {
  try {
    const content = readFileSync(absolutePath, 'utf8');
    return names.some((name) => content.includes(name));
  } catch {
    return true;
  }
}

export interface ResolveWaitingOptions {
  /** The waiting files to resolve. Omitted is all of them. */
  readonly only?: readonly string[];
  /** Milliseconds to spend; undefined is no limit. A batch that has started is finished. */
  readonly budgetMs: number | undefined;
  /** Aborted to make it end early: at once while it reads files, otherwise after the batch it is writing. */
  readonly giveWay?: AbortSignal;
  /**
   * Records to use in place of parsing a file that has not changed. Those of
   * `only` are added: the next question after an edit tends to need the same
   * ones. Those of the whole list are not, or it would push out all the others.
   */
  readonly keptRecords?: KeptRecords;
}

/**
 * Resolves waiting files, and whatever resolving them puts out of date, until
 * they are done or the budget is spent. What is left stays on the list.
 *
 * Holds the `structure` lock throughout. An index run finds the files that are
 * about to lose edges under the same lock, by the edges they hold, so it must
 * not look at a file whose edges are cleared and not yet back.
 *
 * Leaves unannounced files alone (D328). While an index run writes, those are
 * the files it has written, whose edges it puts in at its end; resolved now,
 * against half a graph, they could get an edge the run would not remove.
 *
 * Returns false when nothing could be done: another process has the lock or
 * the database, or the index belongs to another checkout (D279).
 */
export async function resolveWaitingFiles(db: Db, config: ResolvedConfig, options: ResolveWaitingOptions): Promise<boolean> {
  if (isStateDirOutsideWorktree(config)) return false;
  let started = false;
  const sizes = new Map<string, number>();
  try {
    await withLock(config.resolved_state_dir, 'structure', { maxRetries: 4, retryIntervalMs: 25, caller: 'waiting-files' }, async () => {
      started = true;
      const unannounced = new Set(await listUnannouncedFiles(db));
      const only = new Set((options.only ?? await listPendingEdgeRepairs(db)).filter((path) => !unannounced.has(path)));
      if (only.size === 0) return;
      await options.keptRecords?.clearIfFilesDiffer(db);
      await withBoundedWriteWait(db, (conn) =>
        repairEdgesAfterWrites(conn, {
          memo: newEdgeRepairMemo(),
          written: [],
          deleted: [],
          only,
          canReResolve: (path) => !unannounced.has(path) && existsSync(join(config.resolved_project_root, path)),
          projectRoot: config.resolved_project_root,
          readRecords: (paths) => readRecords(config, paths, options.keptRecords, options.only !== undefined),
          budgetMs: options.budgetMs,
          sizeOf: (path) => {
            const size = sizes.get(path) ?? sizeOnDisk(config.resolved_project_root, path);
            sizes.set(path, size);
            return size;
          },
          ...(options.giveWay === undefined ? {} : { stopReading: options.giveWay }),
          inLock: (work) => work(),
        }));
    });
    return true;
  } catch (err) {
    if (err instanceof GaveWay) return true;
    // Not started means the lock was not free. Every file is still recorded.
    if (!started || isRetryableBusySnapshot(err)) return false;
    throw err;
  }
}

const sizeOnDisk = (root: string, path: string): number => statSync(join(root, path), { throwIfNoEntry: false })?.size ?? 0;

function keptRecordsOf(kept: KeptRecords | undefined, root: string, path: string): ReResolveRecords | undefined {
  if (kept === undefined) return undefined;
  try {
    return kept.get(path, gitBlobHash(readFileSync(join(root, path))));
  } catch {
    return undefined; // gone or unreadable, which reading it below finds too
  }
}

async function readRecords(
  config: ResolvedConfig,
  paths: readonly string[],
  kept: KeptRecords | undefined,
  keep: boolean,
): Promise<ReadonlyMap<string, ReResolveRecords>> {
  const root = config.resolved_project_root;
  const read = new Map<string, ReResolveRecords>();
  const toParse = paths.filter((path) => {
    const records = keptRecordsOf(kept, root, path);
    if (records !== undefined) read.set(path, records);
    return records === undefined;
  });
  const pool = areWorthThreads(toParse.map((path) => sizeOnDisk(root, path))) ? sharedExtractionPool() : null;
  const generation = kept?.generation;
  const add = (path: string, result: ReturnType<typeof extractFile>): void => {
    read.set(path, result);
    if (keep && kept?.generation === generation) kept?.put(path, result.contentHash, result.size, result);
  };
  await Promise.all(toParse.map(async (path) => {
    const absolutePath = join(root, path);
    if (pool === null) {
      try {
        add(path, extractFile(absolutePath, root, config.context_lines, config.chunk_split_threshold, config.markdown_heading_depth));
      } catch {
        // mid-write; its edges into other files are left as they are
      }
      return;
    }
    const outcome = await pool.extract({
      path: absolutePath,
      projectRoot: root,
      contextLines: config.context_lines,
      chunkSplitThreshold: config.chunk_split_threshold,
      markdownHeadingDepth: config.markdown_heading_depth,
      settingsKey: importSettingsKey(root),
    });
    if (!outcome.ok) return;
    if (outcome.miscased !== undefined) getImportResolver(root).addMiscased(outcome.miscased);
    add(path, outcome.result);
  }));
  return read;
}
