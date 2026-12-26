import { WHOLE_MODULE, type EdgeRecord, type ImportRecord } from '../ast/types.js';
import { sql } from 'kysely';
import { EdgeType, PARENT_EDGE_TYPES, type Db } from './db.js';
import { pathPrefixUpperBound } from './path-range.js';
import { chunkRowsForSqlite, chunkValuesForSqlite } from './sqliteBatch.js';
import { fieldNamesOf } from './class-fields.js';
import { namesExportedAs } from './exported-as.js';

// ---------------------------------------------------------------------------
// Which files must be resolved again after other files changed what they
// export (D084; adr/proposals/incremental-graph-correctness, M3b).
//
// A file's edges are resolved against what the files it imports from export at
// that moment. When one of those files later gains, loses or re-points a name,
// the importer is not re-written — its own content did not change — so its
// edges stay as they were. The functions here work out which names changed and
// which files import them.
//
// An `export { a as b }` is found through the `reexport_aliases` table (D112).
// ---------------------------------------------------------------------------

/** What other files can see of one file. */
export interface ExportSurface {
  /**
   * `name|kind` of every declared symbol, members included (`Class.method`),
   * and of every field of a class, which has no symbol (`Class.field|field`,
   * or `|static field`): a field appearing changes what a call of that name
   * on the class reaches as a method does (D115). A static member is
   * `|static <kind>`: one that changes side keeps its name and kind and
   * changes which calls reach it (D118). A declaration the file does not
   * export is `|private <kind>`: an import means it only once it is exported
   * (D120). A name the file exports that has no row is `|constant`: what an
   * import of it means changes when it appears or goes, as for a declaration
   * (D190).
   */
  readonly declared: ReadonlySet<string>;
  /** Names the file re-exports by name (`export { x } from`). */
  readonly markers: ReadonlySet<string>;
  /** Paths the file re-exports with `export *`. */
  readonly starTargets: ReadonlySet<string>;
  /**
   * `name|module` of every name the file exports as all of a module (`export *
   * as ns from`, or a namespace import that is then exported). The module is
   * the specifier as written: where it resolves to is the import row's to keep.
   */
  readonly namespaces: ReadonlySet<string>;
}

/** The surface stored for `filePath`, or null when the file has no row. */
export async function readExportSurface(db: Db, filePath: string): Promise<ExportSurface | null> {
  const file = await db.selectFrom('files').select('id').where('path', '=', filePath).executeTakeFirst();
  if (file === undefined) return null;

  const symbols = await db.selectFrom('symbols').select(['name', 'kind', 'fields', 'is_static', 'is_exported', 'is_default_export']).where('file_id', '=', file.id).execute();
  const fields = symbols.flatMap((s) => {
    const names = fieldNamesOf(s.fields);
    return [
      ...names.instance.map((field) => `${s.name}.${field}|field`),
      ...names.static.map((field) => `${s.name}.${field}|static field`),
      // Whether a value of the type must have the field is what an importer reads (`refusesAClass`).
      ...(names.optional ?? []).map((field) => `${s.name}.${field}|optional`),
    ];
  });
  const stars = await db
    .selectFrom('re_export_files as r')
    .innerJoin('files as f', 'f.id', 'r.to_file_id')
    .select('f.path')
    .where('r.from_file_id', '=', file.id)
    .execute();

  const rowless = await db.selectFrom('constant_types').select('name').where('file_id', '=', file.id).execute();

  const importRows = await db.selectFrom('imports').select(['module', 'exported_as']).where('file_id', '=', file.id).where('exported_as', 'is not', null).execute();
  const namespaces = importRows.flatMap((row) => namesExportedAs(row.exported_as).map((name) => `${name}|${row.module}`));

  return {
    namespaces: new Set(namespaces),
    declared: new Set([...symbols.filter((s) => s.kind !== 'export').map((s) => `${s.name}|${s.is_exported === 1 ? '' : 'private '}${s.is_default_export === 1 ? 'default ' : ''}${s.is_static === 1 ? 'static ' : ''}${s.kind}`), ...fields, ...rowless.map((row) => `${row.name}|constant`)]),
    markers: new Set(symbols.filter((s) => s.kind === 'export').map((s) => s.name)),
    starTargets: new Set(stars.map((s) => s.path)),
  };
}

/**
 * `surface` with the names `records` say the file exports with no row
 * (`TypedMember.constant`), as `readExportSurface` gives them once the
 * records are stored: a file just written has its rows and not these yet.
 */
