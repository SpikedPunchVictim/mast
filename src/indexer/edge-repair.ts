import { isIdentifier } from '../ast/identifier.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { extractFile } from '../ast/extract.js';
import { chunkValuesForSqlite } from '../graph/sqliteBatch.js';
import { gitBlobHash } from '../store/file-stamp.js';
import type { StillRight } from '../graph/file-face.js';
import { PARENT_EDGE_TYPES, type Db } from '../graph/db.js';
import {
  changedExports,
  classesWithChangedParents,
  clearEdgeRepairsPending,
  findChainReaders,
  findClassesAtOrBelow,
  findFilesShadowedBy,
  findImportersOfFiles,
  findConstantsBoundTo,
  findImportersOfNames,
  withRowlessNames,
  findReExporters,
  listFilesWithUnresolvedImports,
  listFilesWithUnresolvedStars,
  listPendingEdgeRepairs,
  listUnannouncedFiles,
  markAnnounced,
  markEdgeRepairsPending,
  namesExportedThrough,
  ownersWithChangedMemberTypes,
  readExportSurface,
  readMemberTypes,
  readParents,
  replaceImports,
  type ClassRef,
  type ExportSurface,
  type ParentRef,
} from '../graph/importer-repair.js';
import { getImportResolver } from './import-resolver.js';
import { reachedByName } from './import-settings.js';
import {
  clearOutgoingEdges,
  findFilesWithEdgesInto,
  findUsersOfChanged,
  findMovedAugmentations,
  readAugmentedModules,
  storeMovedAugmentations,
  insertGraphEdges,
  insertReExportFiles,
  type FileEdgeData,
} from '../graph/populate.js';

// ---------------------------------------------------------------------------
// Putting edges back after files were re-written or deleted
// (D080, D081, D084; adr/proposals/incremental-graph-correctness, M3 and M5).
//
// Re-writing a file deletes its rows, and every edge into them goes by
// cascade. The files that held those edges are not re-written, and a file that
// imports a name the re-written one gained or lost is not either. Both have to
// be resolved again. An incremental run and a read tool's query-time refresh
// both re-write files, so both call this one routine; when only the run did,
// a query-time refresh lost the edges the run kept (D080).
//
// Use: `rememberBeforeRemoval` before the rows go, then the write, then
// `repairEdgesAfterWrites`.
// ---------------------------------------------------------------------------

/** How many files are prepared under one acquisition of the lock (F1). */
const REPAIR_BATCH = 16;
/** What a batch of a call with a short budget holds at most, unless it is one file. */
const REPAIR_BATCH_BYTES = 250_000;

/** What has to be read before a file's rows are deleted, because the delete removes it. */
export interface EdgeRepairMemo {
  /** Files that held an edge or star row into a file about to go. */
  readonly holders: Set<string>;
  /**
   * The holders that re-export. Decided while their star rows exist: a barrel
   * whose only re-export is `export *` of a re-written file has no row left to
   * be recognised by afterwards.
   */
  readonly reExportingHolders: Set<string>;
  /** The files `surfaces` was filled for, those that had no row included. */
  readonly lookedAt: Set<string>;
  /** What each file exported beforehand. A path with no entry had no row. */
  readonly surfaces: Map<string, ExportSurface>;
  /**
   * The files that were unannounced when they were looked at: written by a run
   * that stopped before their importers were found. The surface stored for one
   * is no evidence of what its importers last saw, so every name it exports
   * counts as changed (D327).
   */
  readonly unannounced: Set<string>;
  /**
   * What each class in `parentPaths` extended when its file was last looked at.
   * A write removes the `EXTENDS` edges into the file it re-writes, and the
   * classes that lost one are found by comparing with this. Only the files
   * whose edges can change are read: every edge of a large index took seconds.
   */
  readonly parents: Map<string, { child: ClassRef; parents: ParentRef[] }>;
  readonly parentPaths: Set<string>;
  /**
   * What the members of each owner in `memberTypePaths` were stored as when the
   * file was last looked at: before the first removal for a holder, since a
   * write removes the types that point into the file it re-writes, and before
   * its own rows are cleared for any other file resolved again.
   */
  readonly memberTypes: Map<string, { owner: ClassRef; members: string; isConstant: boolean }>;
  readonly memberTypePaths: Set<string>;
  /**
   * The modules that a `declare module` block in a file about to be removed
   * names. A call that was left unplaced because of the block has no edge to
   * find its file by, and the block going leaves it right to place.
   */
  readonly augmentedModules: Set<string>;
}

