import type { Selectable } from 'kysely';
import { EdgeType, PARENT_EDGE_TYPES, sql, type Db, type MastDatabase } from './db.js';
import type { StillRight } from './file-face.js';
import { chunkRowsForSqlite } from './sqliteBatch.js';

// ---------------------------------------------------------------------------
// Keeping what unchanged files say about a file that is being re-written.
//
// A re-write deletes the file's symbol rows and inserts new ones. The types
// other files store — "the member `engine` of `Car` is an `Engine`" — point at
// those rows, so they went with them, and came back only when each of those
// files was parsed again. Until then a chained call that reads one is left
// unplaced, and a caller is missing from an answer
// (adr/proposals/lazy-worktree-freshness/spikes/s05-query-scope). The parents
// other files' classes name are kept for the same reason: a member inherited
// from the re-written file is found through them.
//
// The source of those files has not changed, so the row is still true if the
// re-written file still declares the name as the same kind of thing. Only its
// id is out of date. If it does not, the row is dropped, as before.
//
// When nothing other files can see of the file has changed (`file-face.ts`), the
// same holds for every link into it, and all of them are kept.
// ---------------------------------------------------------------------------

/** A declaration as text, which stays the same when its row id does not. */
interface Target {
  readonly name: string;
  readonly kind: string;
  /** Which of the declarations with this kind and name it is. */
  readonly nth: number;
}

/** The declarations of one file by row id, read in the order they were written. */
async function readTargets(db: Db, fileId: number): Promise<Map<number, Target>> {
  const symbols = await db.selectFrom('symbols').select(['id', 'name', 'kind']).where('file_id', '=', fileId).orderBy('id').execute();
  const seen = new Map<string, number>();
  return new Map(symbols.map(({ id, name, kind }) => {
    const nth = seen.get(`${kind} ${name}`) ?? 0;
    seen.set(`${kind} ${name}`, nth + 1);
    return [id, { name, kind, nth }];
  }));
}

type Row<T extends keyof MastDatabase> = Selectable<MastDatabase[T]>;

export interface StoredTypePointers {
  readonly targets: ReadonlyMap<number, Target>;
  readonly members: readonly Row<'member_types'>[];
  readonly constants: readonly Row<'constant_types'>[];
  readonly made: readonly Row<'made_constants'>[];
  readonly bound: readonly Row<'bound_constants'>[];
  /** The parents other files' classes name, or with `keepsLinks` every edge still right. */
  readonly edges: readonly (Row<'edges'> & { readonly rowid: number })[];
  /** Empty without `keepsLinks`. */
  readonly reads: readonly Row<'chain_reads'>[];
  /** Empty without `keepsLinks`. */
  readonly stars: readonly Row<'re_export_files'>[];
}

/**
 * Reads what other files store about the rows of `fileId`. Call before they are deleted.
 * With `keepsLinks` it also reads their calls and re-exports, and of the calls keeps those it says are still right.
 */
export async function readStoredTypePointers(db: Db, fileId: number, { keepsLinks }: { readonly keepsLinks: StillRight | undefined }): Promise<StoredTypePointers> {
  const everyLink = keepsLinks !== undefined;
  const ownRows = db.selectFrom('symbols').select('id').where('file_id', '=', fileId);
  const members = await db.selectFrom('member_types').selectAll().where('type_id', 'in', ownRows).where('owner_id', 'not in', ownRows).execute();
  const constants = await db.selectFrom('constant_types').selectAll().where('type_id', 'in', ownRows).where('file_id', '!=', fileId).execute();
  // One query for each of the two rows a made constant names, so that each goes by its own index (D195).
  const byMaker = await db.selectFrom('made_constants').selectAll().where('maker_id', 'in', ownRows).where('file_id', '!=', fileId).execute();
  const byType = await db.selectFrom('made_constants').selectAll().where('type_id', 'in', ownRows).where('file_id', '!=', fileId).execute();
  const made = [...new Map([...byMaker, ...byType].map((row) => [`${String(row.file_id)} ${row.name}`, row])).values()];
  const bound = await db.selectFrom('bound_constants').selectAll().where('type_id', 'in', ownRows).where('file_id', '!=', fileId).execute();
  const edges = await db
    .selectFrom('edges')
    .selectAll()
    .select(sql<number>`rowid`.as('rowid'))
    .where('to_id', 'in', ownRows)
    .where('from_id', 'not in', ownRows)
    .$if(!everyLink, (qb) => qb.where('edge_type', 'in', [...PARENT_EDGE_TYPES, EdgeType.IMPLEMENTS]))
    .execute();
  const reads = !everyLink ? [] : await db.selectFrom('chain_reads').selectAll().where('to_id', 'in', ownRows).where('from_file_id', '!=', fileId).execute();
  const stars = !everyLink ? [] : await db.selectFrom('re_export_files').selectAll().where('to_file_id', '=', fileId).where('from_file_id', '!=', fileId).execute();

  const isEmpty = [members, constants, made, bound, edges, reads].every((rows) => rows.length === 0);
  const targets = isEmpty ? new Map<number, Target>() : await readTargets(db, fileId);
  // A parent goes back whatever changed, as it always did. Of the rest, what points at a changed declaration is dropped.
  const isStillRight = (id: number): boolean => {
    const target = targets.get(id);
    return target !== undefined && keepsLinks?.(target.name) === true;
  };
  const parents: ReadonlySet<string> = new Set([...PARENT_EDGE_TYPES, EdgeType.IMPLEMENTS]);
  return {
    targets, members, constants, made, bound, stars,
    edges: edges.filter((edge) => parents.has(edge.edge_type) || isStillRight(edge.to_id)),
    reads: reads.filter((read) => isStillRight(read.to_id)),
  };
}