export function withRowlessNames(surface: ExportSurface | null, records: readonly EdgeRecord[]): ExportSurface | null {
  if (surface === null) return null;
  const rows = new Set([...[...surface.declared].filter((entry) => !entry.includes('|private ')).map((entry) => entry.slice(0, entry.lastIndexOf('|'))), ...surface.markers]);
  const rowless = records.flatMap((record) => (record.member?.constant === true && !rows.has(record.member.name) ? [`${record.member.name}|constant`] : []));
  return { ...surface, declared: new Set([...surface.declared, ...rowless]) };
}

function symmetricDifference(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  return [...[...a].filter((v) => !b.has(v)), ...[...b].filter((v) => !a.has(v))];
}

/** A `declared` entry of a row flagged as its file's default export. */
const IS_DEFAULT_ENTRY = /\|(?:private )?default /;

const EMPTY_SURFACE: ExportSurface = { declared: new Set(), markers: new Set(), starTargets: new Set(), namespaces: new Set() };

/**
 * The names whose meaning to an importer may differ between two surfaces of
 * one file, and the star targets that were added or dropped. Null stands for
 * "the file does not exist".
 *
 * A declaration counts when it appears, disappears or changes kind. A named
 * re-export counts whenever the file was re-written at all: the marker row
 * records the name and not where it points, so a re-pointed one cannot be told
 * from an untouched one.
 */
export function changedExports(
  before: ExportSurface | null,
  after: ExportSurface | null,
): { readonly names: string[]; readonly starTargets: string[] } {
  const from = before ?? EMPTY_SURFACE;
  const to = after ?? EMPTY_SURFACE;
  const changed = symmetricDifference(from.declared, to.declared);
  const declared = changed.map((entry) => entry.slice(0, entry.lastIndexOf('|')));
  // A default export is imported and re-exported as `default`, never by the
  // name of its declaration, so that is the name its importers are found by
  // when it appears, goes or moves to another declaration (D148).
  const defaults = changed.some((entry) => IS_DEFAULT_ENTRY.test(entry)) ? ['default'] : [];
  // A namespace the file exports counts when it appears, goes, or is all of
  // another module.
  const namespaces = symmetricDifference(from.namespaces, to.namespaces).map((entry) => entry.slice(0, entry.lastIndexOf('|')));
  return {
    names: [...new Set([...declared, ...defaults, ...namespaces, ...from.markers, ...to.markers])],
    starTargets: symmetricDifference(from.starTargets, to.starTargets),
  };
}

async function loadStarRows(db: Db): Promise<{ from: string; to: string }[]> {
  return db
    .selectFrom('re_export_files as r')
    .innerJoin('files as from_f', 'from_f.id', 'r.from_file_id')
    .innerJoin('files as to_f', 'to_f.id', 'r.to_file_id')
    .select(['from_f.path as from', 'to_f.path as to'])
    .execute();
}

/** `start` and everything reachable from it along `next`. */
function closure(start: Iterable<string>, next: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set(start);
  const queue = [...seen];
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    for (const neighbour of next.get(path) ?? []) {
      if (seen.has(neighbour)) continue;
      seen.add(neighbour);
      queue.push(neighbour);
    }
  }
  return seen;
}

function adjacency(rows: readonly { from: string; to: string }[], reversed: boolean): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const [key, value] = reversed ? [row.to, row.from] : [row.from, row.to];
    const list = map.get(key);
    if (list === undefined) map.set(key, [value]);
    else list.push(value);
  }
  return map;
}

/**
 * Every name stored for `paths` and for the files they reach through
 * `export *`: the names a barrel gains or loses when one of `paths` is added
 * to or dropped from its star re-exports.
 */
export async function namesExportedThrough(db: Db, paths: readonly string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const reached = closure(paths, adjacency(await loadStarRows(db), false));
  const names = new Set<string>();
  for (const batch of chunkValuesForSqlite([...reached])) {
    const rows = await db
      .selectFrom('symbols as s')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select('s.name')
      .distinct()
      .where('f.path', 'in', batch)
      .execute();
    for (const row of rows) names.add(row.name);
    const rowless = await db
      .selectFrom('constant_types as c')
      .innerJoin('files as f', 'f.id', 'c.file_id')
      .select('c.name')
      .distinct()
      .where('f.path', 'in', batch)
      .execute();
    for (const row of rowless) names.add(row.name);
  }
  return [...names];
}

/**
 * Whether an import row binds a namespace (`import * as ns`, with or without a
 * default beside it): its file can call any name of the module as `ns.name`.
 */