export function newEdgeRepairMemo(): EdgeRepairMemo {
  return { holders: new Set(), reExportingHolders: new Set(), lookedAt: new Set(), surfaces: new Map(), unannounced: new Set(), parents: new Map(), parentPaths: new Set(), memberTypes: new Map(), memberTypePaths: new Set(), augmentedModules: new Set() };
}

/** Reads the member types of the files of `paths` that `memo` does not have yet. */
async function rememberMemberTypes(db: Db, memo: EdgeRepairMemo, paths: readonly string[]): Promise<void> {
  const fresh = paths.filter((path) => !memo.memberTypePaths.has(path));
  if (fresh.length === 0) return;
  for (const path of fresh) memo.memberTypePaths.add(path);
  for (const [key, entry] of await readMemberTypes(db, fresh)) memo.memberTypes.set(key, entry);
}

/** Reads what the classes of the files of `paths` extend, for the files `memo` does not have yet. */
async function rememberParents(db: Db, memo: EdgeRepairMemo, paths: readonly string[]): Promise<void> {
  const fresh = paths.filter((path) => !memo.parentPaths.has(path));
  if (fresh.length === 0) return;
  for (const path of fresh) memo.parentPaths.add(path);
  for (const [key, entry] of await readParents(db, fresh)) memo.parents.set(key, entry);
}

/**
 * The classes in `paths` whose parents are not what `memo` has, and `memo`
 * brought up to date. In a file `memo` never looked at, such as a new one,
 * every class with a parent counts as changed.
 */
async function parentChanges(db: Db, memo: EdgeRepairMemo, paths: readonly string[]): Promise<ClassRef[]> {
  const looked = new Set(paths);
  const before = new Map([...memo.parents].filter(([, entry]) => looked.has(entry.child.path)));
  const now = await readParents(db, [...looked]);
  for (const key of before.keys()) memo.parents.delete(key);
  for (const [key, entry] of now) memo.parents.set(key, entry);
  for (const path of looked) memo.parentPaths.add(path);
  return classesWithChangedParents(before, now);
}

/**
 * The owners in `paths` whose member types are not what `memo` has, and
 * `memo` brought up to date. A file `memo` never looked at has none.
 */
async function memberTypeChanges(db: Db, memo: EdgeRepairMemo, paths: readonly string[]): Promise<{ owners: ClassRef[]; constants: ClassRef[] }> {
  const looked = new Set(paths.filter((path) => memo.memberTypePaths.has(path)));
  if (looked.size === 0) return { owners: [], constants: [] };
  const before = new Map([...memo.memberTypes].filter(([, entry]) => looked.has(entry.owner.path)));
  const now = await readMemberTypes(db, [...looked]);
  for (const key of before.keys()) memo.memberTypes.delete(key);
  for (const [key, entry] of now) memo.memberTypes.set(key, entry);
  return ownersWithChangedMemberTypes(before, now);
}

/**
 * Records into `memo` what the removal of `paths`' rows is about to destroy.
 * Call it BEFORE the write or delete, in the same critical section. Returns the
 * files that hold an edge into one of `paths`, for the caller to put on the
 * waiting list no later than the removal commits (D327). The write puts back the
 * links that `keeping` says are still right, so of the files that hold links into
 * one of its files, only those that use something changed are among them.
 */
