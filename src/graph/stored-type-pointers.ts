import type { Selectable } from 'kysely';
import { EdgeType, PARENT_EDGE_TYPES, sql, type Db, type MastDatabase } from './db.js';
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
// ---------------------------------------------------------------------------

/** A declaration as text, which stays the same when its row id does not. */
interface Target {
  readonly name: string;
  readonly kind: string;
}

type Row<T extends keyof MastDatabase> = Selectable<MastDatabase[T]>;

export interface StoredTypePointers {
  readonly targets: ReadonlyMap<number, Target>;
  readonly members: readonly Row<'member_types'>[];
  readonly constants: readonly Row<'constant_types'>[];
  readonly made: readonly Row<'made_constants'>[];
  readonly bound: readonly Row<'bound_constants'>[];
  readonly parents: readonly (Row<'edges'> & { readonly rowid: number })[];
}

/** Reads what other files store about the rows of `fileId`. Call before they are deleted. */
export async function readStoredTypePointers(db: Db, fileId: number): Promise<StoredTypePointers> {
  const ownRows = db.selectFrom('symbols').select('id').where('file_id', '=', fileId);
  const members = await db.selectFrom('member_types').selectAll().where('type_id', 'in', ownRows).where('owner_id', 'not in', ownRows).execute();
  const constants = await db.selectFrom('constant_types').selectAll().where('type_id', 'in', ownRows).where('file_id', '!=', fileId).execute();
  // One query for each of the two rows a made constant names, so that each goes by its own index (D195).
  const byMaker = await db.selectFrom('made_constants').selectAll().where('maker_id', 'in', ownRows).where('file_id', '!=', fileId).execute();
  const byType = await db.selectFrom('made_constants').selectAll().where('type_id', 'in', ownRows).where('file_id', '!=', fileId).execute();
  const made = [...new Map([...byMaker, ...byType].map((row) => [`${String(row.file_id)} ${row.name}`, row])).values()];
  const bound = await db.selectFrom('bound_constants').selectAll().where('type_id', 'in', ownRows).where('file_id', '!=', fileId).execute();
  const parents = await db
    .selectFrom('edges')
    .selectAll()
    .select(sql<number>`rowid`.as('rowid'))
    .where('to_id', 'in', ownRows)
    .where('from_id', 'not in', ownRows)
    .where('edge_type', 'in', [...PARENT_EDGE_TYPES, EdgeType.IMPLEMENTS])
    .execute();

  const isEmpty = members.length + constants.length + made.length + bound.length + parents.length === 0;
  const symbols = isEmpty ? [] : await db.selectFrom('symbols').select(['id', 'name', 'kind']).where('file_id', '=', fileId).execute();
  return { targets: new Map(symbols.map(({ id, name, kind }) => [id, { name, kind }])), members, constants, made, bound, parents };
}

/** Points the rows in `pointers` at the new rows of the same file, now `fileId`. Call after its symbols are inserted. */
export async function restoreStoredTypePointers(db: Db, pointers: StoredTypePointers, fileId: number): Promise<void> {
  if (pointers.targets.size === 0) return;
  const key = ({ name, kind }: Target): string => `${kind} ${name}`;
  const current = new Map<string, number>();
  const symbols = await db.selectFrom('symbols').select(['id', 'name', 'kind']).where('file_id', '=', fileId).orderBy('id').execute();
  for (const symbol of symbols) if (!current.has(key(symbol))) current.set(key(symbol), symbol.id);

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
  // A type's parents are read in the order it names them, which is the order of
  // their rowids. Each edge goes back under the one it had: at the end of the
  // table it would come after a parent written later, whose member of the same
  // name would then be taken as the one inherited. The rowid is free, since
  // nothing is inserted between the delete and this in the one transaction.
  for (const { rowid, from_id, to_id, edge_type, resolution, call_line, context, one_of } of pointers.parents) {
    const parent = moved(to_id);
    if (parent === undefined) continue;
    await sql`INSERT INTO edges (rowid, from_id, to_id, edge_type, resolution, call_line, context, one_of)
      VALUES (${rowid}, ${from_id}, ${parent}, ${edge_type}, ${resolution}, ${call_line}, ${context}, ${one_of})`.execute(db);
  }
}