function bindsWholeModule(aliasesJson: string | null): boolean {
  if (aliasesJson === null) return false;
  try {
    const aliases: unknown = JSON.parse(aliasesJson);
    return typeof aliases === 'object' && aliases !== null && Object.values(aliases).includes(WHOLE_MODULE);
  } catch {
    return false; // malformed row binds nothing
  }
}

/** The constants bound to a member with one of `members` as its name (`const run = tool.run.bind(tool)`), of whatever class. */
export async function findConstantsBoundTo(db: Db, members: Iterable<string>): Promise<{ path: string; name: string }[]> {
  const found: { path: string; name: string }[] = [];
  for (const batch of chunkValuesForSqlite([...members])) {
    found.push(...await db.selectFrom('bound_constants as c').innerJoin('files as f', 'f.id', 'c.file_id').select(['f.path', 'c.name']).where('c.member', 'in', batch).execute());
  }
  return found;
}

export interface ImporterQuery {
  /** Names that changed, as stored: `fn`, `Class`, `Class.method`. */
  readonly names: readonly string[];
  /** Paths of the files that changed, were deleted, or lost edges this run. */
  readonly sources: readonly string[];
}

/**
 * Paths of the files to resolve again: those that re-export one of `names` by
 * name, and those that import one from a source or from a barrel that reaches
 * a source — by name, or as a whole (`import * as ns`).
 *
 * Call it once the star rows of every re-written file are back in place; the
 * barrels are found by walking them.
 */
export async function findImportersOfNames(db: Db, query: ImporterQuery): Promise<string[]> {
  if (query.names.length === 0) return [];
  // An import names the class, never the member: `Base.run` is reached by a
  // file that imports `Base`.
  const imported = new Set(query.names.map((name) => name.split('.', 1)[0] ?? name));

  // A name re-exported under another (`export { a as b }`) is imported as the
  // other, and that one may be re-exported under a third (D112).
  const found = new Set<string>();
  for (let fresh = [...imported]; fresh.length > 0; ) {
    const next: string[] = [];
    for (const batch of chunkValuesForSqlite(fresh)) {
      const rows = await db
        .selectFrom('reexport_aliases as a')
        .innerJoin('files as f', 'f.id', 'a.file_id')
        .select(['f.path', 'a.exported_name'])
        .where('a.source_name', 'in', batch)
        .execute();
      for (const row of rows) {
        found.add(row.path);
        if (imported.has(row.exported_name)) continue;
        imported.add(row.exported_name);
        next.push(row.exported_name);
      }
    }
    fresh = next;
  }
  for (const batch of chunkValuesForSqlite([...imported])) {
    const rows = await db
      .selectFrom('symbols as s')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select('f.path')
      .distinct()
      .where('s.kind', '=', 'export')
      .where('s.name', 'in', batch)
      .execute();
    for (const row of rows) found.add(row.path);
  }

  const barrelsOf = adjacency(await loadStarRows(db), true);
  let reach = closure([...query.sources, ...found], barrelsOf);
  // A file that exports all of a module under a name (`exported_as`) passes
  // every change of the module on as a change of that name: `ns.f()` in a file
  // importing `ns` from it reaches what the module exports as `f`. So when the
  // module is in reach, the name counts as changed and the exporting file as a
  // source, and the same again from there. A row whose module matched no file
  // is taken too: the file it was waiting for may be the one that changed, and
  // the row says so only once its own file has been resolved again.
  const namespaceRows = await db
    .selectFrom('imports as i')
    .innerJoin('files as f', 'f.id', 'i.file_id')
    .select(['f.path', 'i.exported_as', 'i.resolved_path'])
    .where('i.exported_as', 'is not', null)
    .where('i.is_external', '=', 0)
    .execute();
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of namespaceRows) {
      if (row.resolved_path !== null && !reach.has(row.resolved_path)) continue;
      for (const name of namesExportedAs(row.exported_as)) {
        if (imported.has(name) && reach.has(row.path)) continue;
        imported.add(name);
        found.add(row.path);
        grew = true;
      }
    }
    if (grew) reach = closure([...query.sources, ...found], barrelsOf);
  }
  // A row that lists no name is `import * as ns` or an import for its effect.
  // The first can call any of the names as `ns.name`. A row written since the
  // local name is kept says which it is (`bindsWholeModule`, D166); one written
  // before does not, so a row with no name is resolved again either way.
  const namesAny = (symbolsJson: string): boolean => {
    try {
      const symbols = JSON.parse(symbolsJson) as string[];
      return symbols.length === 0 || symbols.some((symbol) => imported.has(symbol));
    } catch {
      return false; // malformed row names nothing
    }
  };

  for (const batch of chunkValuesForSqlite([...reach])) {
    const rows = await db
      .selectFrom('imports as i')
      .innerJoin('files as f', 'f.id', 'i.file_id')
      .select(['f.path', 'i.symbols', 'i.aliases'])
      .where('i.resolved_path', 'in', batch)
      .execute();
    for (const row of rows) if (namesAny(row.symbols) || bindsWholeModule(row.aliases)) found.add(row.path);
  }
  return [...found];
}