export async function rememberBeforeRemoval(db: Db, memo: EdgeRepairMemo, paths: readonly string[], keeping: ReadonlyMap<string, StillRight> = new Map()): Promise<readonly string[]> {
  const holders = new Set(await findFilesWithEdgesInto(db, paths.filter((path) => !keeping.has(path))));
  for (const [path, isStillRight] of keeping) {
    for (const user of await findUsersOfChanged(db, path, isStillRight)) holders.add(user);
  }
  for (const holder of holders) memo.holders.add(holder);
  // The files about to go as well: a constant one of them exports has no row
  // for a reader to have left a `chain_reads` row on, so its readers are
  // found by what the file stores before and after.
  await rememberMemberTypes(db, memo, [...holders, ...paths]);
  await rememberParents(db, memo, [...holders, ...paths]);
  for (const holder of await findReExporters(db, [...holders])) memo.reExportingHolders.add(holder);
  const unannounced = new Set(await listUnannouncedFiles(db));
  for (const path of paths) {
    // Taken over from a run that gave way: what importers last saw is what the
    // file exported before that run, not what it wrote since.
    if (memo.lookedAt.has(path)) continue;
    memo.lookedAt.add(path);
    const surface = await readExportSurface(db, path);
    if (surface !== null) memo.surfaces.set(path, surface);
    if (unannounced.has(path)) memo.unannounced.add(path);
  }
  for (const module of await readAugmentedModules(db, paths)) memo.augmentedModules.add(module);
  return [...holders];
}

/** The part of a file's extraction that resolving it again needs. */
export type ReResolveRecords = Pick<ReturnType<typeof extractFile>, 'edges' | 'starReExports' | 'imports' | 'contentHash'>;

export interface EdgeRepairInput {
  readonly memo: EdgeRepairMemo;
  /** The files written since `memo` was started, with their records. */
  readonly written: readonly FileEdgeData[];
  /** The files deleted since `memo` was started. */
  readonly deleted: readonly string[];
  /** False for a file that must not be resolved again: gone from the project, or failed this run. */
  readonly canReResolve: (path: string) => boolean;
  /** Where the paths of the index are, to read whether a file names a member. */
  readonly projectRoot: string;
  /** Parses files for their records. One that cannot be read is left out of the result. */
  readonly readRecords: (paths: readonly string[]) => Promise<ReadonlyMap<string, ReResolveRecords>>;
  /**
   * How many waiting files to hand to `readRecords` at a time, for a reader that
   * works on several at once. Omitted reads one batch of repairs at a time, so
   * that running out of budget wastes no parsing.
   */
  readonly readAhead?: number;
  /**
   * Milliseconds to spend on files that only import. Undefined is no limit.
   * Files that re-export are always done, outside it — see `findReExporters`.
   */
  readonly budgetMs: number | undefined;
  /** Bytes of a file, for a call with a short budget: see {@link nextBatch}. */
  readonly sizeOf?: (path: string) => number;
  /**
   * The waiting files to take up in this call; the others keep their place.
   * Files that resolving these puts out of date are taken up as well, after
   * them. Omitted is every waiting file.
   */
  readonly only?: ReadonlySet<string>;
  /** Runs one batch of writes; the indexer passes a wrapper that takes the structure lock. */
  readonly inLock: <T>(work: () => Promise<T>) => Promise<T>;
  /**
   * Aborted to make the call stop at its next step and throw {@link GaveWay}.
   * It leaves the index as a process that died there would, and `memo` fit to
   * be handed to the call that finishes. Past the last step at which that
   * holds, it is ignored: little is left by then, and it is done.
   */
  readonly giveWay?: AbortSignal;
  /**
   * Like `giveWay`, for a call that wrote no files and whose `memo` nobody
   * finishes: it stops only while files are read or between batches, where no
   * file has lost its edges, and what is not done keeps its place on the list.
   */
  readonly stopReading?: AbortSignal;
}

/** Members code reaches without writing their name: `new Box()`, and `await box`. */
const REACHED_UNWRITTEN: ReadonlySet<string> = new Set(['constructor', 'then']);

/**
 * Those of `paths` whose text has one of `names`. A file whose text is not the
 * one in the index counts as one that has: put back later, it is not read again.
 */