/** Points the rows in `pointers` at the new rows of the same file, now `fileId`. Call after its symbols are inserted. */
export async function restoreStoredTypePointers(db: Db, pointers: StoredTypePointers, fileId: number): Promise<void> {
  for (const batch of chunkRowsForSqlite(pointers.stars.map((row) => ({ ...row, to_file_id: fileId })))) {
    await db.insertInto('re_export_files').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
  if (pointers.targets.size === 0) return;
  const key = ({ name, kind, nth }: Target): string => `${kind} ${name} ${String(nth)}`;
  const current = new Map([...(await readTargets(db, fileId))].map(([id, target]) => [key(target), id]));

  /** The row `id` is now, itself if it belongs to a file not re-written, or undefined if it is declared no more. */
  const moved = (id: number): number | undefined => {
    const target = pointers.targets.get(id);
    return target === undefined ? id : current.get(key(target));
  };
  const withType = <T extends { readonly type_id: number }>(rows: readonly T[]): T[] =>
    rows.flatMap((row) => {
      const type_id = moved(row.type_id);
      return type_id === undefined ? [] : [{ ...row, type_id }];
    });

  for (const batch of chunkRowsForSqlite(withType(pointers.members))) {
    await db.insertInto('member_types').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
  // The delete keeps a constant's row, since the file does export the name, and clears its type.
  for (const { file_id, name, type_id } of pointers.constants) {
    const type = type_id === null ? undefined : moved(type_id);
    if (type === undefined) continue;
    await db.updateTable('constant_types').set({ type_id: type }).where('file_id', '=', file_id).where('name', '=', name).execute();
  }
  const made = withType(pointers.made).flatMap((row) => {
    const maker_id = moved(row.maker_id);
    return maker_id === undefined ? [] : [{ ...row, maker_id }];
  });
  for (const batch of chunkRowsForSqlite(made)) {
    await db.insertInto('made_constants').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
  for (const batch of chunkRowsForSqlite(withType(pointers.bound))) {
    await db.insertInto('bound_constants').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
  const reads = pointers.reads.flatMap((row) => {
    const to_id = moved(row.to_id);
    return to_id === undefined ? [] : [{ ...row, to_id }];
  });
  for (const batch of chunkRowsForSqlite(reads)) {
    await db.insertInto('chain_reads').values(batch).onConflict((oc) => oc.doNothing()).execute();
  }
  // A type's parents are read in the order it names them, which is the order of
  // their rowids. Each edge goes back under the one it had: at the end of the
  // table it would come after a parent written later, whose member of the same
  // name would then be taken as the one inherited. The rowid is free, since
  // nothing is inserted between the delete and this in the one transaction.
  for (const { rowid, from_id, to_id, edge_type, resolution, call_line, context, one_of } of pointers.edges) {
    const target = moved(to_id);
    if (target === undefined) continue;
    await sql`INSERT INTO edges (rowid, from_id, to_id, edge_type, resolution, call_line, context, one_of)
      VALUES (${rowid}, ${from_id}, ${target}, ${edge_type}, ${resolution}, ${call_line}, ${context}, ${one_of})`.execute(db);
  }
}