// ---------------------------------------------------------------------------
// Which classes extend which (adr/proposals/inherited-call-edges, M3a)
//
// A call of a member a class inherits is resolved by following stored
// `EXTENDS` edges upward. So where it lands depends on every class above the
// receiver's, and a file two classes away from the one that changed holds
// neither an edge into it nor an import of it.
// ---------------------------------------------------------------------------

/** A class or interface, named the way it is in two indexes of the same source. */
export interface ClassRef {
  readonly path: string;
  readonly name: string;
}

/** A parent of a row, and the kind of edge that says so. */
export interface ParentRef extends ClassRef {
  readonly edgeType: string;
}

/**
 * Rows with a stored parent edge, and their parents in the order they are
 * written. A parent with no row is there as the row itself, under
 * `UNPLACED_PARENT`. Keyed by `classKey`.
 */
export type Hierarchy = ReadonlyMap<string, { readonly child: ClassRef; readonly parents: readonly ParentRef[] }>;

export function classKey(ref: ClassRef): string {
  return `${ref.path}\n${ref.name}`;
}

/** The stored parent edges of the classes declared in `paths`. Read before a write to know what the write removes. */
export async function readParents(db: Db, paths: readonly string[]): Promise<Map<string, { child: ClassRef; parents: ParentRef[] }>> {
  const read = new Map<string, { child: ClassRef; parents: ParentRef[] }>();
  for (const batch of chunkValuesForSqlite(paths)) {
    const rows = await db
      .selectFrom('files as child_f')
      .innerJoin('symbols as child', 'child.file_id', 'child_f.id')
      .innerJoin('edges as e', 'e.from_id', 'child.id')
      .innerJoin('symbols as parent', 'parent.id', 'e.to_id')
      .innerJoin('files as parent_f', 'parent_f.id', 'parent.file_id')
      .select(['child_f.path as childPath', 'child.name as childName', 'parent_f.path as parentPath', 'parent.name as parentName', 'e.edge_type as edgeType'])
      .where('child_f.path', 'in', batch)
      .where('e.edge_type', 'in', [...PARENT_EDGE_TYPES, EdgeType.UNPLACED_PARENT])
      .orderBy(sql`e.rowid`)
      .execute();
    for (const row of rows) {
      const child = { path: row.childPath, name: row.childName };
      const entry = read.get(classKey(child)) ?? { child, parents: [] };
      entry.parents.push({ path: row.parentPath, name: row.parentName, edgeType: row.edgeType });
      read.set(classKey(child), entry);
    }
  }
  return read;
}

/**
 * The classes whose parents differ between two readings: another parent, the
 * same ones in another order, or under another kind of edge. Each of the three
 * changes what a walk up from the class finds (`memberAbove`), so none of them
 * is put aside by sorting or by comparing the names alone (D176).
 */
export function classesWithChangedParents(before: Hierarchy, after: Hierarchy): ClassRef[] {
  const parentsIn = (hierarchy: Hierarchy, key: string): string =>
    (hierarchy.get(key)?.parents ?? []).map((parent) => `${parent.edgeType}\n${classKey(parent)}`).join('\n\n');
  const changed: ClassRef[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (parentsIn(before, key) === parentsIn(after, key)) continue;
    const entry = before.get(key) ?? after.get(key);
    if (entry !== undefined) changed.push(entry.child);
  }
  return changed;
}

/**
 * `classes`, and every class that extends one of them, directly or not.
 *
 * One reading is enough even though a write removes the edges into the file
 * it re-writes: a class that lost an edge that way is one whose parents
 * changed, so the caller already has it in `classes`.
 */