async function filesNaming(db: Db, root: string, paths: readonly string[], names: ReadonlySet<string>): Promise<string[]> {
  const found: string[] = [];
  for (const batch of chunkValuesForSqlite([...paths])) {
    const rows = await db.selectFrom('files').select(['path', 'content_hash']).where('path', 'in', batch).execute();
    for (const { path, content_hash: hash } of rows) {
      const bytes = readIfThere(join(root, path));
      if (bytes === null || hash === null || gitBlobHash(bytes) !== hash) found.push(path);
      else {
        const text = bytes.toString('utf8');
        if ([...names].some((name) => text.includes(name))) found.push(path);
      }
    }
  }
  return found;
}

function readIfThere(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/**
 * Makes the next run write `path` again if its links were just read from another
 * text than the one in the index. Should that text come back, the file would
 * otherwise count as unchanged and keep the links of the other (D342).
 */
async function forgetStampOfOtherText(db: Db, path: string, linkedFrom: string): Promise<void> {
  await db.updateTable('files').set({ content_hash: null, mtime: 0 }).where('path', '=', path).where('content_hash', '!=', linkedFrom).execute();
}

/** `waiting` by path, those of `only` before the rest. */
function askedFirst(waiting: Iterable<string>, only: ReadonlySet<string> | undefined): string[] {
  const inOrder = [...waiting].sort();
  if (only !== undefined) inOrder.sort((a, b) => Number(only.has(b)) - Number(only.has(a)));
  return inOrder;
}

/**
 * The waiting files to resolve next.
 *
 * A batch that has started is finished, so with `sizeOf` it is kept short: on VS
 * Code sixteen files by path took a question 5 s of a budget of 0.7 s, and 330
 * others were left all the same (T-20). The smallest first gets the most files
 * done. Files of `only` that fit one batch are taken whole, whatever their size,
 * since the question then has every link it asked for.
 */
export function nextBatch(waiting: Iterable<string>, only: ReadonlySet<string> | undefined, sizeOf: ((path: string) => number) | undefined): string[] {
  const inOrder = askedFirst(waiting, only);
  if (sizeOf === undefined) return inOrder.slice(0, REPAIR_BATCH);
  const asked = only === undefined ? [] : inOrder.filter((path) => only.has(path));
  if (asked.length > 0 && asked.length <= REPAIR_BATCH) return asked;
  const batch: string[] = [];
  let bytes = 0;
  for (const { path, size } of (asked.length > 0 ? asked : inOrder).map((each) => ({ path: each, size: sizeOf(each) })).sort((a, b) => a.size - b.size)) {
    bytes += size;
    if (batch.length === REPAIR_BATCH || (batch.length > 0 && bytes > REPAIR_BATCH_BYTES)) break;
    batch.push(path);
  }
  return batch;
}

/** Thrown by {@link repairEdgesAfterWrites} when it was asked to stop, and did. */
export class GaveWay extends Error {
  constructor() {
    super('stopped linking to let a question be answered');
    this.name = 'GaveWay';
  }
}

/** Settles as `work` does, or throws {@link GaveWay} as soon as `signal` is aborted. */
async function unlessGivenWay<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (signal === undefined) return work();
  if (signal.aborted) throw new GaveWay();
  let stop: () => void = () => {};
  const stopped = new Promise<never>((_, reject) => { stop = () => { reject(new GaveWay()); }; });
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([work(), stopped]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/**
 * Every file that imports from one of `paths`, directly or through files that
 * re-export it. For a file whose earlier exports are not known: whatever name
 * it lost, the files that asked for it are among these (D335).
 */
async function findAllImportersThrough(db: Db, paths: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let frontier = [...paths]; frontier.length > 0; ) {
    const fresh = [...(await findImportersOfFiles(db, frontier)), ...(await findFilesWithEdgesInto(db, frontier))].filter((path) => !found.has(path));
    for (const path of fresh) found.add(path);
    frontier = [...(await findReExporters(db, [...new Set(fresh)]))];
  }
  return found;
}

export interface EdgeRepairResult {
  /** Files resolved again without being re-written. */
  readonly filesReResolved: number;
  /** Files still waiting when the budget ran out. They stay recorded. */
  readonly pending: number;
}

/**
 * Inserts the edges of `written`, and resolves again every file whose edges
 * the writes and deletes put out of date: files an earlier call left waiting,
 * the holders in `memo`, and the files that import a name some file gained,
 * lost or re-pointed.
 */
export async function repairEdgesAfterWrites(db: Db, input: EdgeRepairInput): Promise<EdgeRepairResult> {
  const { memo } = input;
  // Only the steps before the tail below: see `giveWay`.
  let canGiveWay = true;
  const inLock = async <T>(work: () => Promise<T>): Promise<T> => {
    // Checked inside as well, since taking the lock can mean waiting for it.
    const stopIfAsked = (): void => { if (canGiveWay && input.giveWay?.aborted === true) throw new GaveWay(); };
    stopIfAsked();
    return input.inLock(() => { stopIfAsked(); return work(); });
  };
  const writtenData = new Map(input.written.map((file) => [file.filePath, file]));
  const writtenPaths = new Set(writtenData.keys());
  const edgeData: FileEdgeData[] = [...input.written];

  // Files resolved again without being re-written: their own rows are current
  // and keep their ids, so each is parsed for its records and nothing else.
  const reExtracted = new Map<string, ReResolveRecords>();
  const asked = new Set<string>();
  const extractForReResolve = async (paths: Iterable<string>): Promise<void> => {
    const fresh = [...new Set(paths)].filter((path) => input.canReResolve(path) && !writtenPaths.has(path) && !asked.has(path));
    if (fresh.length === 0) return;
    for (const path of fresh) asked.add(path);
    const records = await unlessGivenWay(input.stopReading ?? (canGiveWay ? input.giveWay : undefined), () => input.readRecords(fresh));
    // In the order asked for, whatever order the reader finished in.
    for (const path of fresh) {
      const read = records.get(path);
      if (read !== undefined) reExtracted.set(path, read);
    }
  };
  /** Clears and re-reads what `paths` hold, and returns their records for `insertGraphEdges`. */
  const prepareReResolve = async (paths: readonly string[]): Promise<FileEdgeData[]> => {
    await extractForReResolve(paths);
    const prepared: FileEdgeData[] = [];
    for (let i = 0; i < paths.length; i += REPAIR_BATCH) {
      await inLock(async () => {
        for (const path of paths.slice(i, i + REPAIR_BATCH)) {
          // A file this call wrote has current import rows and its records to hand.
          const own = writtenData.get(path);
          if (own !== undefined) {
            await clearOutgoingEdges(db, path);
            prepared.push(own);
            continue;
          }
          const records = reExtracted.get(path);
          if (records === undefined) continue;
          await rememberMemberTypes(db, memo, [path]);
          await rememberParents(db, memo, [path]);
          await clearOutgoingEdges(db, path);
          await replaceImports(db, path, records.imports);
          await forgetStampOfOtherText(db, path, records.contentHash);
          prepared.push({ filePath: path, edges: records.edges, starReExports: records.starReExports });
        }
      });
    }
    return prepared;
  };

  const { only } = input;
  const isAsked = (path: string): boolean => only === undefined || only.has(path);
  const candidates = new Set([...(await listPendingEdgeRepairs(db)).filter(isAsked), ...memo.holders]);
  // Left by a run or a refresh that stopped early, and not written again by this one.
  const leftUnannounced = (await listUnannouncedFiles(db)).filter((path) => isAsked(path) && !writtenPaths.has(path) && input.canReResolve(path));
  // What a run that gave way handed over says how these changed. Of the others
  // only what they export now is known, and not what they no longer do.
  const leftByCrash = leftUnannounced.filter((path) => !memo.lookedAt.has(path));
  const unannounced = new Set([...memo.unannounced, ...leftByCrash]);
  if (unannounced.size > 0) {
    // A barrel that lost its star row to the crash is no longer known for one
    // until it is read again, and it can be any of the files waiting.
    const waitingNow = [...candidates];
    await extractForReResolve(waitingNow);
    await inLock(async () => {
      for (const [path, records] of reExtracted) await insertReExportFiles(db, path, records.starReExports);
    });
    for (const path of await findAllImportersThrough(db, [...unannounced])) candidates.add(path);
  }

  // A file new to the index can change what unchanged files resolve to in two
  // ways the lookups below would not see. A barrel indexed before it may name
  // it in an `export *` that matched nothing then (D090): those barrels are
  // read again, so their star rows go in with the rest. And it may stand in
  // front of a file already imported (D091): the files holding edges into
  // that one are resolved again, and its names count as changed.
  const added = [...[...writtenPaths].filter((path) => !memo.surfaces.has(path) || unannounced.has(path)), ...leftUnannounced.filter((path) => !memo.surfaces.has(path))];
  // A deleted file is the same case from the other side: what it stood in
  // front of is where those specifiers point now (D095).
  const byName = await reachedByName(db, input.projectRoot, [...added, ...input.deleted]);
  const shadowed = await findFilesShadowedBy(db, [...added, ...input.deleted, ...byName.rivals]);
  for (const path of [...byName.importers, ...byName.barrels]) candidates.add(path);
  await extractForReResolve(byName.barrels);
  if (added.length > 0) {
    const barrels = await listFilesWithUnresolvedStars(db);
    const importingNothingYet = await listFilesWithUnresolvedImports(db);
    for (const path of [...barrels, ...importingNothingYet]) candidates.add(path);
    await extractForReResolve(barrels);
  }
  for (const path of await findFilesWithEdgesInto(db, shadowed)) candidates.add(path);
  // A `declare module` block added, changed or removed changes what a file
  // that reads the module may place (D186, D192): the module's own file, and
  // every file with an edge into it or a row of it read.
  const augmentedModules = new Set(memo.augmentedModules);
  for (const file of input.written) {
    for (const edge of file.edges) if (edge.member?.augments === true && typeof edge.toResolvedPath === 'string') augmentedModules.add(edge.toResolvedPath);
  }
  // One in a file that did not change leads elsewhere once a file is added or deleted (D354).
  const resolver = getImportResolver(input.projectRoot);
  const moved = added.length + input.deleted.length === 0 ? [] : await findMovedAugmentations(db, (module, from) => resolver.resolve(module, from).resolvedPath);
  for (const { before, now } of moved) for (const path of [before, now]) if (path !== '') augmentedModules.add(path);
  for (const path of [...augmentedModules, ...(await findFilesWithEdgesInto(db, [...augmentedModules]))]) candidates.add(path);
  // Where an import of a deleted or shadowed file points has changed even if
  // the importer names nothing that file exported (D093).
  for (const path of await findImportersOfFiles(db, [...input.deleted, ...shadowed])) candidates.add(path);

  // The importers of a changed name are found by walking star rows, so the
  // rows of every file written or held go in first. `insertGraphEdges` writes
  // them again, which changes nothing.
  await extractForReResolve(memo.reExportingHolders);
  await inLock(async () => {
    for (const file of input.written) await insertReExportFiles(db, file.filePath, file.starReExports);
    for (const [path, records] of reExtracted) await insertReExportFiles(db, path, records.starReExports);
  });
  const changedNames = new Set<string>();
  const changedStarTargets = new Set<string>();
  // A class that gained or lost a member, or came or went itself.
  const changedClasses: ClassRef[] = [];
  // One that is still there, with another set of members.
  const classesWithChangedMembers: ClassRef[] = [];
  const changedMembers = new Set<string>();
  const memberNames = new Set<string>();
  await extractForReResolve(leftUnannounced);
  for (const path of new Set([...input.deleted, ...writtenPaths, ...leftUnannounced])) {
    const records = writtenData.get(path) ?? reExtracted.get(path);
    const after = records === undefined ? null : withRowlessNames(await readExportSurface(db, path), records.edges);
    const before = memo.surfaces.get(path) ?? null;
    const changes = unannounced.has(path) ? [changedExports(before, null), changedExports(null, after)] : [changedExports(before, after)];
    for (const changed of changes) {
      for (const name of changed.names) {
        const [owner = name, ...rest] = name.split('.');
        const last = rest.at(-1);
        if (last !== undefined && !REACHED_UNWRITTEN.has(last) && isIdentifier(last)) {
          changedMembers.add(name);
          memberNames.add(last);
          classesWithChangedMembers.push({ path, name: owner });
          continue;
        }
        changedNames.add(name);
        changedClasses.push({ path, name: owner });
      }
      for (const target of changed.starTargets) changedStarTargets.add(target);
    }
  }
  for (const name of await namesExportedThrough(db, [...changedStarTargets, ...shadowed])) changedNames.add(name);
  const sources = [...input.deleted, ...writtenPaths, ...leftUnannounced, ...memo.holders, ...shadowed];
  for (const path of await findImportersOfNames(db, { names: [...changedNames], sources })) candidates.add(path);
  for (const path of await filesNaming(db, input.projectRoot, await findImportersOfNames(db, { names: [...changedMembers], sources }), memberNames)) candidates.add(path);
  // `const open = box.open.bind(box)` gives the member a name of its own, and a file that calls it by that names no member.
  const bound = await findConstantsBoundTo(db, memberNames);
  const callingBound = await findImportersOfNames(db, { names: bound.map((ref) => ref.name), sources: bound.map((ref) => ref.path) });
  for (const path of callingBound) candidates.add(path);

  // Recorded before any of it is done, so a process that stops here leaves a
  // list the next run picks up instead of edges nobody knows are missing. A
  // written file that was waiting stays so until its own edges are in.
  const toReResolve = [...candidates].filter((path) => input.canReResolve(path) && !writtenPaths.has(path));
  await inLock(async () => {
    const kept = new Set(toReResolve);
    await markEdgeRepairsPending(db, toReResolve);
    // With the list, so a process that stops cannot leave the new paths and no files to link by them.
    await storeMovedAugmentations(db, moved);
    // Only now that the files importing them are on the list themselves.
    await markAnnounced(db, leftUnannounced);
    await clearEdgeRepairsPending(db, [...candidates].filter((path) => !writtenPaths.has(path) && !kept.has(path)));
  });

  // A call of an inherited member is resolved along stored `EXTENDS` edges
  // (`resolveInheritedMember`), so it is out of date when any class above the
  // receiver's changed its members or its parent. The files that can hold
  // such a call are the one declaring a class at or below the changed one and
  // the ones importing it. They are looked for after every group resolved,
  // because resolving a file again can itself change what its classes extend.
  const filesUsing = async (changed: readonly ClassRef[], justResolved: ReadonlySet<string>, members?: ReadonlySet<string>): Promise<string[]> => {
    const affected = await findClassesAtOrBelow(db, changed);
    if (affected.length === 0) return [];
    const declaring = [...new Set(affected.map((ref) => ref.path))];
    const importing = await findImportersOfNames(db, { names: [...new Set(affected.map((ref) => ref.name))], sources: declaring });
    // A chained call that read one of them imports none of them.
    const reading = await findChainReaders(db, affected);
    // A file in the group just resolved had its calls resolved after the
    // group's `EXTENDS` edges went in, so it is current.
    const holding = [...new Set([...declaring, ...importing, ...reading])];
    const affectedFiles = members === undefined ? holding : [...new Set([...(await filesNaming(db, input.projectRoot, holding, members)), ...callingBound])];
    return affectedFiles.filter((path) => input.canReResolve(path) && !justResolved.has(path));
  };
  const filesToResolveAfter = async (changed: readonly ClassRef[], paths: readonly string[], justResolved: ReadonlySet<string>): Promise<string[]> =>
    filesUsing([...changed, ...(await parentChanges(db, memo, paths))], justResolved);
  // A chained call is placed by the member types other files store, so it is
  // out of date when one of the owners it read stores another type now. Each
  // look compares with the last one, not with the start: a holder not yet
  // resolved again has lost the types that pointed into a re-written file, a
  // caller resolved meanwhile saw that, and it is found again when they are back.
  const readersOfChangedMemberTypes = async (paths: readonly string[], justResolved: ReadonlySet<string>): Promise<string[]> => {
    const changed = await memberTypeChanges(db, memo, paths);
    if (changed.owners.length === 0 && changed.constants.length === 0) return [];
    // A constant is read by the files that import its name.
    const importing = changed.constants.length === 0
      ? []
      : await findImportersOfNames(db, { names: [...new Set(changed.constants.map((ref) => ref.name))], sources: [...new Set(changed.constants.map((ref) => ref.path))] });
    return [...new Set([...(await findChainReaders(db, changed.owners)), ...importing])].filter((path) => input.canReResolve(path) && !justResolved.has(path));
  };

  // Files that re-export are resolved in full, with the written files,
  // whatever the budget — see `findReExporters`.
  const reExporters = await findReExporters(db, toReResolve);
  // A file an earlier run wrote and did not link has none of its own types stored.
  // Compared before they are back, every one of them would look dropped.
  const unlinked = new Set(leftUnannounced);
  const reExporterPaths = toReResolve.filter((path) => reExporters.has(path) || unlinked.has(path));
  const reExporterData = await prepareReResolve(reExporterPaths);
  let filesReResolved = reExporterData.length;
  edgeData.push(...reExporterData);
  const waiting = new Set(toReResolve.filter((path) => !reExporters.has(path) && !unlinked.has(path)));
  await insertGraphEdges(db, edgeData, inLock);

  // What a group put out of date is recorded before the group is taken off
  // the list, so a process that stops in between leaves the larger list.
  const queue = async (paths: readonly string[]): Promise<void> => {
    if (paths.length === 0) return;
    for (const path of paths) waiting.add(path);
    await inLock(() => markEdgeRepairsPending(db, paths));
  };
  // From here `memo` is brought up to date with what is recorded a step later,
  // so stopping in between would lose it.
  canGiveWay = false;
  await queue(await filesToResolveAfter(changedClasses, [...new Set([...memo.parentPaths, ...writtenPaths])], new Set([...reExporterPaths, ...writtenPaths])));
  await queue(await filesUsing(classesWithChangedMembers, new Set([...reExporterPaths, ...writtenPaths]), memberNames));
  await queue(await readersOfChangedMemberTypes([...memo.memberTypePaths], new Set([...reExporterPaths, ...writtenPaths])));
  await inLock(() => clearEdgeRepairsPending(db, [...reExporterPaths, ...writtenPaths]));

  // The rest only import. Each is right as soon as it is resolved against the
  // finished barrels and classes, so they can be done a batch at a time and
  // stopped at the budget; what is left stays recorded.
  const repairStart = Date.now();
  const budgetMs = input.budgetMs ?? Number.POSITIVE_INFINITY;
  while (waiting.size > 0 && Date.now() - repairStart < budgetMs && input.stopReading?.aborted !== true) {
    const batch = nextBatch(waiting, only, input.sizeOf);
    if (batch.some((path) => !asked.has(path))) {
      await extractForReResolve(input.readAhead === undefined ? batch : askedFirst(waiting, only).slice(0, input.readAhead));
    }
    for (const path of batch) waiting.delete(path);
    const batchData = await prepareReResolve(batch);
    filesReResolved += batchData.filter((file) => !writtenPaths.has(file.filePath)).length;
    await insertGraphEdges(db, batchData, inLock);
    if (batchData.some((file) => file.edges.some((edge) => PARENT_EDGE_TYPES.includes(edge.edgeType)))) {
      await queue(await filesToResolveAfter([], batch, new Set(batch)));
    }
    await queue(await readersOfChangedMemberTypes(batch, new Set(batch)));
    await inLock(() => clearEdgeRepairsPending(db, batch));
  }

  return { filesReResolved, pending: waiting.size };
}