export async function findClassesAtOrBelow(db: Db, classes: readonly ClassRef[]): Promise<ClassRef[]> {
  const found = new Map(classes.map((ref) => [classKey(ref), ref]));
  for (let level = [...found.values()]; level.length > 0; ) {
    const below: ClassRef[] = [];
    const wanted = new Set(level.map(classKey));
    for (const names of chunkValuesForSqlite([...new Set(level.map((ref) => ref.name))])) {
      const rows = await db
        .selectFrom('symbols as parent')
        .innerJoin('files as parent_f', 'parent_f.id', 'parent.file_id')
        .innerJoin('edges as e', 'e.to_id', 'parent.id')
        .innerJoin('symbols as child', 'child.id', 'e.from_id')
        .innerJoin('files as child_f', 'child_f.id', 'child.file_id')
        .select(['parent_f.path as parentPath', 'parent.name as parentName', 'child_f.path as path', 'child.name as name'])
        .distinct()
        .where('parent.name', 'in', names)
        .where('e.edge_type', 'in', [...PARENT_EDGE_TYPES, EdgeType.UNPLACED_PARENT])
        .execute();
      for (const { parentPath, parentName, path, name } of rows) {
        const child = { path, name };
        if (!wanted.has(classKey({ path: parentPath, name: parentName })) || found.has(classKey(child))) continue;
        found.set(classKey(child), child);
        below.push(child);
      }
    }
    level = below;
  }
  return [...found.values()];
}

// ---------------------------------------------------------------------------
// What a member is declared to be, and which files read it in a chain
// (adr/proposals/checker-widening, "The declared type of a member, stored")
//
// A call through a chain (`a.b.m()`) is placed by reading `member_types` rows
// that other files own. A file resolved again without being written can
// change its own (a type it names now has a row), and the caller, which
// neither imports that file nor holds an edge into it, is found by the
// `chain_reads` row it left on the owner.
// ---------------------------------------------------------------------------

/**
 * What each row stores about its members, as text that is the same in two
 * indexes of the same source. Keyed by `classKey` of the owner. A constant a
 * file exports is an owner too, of the one type it is declared with: it has
 * no row, and is told apart by `isConstant`.
 */
export type MemberTypes = ReadonlyMap<string, StoredTypes>;

/** One entry of `MemberTypes`. */
export interface StoredTypes {
  readonly owner: ClassRef;
  readonly members: string;
  readonly isConstant: boolean;
}

/** The stored member types of every owner declared in `paths`, and the types of the constants they export. */
export async function readMemberTypes(db: Db, paths: readonly string[]): Promise<Map<string, { owner: ClassRef; members: string; isConstant: boolean }>> {
  const read = new Map<string, { owner: ClassRef; members: string; isConstant: boolean }>();
  for (const batch of chunkValuesForSqlite(paths)) {
    const rows = await db
      .selectFrom('member_types as m')
      .innerJoin('symbols as owner', 'owner.id', 'm.owner_id')
      .innerJoin('files as owner_f', 'owner_f.id', 'owner.file_id')
      .innerJoin('symbols as type', 'type.id', 'm.type_id')
      .innerJoin('files as type_f', 'type_f.id', 'type.file_id')
      .select(['owner_f.path as ownerPath', 'owner.name as ownerName', 'm.member', 'm.is_static', 'm.is_call', 'm.awaited', 'm.is_self', 'm.argument', 'm.type_argument', 'type_f.path as typePath', 'type.name as typeName'])
      .where('owner_f.path', 'in', batch)
      .orderBy('m.member')
      .orderBy('m.is_static')
      .orderBy('m.is_call')
      .orderBy('type_f.path')
      .orderBy('type.name')
      .execute();
    for (const row of rows) {
      const owner = { path: row.ownerPath, name: row.ownerName };
      const entry = read.get(classKey(owner)) ?? { owner, members: '', isConstant: false };
      entry.members += `${row.member}\n${String(row.is_static)}${String(row.is_call)}${String(row.awaited)}${String(row.is_self)}${row.argument === null ? '' : `(${String(row.argument)})`}${row.type_argument === null ? '' : `<${String(row.type_argument)}>`}\n${row.typePath}\n${row.typeName}\n\n`;
      read.set(classKey(owner), entry);
    }
    const constants = await db
      .selectFrom('constant_types as c')
      .innerJoin('files as owner_f', 'owner_f.id', 'c.file_id')
      .innerJoin('symbols as type', 'type.id', 'c.type_id')
      .innerJoin('files as type_f', 'type_f.id', 'type.file_id')
      .select(['owner_f.path as ownerPath', 'c.name', 'type_f.path as typePath', 'type.name as typeName'])
      .where('owner_f.path', 'in', batch)
      .execute();
    for (const row of constants) {
      const owner = { path: row.ownerPath, name: row.name };
      // Told apart by the key as well: an interface of the constant's name is an owner too.
      read.set(`${classKey(owner)}\0constant`, { owner, members: `${row.typePath}\n${row.typeName}`, isConstant: true });
    }
    // A constant made by a call is found as any constant is, by its
    // importers: it has no row either. Its own key, since the same name may
    // be a constant with a stored type in another index of the file.
    const made = await db
      .selectFrom('made_constants as c')
      .innerJoin('files as owner_f', 'owner_f.id', 'c.file_id')
      .innerJoin('symbols as maker', 'maker.id', 'c.maker_id')
      .innerJoin('files as maker_f', 'maker_f.id', 'maker.file_id')
      .innerJoin('symbols as type', 'type.id', 'c.type_id')
      .innerJoin('files as type_f', 'type_f.id', 'type.file_id')
      .select(['owner_f.path as ownerPath', 'c.name', 'c.is_exported', 'maker_f.path as makerPath', 'maker.name as makerName', 'type_f.path as typePath', 'type.name as typeName'])
      .where('owner_f.path', 'in', batch)
      .execute();
    for (const row of made) {
      const owner = { path: row.ownerPath, name: row.name };
      read.set(`${classKey(owner)}\0made`, { owner, members: `${String(row.is_exported)}\n${row.makerPath}\n${row.makerName}\n${row.typePath}\n${row.typeName}`, isConstant: true });
    }
    // And a constant bound to a method, by the same reasoning.
    const bound = await db
      .selectFrom('bound_constants as c')
      .innerJoin('files as owner_f', 'owner_f.id', 'c.file_id')
      .innerJoin('symbols as type', 'type.id', 'c.type_id')
      .innerJoin('files as type_f', 'type_f.id', 'type.file_id')
      .select(['owner_f.path as ownerPath', 'c.name', 'c.is_exported', 'c.member', 'type_f.path as typePath', 'type.name as typeName'])
      .where('owner_f.path', 'in', batch)
      .execute();
    for (const row of bound) {
      const owner = { path: row.ownerPath, name: row.name };
      read.set(`${classKey(owner)}\0bound`, { owner, members: `${String(row.is_exported)}\n${row.member}\n${row.typePath}\n${row.typeName}`, isConstant: true });
    }
  }
  return read;
}

/** The owners whose stored member types differ between two readings, and the constants whose type does. */
export function ownersWithChangedMemberTypes(before: MemberTypes, after: MemberTypes): { owners: ClassRef[]; constants: ClassRef[] } {
  const owners: ClassRef[] = [];
  const constants: ClassRef[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(key)?.members === after.get(key)?.members) continue;
    const entry = before.get(key) ?? after.get(key);
    if (entry !== undefined) (entry.isConstant ? constants : owners).push(entry.owner);
  }
  return { owners, constants };
}

/** Paths of the files that placed a chained call by reading one of `rows`. */
export async function findChainReaders(db: Db, rows: readonly ClassRef[]): Promise<string[]> {
  const readers = new Set<string>();
  const namesByPath = new Map<string, Set<string>>();
  for (const ref of rows) namesByPath.set(ref.path, (namesByPath.get(ref.path) ?? new Set()).add(ref.name));
  for (const [path, names] of namesByPath) {
    for (const batch of chunkValuesForSqlite([...names])) {
      const found = await db
        .selectFrom('chain_reads as r')
        .innerJoin('symbols as to_s', 'to_s.id', 'r.to_id')
        .innerJoin('files as to_f', 'to_f.id', 'to_s.file_id')
        .innerJoin('files as from_f', 'from_f.id', 'r.from_file_id')
        .select('from_f.path')
        .distinct()
        .where('to_f.path', '=', path)
        .where('to_s.name', 'in', batch)
        .execute();
      for (const row of found) readers.add(row.path);
    }
  }
  return [...readers];
}

/**
 * Paths of the files with an import that resolved to one of `paths`, whatever
 * it names.
 *
 * For a file that is gone, or that a new file now stands in front of: where
 * such an import points has changed although no name did. An importer that
 * names nothing the file exported holds no edge into it and is found by no
 * name, and its import row would go on pointing at the old file (D093).
 */
export async function findImportersOfFiles(db: Db, paths: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const batch of chunkValuesForSqlite(paths)) {
    const rows = await db
      .selectFrom('imports as i')
      .innerJoin('files as f', 'f.id', 'i.file_id')
      .select('f.path')
      .distinct()
      .where('i.resolved_path', 'in', batch)
      .execute();
    for (const row of rows) found.add(row.path);
  }
  return [...found];
}

/**
 * Paths of the files with an import of a module inside the project that
 * matched no file. When a file is added, any of them may be importing it,
 * whether or not it exports the name they ask for (D093). Few files have one:
 * 15 of 13,985 on n8n.
 */
export async function listFilesWithUnresolvedImports(db: Db): Promise<string[]> {
  const rows = await db
    .selectFrom('imports as i')
    .innerJoin('files as f', 'f.id', 'i.file_id')
    .select('f.path')
    .distinct()
    .where('i.resolved_path', 'is', null)
    .where('i.is_external', '=', 0)
    .execute();
  return rows.map((row) => row.path);
}

/**
 * Paths of the files holding an `export *` of a relative path that matched no indexed
 * file. When a file is added, any of them may be the barrel that names it. The ones
 * through an alias or of a package are found by `reachedByName`.
 */
export async function listFilesWithUnresolvedStars(db: Db): Promise<string[]> {
  const rows = await db
    .selectFrom('star_reexport_unresolved as u')
    .innerJoin('files as f', 'f.id', 'u.file_id')
    .select('f.path')
    .distinct()
    .where('u.module', 'like', '.%')
    .execute();
  return rows.map((row) => row.path);
}

/**
 * Paths of the indexed files that a file in `addedPaths` now stands in front
 * of when a specifier is resolved (D091).
 *
 * `./x` resolves to `x.ts` before `x/index.ts`, and `./x.js` to `x.ts` before
 * `x.js`. So adding `x.ts` moves every import of the other two to it, although
 * neither changed and no import of them was unresolved. The files returned are
 * the ones whose importers have to be resolved again: the same name with
 * another extension, and an `index` file in a directory of that name. That is
 * wider than the resolver's own order, which costs a few files resolved again
 * for nothing and cannot miss one.
 */
export async function findFilesShadowedBy(db: Db, addedPaths: readonly string[]): Promise<string[]> {
  const shadowed = new Set<string>();
  for (const added of addedPaths) {
    const stem = added.replace(/\.[^./]+$/, '');
    const rows = await db
      .selectFrom('files')
      .select('path')
      .where('path', '>=', stem)
      .where('path', '<', pathPrefixUpperBound(stem))
      .execute();
    for (const { path } of rows) {
      if (path === added) continue;
      const rest = path.slice(stem.length);
      const sameNameOtherExtension = rest.startsWith('.') && !rest.includes('/');
      const directoryIndex = rest.startsWith('/index.') && !rest.slice('/index.'.length).includes('/');
      if (sameNameOtherExtension || directoryIndex) shadowed.add(path);
    }
  }
  return [...shadowed];
}

/**
 * Replaces the stored import rows of `filePath` with `imports`.
 *
 * A file resolved again has to be resolved against where its specifiers point
 * now: a specifier that matched no file when the row was written may match one
 * created since, and one that matched a file since deleted matches nothing.
 */
export async function replaceImports(db: Db, filePath: string, imports: readonly ImportRecord[]): Promise<void> {
  const file = await db.selectFrom('files').select('id').where('path', '=', filePath).executeTakeFirst();
  if (file === undefined) return;
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom('imports').where('file_id', '=', file.id).execute();
    const rows = imports.map((imp) => ({
      file_id: file.id,
      module: imp.module,
      symbols: JSON.stringify(imp.symbols),
      aliases: imp.aliases === undefined ? null : JSON.stringify(imp.aliases),
      exported_as: imp.exportedAs === undefined ? null : JSON.stringify(imp.exportedAs),
      is_external: imp.isExternal ? (1 as const) : (0 as const),
      resolved_path: imp.resolvedPath,
    }));
    for (const batch of chunkRowsForSqlite(rows)) await trx.insertInto('imports').values(batch).execute();
  });
}

// ---------------------------------------------------------------------------
// The files still waiting (`edge_repair_pending`)
// ---------------------------------------------------------------------------

/**
 * Records `paths` as waiting to be resolved again. A path with no `files` row
 * is ignored, and one already recorded stays recorded once.
 */
export async function markEdgeRepairsPending(db: Db, paths: readonly string[]): Promise<void> {
  for (const batch of chunkValuesForSqlite(paths)) {
    const files = await db.selectFrom('files').select('id').where('path', 'in', batch).execute();
    if (files.length === 0) continue;
    await db
      .insertInto('edge_repair_pending')
      .values(files.map((file) => ({ file_id: file.id })))
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
}

/**
 * Records that `path` was written and that the files importing it have not been
 * looked for yet. Commit it with the write: until those files are on the list
 * themselves, this is the only trace that they may be out of date (D327).
 */
export async function markUnannounced(db: Db, path: string): Promise<void> {
  const file = await db.selectFrom('files').select('id').where('path', '=', path).executeTakeFirst();
  if (file === undefined) return;
  await db
    .insertInto('edge_repair_pending')
    .values({ file_id: file.id, unannounced: 1 })
    .onConflict((oc) => oc.column('file_id').doUpdateSet({ unannounced: 1 }))
    .execute();
}

/** {@link markUnannounced} for every file, before a run that writes them all. */
export async function markAllUnannounced(db: Db): Promise<void> {
  await db.deleteFrom('edge_repair_pending').execute();
  await db
    .insertInto('edge_repair_pending')
    .columns(['file_id', 'unannounced'])
    .expression((eb) => eb.selectFrom('files').select((s) => ['id', s.lit(1).as('unannounced')]))
    .execute();
}

/** Undoes {@link markUnannounced} once the files importing `paths` are on the list. The paths stay on it. */
export async function markAnnounced(db: Db, paths: readonly string[]): Promise<void> {
  for (const batch of chunkValuesForSqlite(paths)) {
    await db
      .updateTable('edge_repair_pending')
      .set({ unannounced: 0 })
      .where('file_id', 'in', (qb) => qb.selectFrom('files').select('id').where('path', 'in', batch))
      .execute();
  }
}

/** Paths of the waiting files recorded by {@link markUnannounced}. */
export async function listUnannouncedFiles(db: Db): Promise<string[]> {
  const rows = await db
    .selectFrom('edge_repair_pending as p')
    .innerJoin('files as f', 'f.id', 'p.file_id')
    .select('f.path')
    .where('p.unannounced', '=', 1)
    .orderBy('f.path')
    .execute();
  return rows.map((row) => row.path);
}

/** Removes `paths` from the waiting list, once each has been resolved again. */
export async function clearEdgeRepairsPending(db: Db, paths: readonly string[]): Promise<void> {
  for (const batch of chunkValuesForSqlite(paths)) {
    await db
      .deleteFrom('edge_repair_pending')
      .where('file_id', 'in', (qb) => qb.selectFrom('files').select('id').where('path', 'in', batch))
      .execute();
  }
}

/** Paths of the files waiting to be resolved again, in path order. */
export async function listPendingEdgeRepairs(db: Db): Promise<string[]> {
  const rows = await db
    .selectFrom('edge_repair_pending as p')
    .innerJoin('files as f', 'f.id', 'p.file_id')
    .select('f.path')
    .orderBy('f.path')
    .execute();
  return rows.map((row) => row.path);
}

/** How many files are waiting to be resolved again. */
export async function countPendingEdgeRepairs(db: Db): Promise<number> {
  const row = await db
    .selectFrom('edge_repair_pending')
    .select((eb) => eb.fn.countAll<number>().as('count'))
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/**
 * The members of `paths` that re-export anything: by name, by star, or a whole
 * module under a name.
 *
 * Other files resolve through these, so a run resolves all of them before any
 * file that only imports, and never leaves one waiting: an importer resolved
 * against a barrel that is itself out of date would get a wrong edge, and
 * nothing would bring the importer back once the barrel was put right.
 */
export async function findReExporters(db: Db, paths: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const batch of chunkValuesForSqlite(paths)) {
    const byMarker = await db
      .selectFrom('symbols as s')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select('f.path')
      .distinct()
      .where('s.kind', '=', 'export')
      .where('f.path', 'in', batch)
      .execute();
    const byStar = await db
      .selectFrom('re_export_files as r')
      .innerJoin('files as f', 'f.id', 'r.from_file_id')
      .select('f.path')
      .distinct()
      .where('f.path', 'in', batch)
      .execute();
    // A file that exports a namespace is resolved through as a barrel is.
    const byNamespace = await db
      .selectFrom('imports as i')
      .innerJoin('files as f', 'f.id', 'i.file_id')
      .select('f.path')
      .distinct()
      .where('i.exported_as', 'is not', null)
      .where('f.path', 'in', batch)
      .execute();
    for (const row of [...byMarker, ...byStar, ...byNamespace]) found.add(row.path);
  }
  return found;
}
