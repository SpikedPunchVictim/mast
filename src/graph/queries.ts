import type { PartlyReadFiles } from '../ast/types.js';
import { sql } from 'kysely';
import type { Db } from './db.js';
import { EdgeType, SymbolKind } from './db.js';
import { pathPrefixUpperBound } from './path-range.js';
import { declarationBehindLocalAlias, resolveInFileOrReExportChain } from './populate.js';
import type {
  DependencyEntry,
  ImplementorResult,
  TypeContextEntry,
} from '../ast/types.js';

// ---------------------------------------------------------------------------
// Callers (verified set — POTENTIAL_CALL edges via recursive CTE)
// ---------------------------------------------------------------------------

export interface VerifiedCallerRow {
  file_path: string;
  /** The line of the call, or of the caller's declaration for an edge with no call line. */
  line: number;
  /** The line the caller is declared on, which is where its chunk starts. */
  caller_line: number;
  caller_symbol: string;
  context: string;
  resolution: string;
}

/**
 * Returns direct or transitive verified callers of `symbolIds` using a
 * recursive CTE over `POTENTIAL_CALL` edges. Only the verified set; the
 * `potential_matches` (identifier_fts) set is computed in `search/fts.ts`.
 *
 * For a class, the callers of its constructor are callers of the class: a
 * `new X()` edge is stored on `X.constructor` when X declares one (§10.3.1),
 * and "who uses X" has to find it.
 *
 * An edge marked `one_of` is not here, and is not walked through: the call
 * runs one of several declarations and which is not known
 * ({@link queryOneOfCallers}).
 */
export async function queryVerifiedCallers(
  db: Db,
  symbolIds: readonly number[],
  transitive: boolean,
): Promise<VerifiedCallerRow[]> {
  // `line` is the call-site line where available, falling back to the caller
  // symbol's declaration line. `resolution` defaults to 'same_file' only for
  // legacy rows written before the resolution column existed.
  const lineExpr = sql<number>`COALESCE(e.call_line, s.line)`.as('line');
  const contextExpr = sql<string>`COALESCE(e.context, '')`.as('context');
  const resolutionExpr = sql<string>`COALESCE(e.resolution, 'same_file')`.as('resolution');

  // Asked under the name a declaration is exported as (`export { a as b }`),
  // the callers are the declaration's: that is the row they are stored on (D124).
  const targetIds = await Promise.all(symbolIds.map((id) => declarationBehindLocalAlias(db, id)));
  for (const id of [...targetIds]) targetIds.push(...(await constructorIdsOf(db, id)));

  // Direct callers: no CTE needed — simple edge join.
  if (!transitive) {
    return db
      .selectFrom('edges as e')
      .innerJoin('symbols as s', 's.id', 'e.from_id')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select([
        'f.path as file_path',
        lineExpr,
        's.line as caller_line',
        's.name as caller_symbol',
        contextExpr,
        resolutionExpr,
      ])
      .where('e.to_id', 'in', targetIds)
      .where('e.edge_type', '=', EdgeType.POTENTIAL_CALL)
      .where('e.one_of', 'is', null)
      .execute();
  }

  // Transitive callers: recursive CTE walking POTENTIAL_CALL edges. Each hop
  // carries its own call-site metadata so intermediate callers report the line
  // and context of the call they make.
  //
  // A row with `is_caller` 0 is a constructor the walk passes through and not a
  // caller: when a class is reached, what constructs it is stored as a caller
  // of its constructor (D122). It is a row of the walk rather than a second
  // condition on the step so that each step stays one indexed join on `to_id`.
  return db
    .withRecursive('callers', (qb) =>
      // Anchor: direct callers of `symbolIds` and of their constructors.
      qb
        .selectFrom('edges')
        .select(['from_id as id', 'call_line', 'context', 'resolution', sql<number>`1`.as('is_caller')])
        .where('to_id', 'in', targetIds)
        .where('edge_type', '=', EdgeType.POTENTIAL_CALL)
        .where('one_of', 'is', null)
        .union(
          // Recursive step: callers of callers.
          qb
            .selectFrom('edges as e')
            .innerJoin('callers', 'callers.id', 'e.to_id')
            .select([
              'e.from_id as id',
              'e.call_line',
              'e.context',
              'e.resolution',
              sql<number>`1`.as('is_caller'),
            ])
            .where('e.edge_type', '=', EdgeType.POTENTIAL_CALL)
            .where('e.one_of', 'is', null),
        )
        .union(
          // Recursive step: the constructor of a class in the walk.
          qb
            .selectFrom('edges as p')
            .innerJoin('callers', 'callers.id', 'p.from_id')
            .innerJoin('symbols as owner', 'owner.id', 'p.from_id')
            .innerJoin('symbols as member', 'member.id', 'p.to_id')
            .select([
              'member.id as id',
              sql<number | null>`NULL`.as('call_line'),
              sql<string | null>`NULL`.as('context'),
              sql<string | null>`NULL`.as('resolution'),
              sql<number>`0`.as('is_caller'),
            ])
            .where('p.edge_type', '=', EdgeType.PARENT_OF)
            .where(IS_CONSTRUCTOR_OF_OWNER),
        ),
    )
    .selectFrom('symbols as s')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .innerJoin('callers as c', 's.id', 'c.id')
    .select([
      'f.path as file_path',
      sql<number>`COALESCE(c.call_line, s.line)`.as('line'),
      's.line as caller_line',
      's.name as caller_symbol',
      sql<string>`COALESCE(c.context, '')`.as('context'),
      sql<string>`COALESCE(c.resolution, 'same_file')`.as('resolution'),
    ])
    .where('c.is_caller', '=', 1)
    .execute();
}

/** A call that runs one of `one_of` declarations, the one asked about among them. */
export interface OneOfCallerRow {
  file_path: string;
  /** The line of the call. */
  line: number;
  /** The line the caller is declared on, which is where its chunk starts. */
  caller_line: number;
  caller_symbol: string;
  one_of: number;
}

/**
 * The direct callers of `symbolIds` whose call runs one of several
 * declarations: the receiver is declared with a union, and its members
 * declare the method separately. Not verified callers, and never in
 * {@link queryVerifiedCallers}.
 */
export async function queryOneOfCallers(db: Db, symbolIds: readonly number[]): Promise<OneOfCallerRow[]> {
  const targetIds = await Promise.all(symbolIds.map((id) => declarationBehindLocalAlias(db, id)));
  const rows = await db
    .selectFrom('edges as e')
    .innerJoin('symbols as s', 's.id', 'e.from_id')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['f.path as file_path', sql<number>`COALESCE(e.call_line, s.line)`.as('line'), 's.line as caller_line', 's.name as caller_symbol', 'e.one_of'])
    .where('e.to_id', 'in', targetIds)
    .where('e.edge_type', '=', EdgeType.POTENTIAL_CALL)
    .where('e.one_of', 'is not', null)
    .execute();
  return rows.flatMap((row) => (row.one_of === null ? [] : [{ ...row, one_of: row.one_of }]));
}

/** `member` is the constructor of the class `owner`: the two are named `X.constructor` and `X`. */
const IS_CONSTRUCTOR_OF_OWNER = sql<boolean>`member.name = owner.name || '.constructor'`;

/**
 * The `constructor` symbol of the class `classId`, by its PARENT_OF edge.
 * Empty when `classId` is not a class or the class declares no constructor.
 */
export async function constructorIdsOf(db: Db, classId: number): Promise<readonly number[]> {
  const rows = await db
    .selectFrom('edges as e')
    .innerJoin('symbols as owner', 'owner.id', 'e.from_id')
    .innerJoin('symbols as member', 'member.id', 'e.to_id')
    .select('member.id')
    .where('e.from_id', '=', classId)
    .where('e.edge_type', '=', EdgeType.PARENT_OF)
    .where(IS_CONSTRUCTOR_OF_OWNER)
    .execute();
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// Checker verdicts (Stage 1.2, `mast index --checker`, §10.3.2)
// ---------------------------------------------------------------------------

export interface CheckerVerdictRow {
  readonly file_path: string;
  readonly call_site_line: number;
  readonly verdict: string;
}

/**
 * Checker-pass classifications recorded against `symbolId`'s potential-match
 * pool, restricted to rows whose stored mtime still matches the file's
 * CURRENT mtime.
 *
 * That `whereRef` is a defense-in-depth staleness guard alongside the
 * `checker_verdicts.call_site_file_id REFERENCES files(id) ON DELETE CASCADE`
 * FK (`populateFile`'s delete-and-replace already wipes verdicts for any file
 * whose content changed — this query protects against a hypothetical future
 * write path that updates `files.mtime` without going through that cascade).
 * A verdict outliving the file content it was computed for is this feature's
 * severity-zero failure mode (IMPLEMENTATION_PLAN_VEXP.md Stage 1.2 brief):
 * it would silently suppress a real new call site from `potential_matches`.
 */
export async function queryCheckerVerdicts(db: Db, symbolId: number): Promise<CheckerVerdictRow[]> {
  return db
    .selectFrom('checker_verdicts as cv')
    .innerJoin('files as f', 'f.id', 'cv.call_site_file_id')
    .select(['f.path as file_path', 'cv.call_site_line', 'cv.verdict'])
    .where('cv.queried_symbol_id', '=', symbolId)
    .whereRef('cv.call_site_mtime', '=', 'f.mtime')
    .execute();
}

// ---------------------------------------------------------------------------
// Symbol lookup
// ---------------------------------------------------------------------------

export interface SymbolRow {
  id: number;
  name: string;
  kind: string;
  file_id: number;
  line: number;
  is_exported: number;
  declaration_hash: string | null;
  body_hash: string | null;
  file_path: string;
}

/**
 * The rows a tool answers about when asked for a name: the first of `symbols`
 * (`querySymbolByName`'s order) and every other row of the name in its file.
 *
 * A file can declare a name more than once (a class merged with an interface,
 * a static and an instance method, a getter and a setter), and the question
 * "who calls X" is about the name. Taking one row answered for whichever was
 * declared first: nothing, for a class that follows its interface (D121).
 */
export function declarationsOf(symbols: readonly SymbolRow[]): readonly SymbolRow[] {
  const first = symbols[0];
  return first === undefined ? [] : symbols.filter((s) => s.file_id === first.file_id);
}

/** Find all symbols with the given name, optionally restricted to one file. */
export async function querySymbolByName(
  db: Db,
  name: string,
  filePath?: string,
): Promise<SymbolRow[]> {
  let q = db
    .selectFrom('symbols as s')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select([
      's.id',
      's.name',
      's.kind',
      's.file_id',
      's.line',
      's.is_exported',
      's.declaration_hash',
      's.body_hash',
      'f.path as file_path',
    ])
    .where('s.name', '=', name)
    // Re-export marker rows (kind 'export', §10.1) exist only to anchor
    // RE_EXPORTS edges. Excluding them keeps signature/caller lookups
    // resolving to the real declaration — a barrel marker has no source body.
    // A file's top-level row is a caller and not a declaration (R-15).
    .where('s.kind', 'not in', ['export', SymbolKind.MODULE]);

  if (filePath !== undefined) {
    q = q.where('f.path', '=', filePath);
  }

  return q.orderBy('s.is_exported', 'desc').orderBy('f.path', 'asc').execute();
}

// ---------------------------------------------------------------------------
// Barrel exports (RE_EXPORTS edges + re_export_files star chain)
// ---------------------------------------------------------------------------

export interface BarrelExportRow {
  readonly file_path: string;
  /** Line of the re-export specifier; null for star barrels (file-level rows). */
  readonly line: number | null;
  /** Name the barrel exposes (differs from the symbol name when aliased). */
  readonly exported_as: string;
  readonly via: 'named' | 'star';
}

/**
 * Files that re-export the name `symbolIds` are the rows of, and therefore
 * need attention when it is renamed (§9 mast_rename_impact). More than one
 * row when the file declares the name twice: a marker's edge is on one of them,
 * the value's (D121).
 *
 * - **named** — RE_EXPORTS edges into the symbol; the barrel's export
 *   statement names the symbol and must be edited.
 * - **star** — a recursive walk of `re_export_files` from the declaring file;
 *   `export *` statements need no edit but every downstream consumer imports
 *   the symbol through them, so they are surfaced for awareness.
 */
export async function queryBarrelExports(
  db: Db,
  symbolIds: readonly number[],
  symbolName: string,
  declaringFileId: number,
): Promise<BarrelExportRow[]> {
  const named = await db
    .selectFrom('edges as e')
    .innerJoin('symbols as s', 's.id', 'e.from_id')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['f.path as file_path', 's.line', 's.name'])
    .where('e.to_id', 'in', symbolIds.length === 0 ? [-1] : [...symbolIds])
    .where('e.edge_type', '=', EdgeType.RE_EXPORTS)
    .execute();

  const rows: BarrelExportRow[] = named.map((r) => ({
    file_path: r.file_path,
    line: r.line,
    exported_as: r.name,
    via: 'named' as const,
  }));

  // Star chain: every file that (transitively) `export *`s the declaring file
  // and so carries the name on to its own consumers.
  //
  // The walk stops at a file that exports the name itself — by declaring it, or
  // by re-exporting it by name. Such a file's own export shadows what its stars
  // bring (the rule `resolveThroughStarChain` applies, D242), so it is not a
  // barrel for the declaring file's name, and nothing behind it inherits that
  // name from here either (D254). Blocking the file rather than only omitting
  // it is what stops the propagation.
  const exportsTheNameItself = () =>
    db
      .selectFrom('symbols as s')
      .select('s.file_id')
      .where('s.name', '=', symbolName)
      // A marker row is a named re-export; `is_exported` covers a declaration.
      .where((eb) => eb.or([eb('s.is_exported', '=', 1), eb('s.kind', '=', 'export')]))
      // A default export does not carry this name to a consumer: `export *` never
      // passes a default on, so `export default class Client` shadows nothing and
      // the star still reaches the declaration (D295). Null is the pre-1.4.0 row,
      // which had no flag to set and is a named export if it is here at all.
      .where((eb) => eb.or([eb('s.is_default_export', '=', 0), eb('s.is_default_export', 'is', null)]));

  const starRows = await db
    .withRecursive('star_chain', (qb) =>
      qb
        .selectFrom('re_export_files')
        .select('from_file_id as id')
        .where('to_file_id', '=', declaringFileId)
        .where('from_file_id', 'not in', exportsTheNameItself())
        .union(
          qb
            .selectFrom('re_export_files as rf')
            .innerJoin('star_chain', 'star_chain.id', 'rf.to_file_id')
            .select('rf.from_file_id as id')
            .where('rf.from_file_id', 'not in', exportsTheNameItself()),
        ),
    )
    .selectFrom('files as f')
    .innerJoin('star_chain as c', 'c.id', 'f.id')
    .select('f.path as file_path')
    .execute();

  const seen = new Set(rows.map((r) => r.file_path));
  for (const r of starRows) {
    // Named rows win when a file both names the symbol and stars the module.
    if (seen.has(r.file_path)) continue;
    seen.add(r.file_path);
    rows.push({ file_path: r.file_path, line: null, exported_as: symbolName, via: 'star' });
  }

  return rows;
}

// ---------------------------------------------------------------------------
// Trigram symbol-name similarity ("did you mean" candidates)
// ---------------------------------------------------------------------------

/** Character trigrams of a lowercased string. */
function trigrams(value: string): Set<string> {
  const set = new Set<string>();
  const lower = value.toLowerCase();
  for (let i = 0; i + 3 <= lower.length; i++) {
    set.add(lower.slice(i, i + 3));
  }
  return set;
}

/**
 * Dice-coefficient trigram similarity in [0, 1], mirroring Postgres `pg_trgm`.
 *
 * Returns 0 when either string is shorter than a trigram (no shared basis to
 * compare). This is a pure helper because SQLite ships no `pg_trgm` /
 * `spellfix` — the ranking is computed in JS over the fetched symbol set.
 */
export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const g of ta) if (tb.has(g)) shared++;
  return (2 * shared) / (ta.size + tb.size);
}

export interface SymbolSuggestionRow {
  readonly name: string;
  readonly file_path: string;
  readonly line: number;
  readonly score: number;
}

/**
 * Return symbols whose name is trigram-similar to `query`, best first.
 *
 * Only invoked on the zero-result assist path (§9 mast_search), so scanning the
 * full symbol set and scoring in JS is acceptable — this is not a hot path.
 * `minScore` filters out coincidental low-overlap matches so the suggestions
 * stay high-signal.
 */
export async function querySymbolsBySimilarity(
  db: Db,
  query: string,
  limit: number,
  minScore = 0.3,
): Promise<SymbolSuggestionRow[]> {
  const rows = await db
    .selectFrom('symbols as s')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['s.name', 'f.path as file_path', 's.line'])
    .where('s.kind', '!=', 'method') // methods surface via their class shell
    .execute();

  const scored: SymbolSuggestionRow[] = [];
  for (const r of rows) {
    const score = trigramSimilarity(query, r.name);
    if (score >= minScore) {
      scored.push({ name: r.name, file_path: r.file_path, line: r.line, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Dependencies (imports table)
// ---------------------------------------------------------------------------

/** Return all imports recorded for `filePath`. */
export async function queryDependencies(
  db: Db,
  filePath: string,
): Promise<DependencyEntry[]> {
  const rows = await db
    .selectFrom('imports as i')
    .innerJoin('files as f', 'f.id', 'i.file_id')
    .select([
      'i.module',
      'i.symbols',
      'i.is_external',
      'i.resolved_path',
    ])
    .where('f.path', '=', filePath)
    .execute();

  return rows.map((r) => ({
    module: r.module,
    symbols: JSON.parse(r.symbols) as string[],
    is_external: r.is_external === 1,
    resolved_path: r.resolved_path ?? undefined,
  }));
}

// ---------------------------------------------------------------------------
// Implementors (IMPLEMENTS edges)
// ---------------------------------------------------------------------------

/** Find concrete classes that implement `interfaceName`. */
export async function queryImplementors(
  db: Db,
  interfaceName: string,
): Promise<ImplementorResult[]> {
  // Find the interface symbol(s) first.
  const ifaces = await db
    .selectFrom('symbols')
    .select(['id'])
    .where('name', '=', interfaceName)
    .where('kind', '=', 'interface')
    .execute();

  if (ifaces.length === 0) return [];

  const ifaceIds = ifaces.map((r) => r.id);

  const rows = await db
    .selectFrom('edges as e')
    .innerJoin('symbols as s', 's.id', 'e.from_id')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['s.id as class_id', 's.name as class_name', 'f.path as file_path', 's.line'])
    .where('e.to_id', 'in', ifaceIds)
    .where('e.edge_type', '=', EdgeType.IMPLEMENTS)
    .execute();

  // For each implementing class, collect its methods via PARENT_OF edges. The
  // class is the edge's own source row. Looking it up again by name gave two
  // classes that share a name the first one's methods (D088).
  const results: ImplementorResult[] = [];
  for (const row of rows) {
    const methodRows = await db
      .selectFrom('edges as e')
      .innerJoin('symbols as s', 's.id', 'e.to_id')
      .select(['s.name'])
      .where('e.from_id', '=', row.class_id)
      .where('e.edge_type', '=', EdgeType.PARENT_OF)
      .execute();
    const methods = methodRows.map((m) => m.name);

    results.push({
      class_name: row.class_name,
      file_path: row.file_path,
      line: row.line,
      methods,
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// Type context resolution (used by mast_signature)
// ---------------------------------------------------------------------------

/**
 * Resolve type context entries for a list of type names.
 *
 * Priority order (one level deep only):
 *   1. Same file — symbol defined in `containingFilePath`
 *   2. Named imports — symbol explicitly imported in the file's import list
 *   3. Global fallback — any exported interface/type/class in the index
 *
 * External types (no resolved_path in the imports table) are omitted.
 * The signature is taken from `chunks.content`; long content is truncated
 * to `SIGNATURE_LIMIT` characters to keep responses compact.
 */
export async function resolveTypeContext(
  db: Db,
  typeNames: readonly string[],
  containingFilePath: string,
): Promise<TypeContextEntry[]> {
  if (typeNames.length === 0) return [];

  const SIGNATURE_LIMIT = 500;
  const results: TypeContextEntry[] = [];

  for (const typeName of typeNames) {
    const entry = await resolveOneType(db, typeName, containingFilePath, SIGNATURE_LIMIT);
    if (entry !== null) results.push(entry);
  }

  return results;
}

async function resolveOneType(
  db: Db,
  typeName: string,
  containingFilePath: string,
  signatureLimit: number,
): Promise<TypeContextEntry | null> {
  // 1. Same-file lookup.
  const sameFile = await db
    .selectFrom('symbols as s')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['s.name', 'f.path as file_path', 's.line'])
    .where('s.name', '=', typeName)
    .where('f.path', '=', containingFilePath)
    // A marker is a name the file re-exports, not a declaration in it.
    .where('s.kind', '!=', 'export')
    // A name can be a value as well; a parameter's type means the type (D121).
    .orderBy(sql<number>`CASE WHEN s.kind IN ('interface', 'type') THEN 0 ELSE 1 END`, 'asc')
    .orderBy('s.line', 'asc')
    .executeTakeFirst();

  if (sameFile !== undefined) {
    return buildEntry(db, typeName, sameFile.file_path, sameFile.line, signatureLimit);
  }

  // 2. Named imports. A name an import binds is that import and nothing else:
  //    when its declaration cannot be reached (a package, a module that matched
  //    no file, a file that does not export it) the answer is nothing. Falling
  //    through to step 3 would name an unrelated type that happens to share
  //    the name, with no sign that it was a guess (D114).
  const imports = await db
    .selectFrom('imports as i')
    .innerJoin('files as f', 'f.id', 'i.file_id')
    .select(['i.symbols', 'i.aliases', 'i.resolved_path'])
    .where('f.path', '=', containingFilePath)
    .execute();

  for (const imp of imports) {
    const exportedName = exportedNameOf(typeName, imp);
    if (exportedName === null) continue;
    if (imp.resolved_path === null) return null;

    // The file the import resolves to is often a barrel, so the declaration is
    // found the way the call resolver finds it: through named re-exports and
    // `export *` rows.
    const declarationId = await resolveInFileOrReExportChain(db, imp.resolved_path, exportedName, null, 'type');
    if (declarationId === null) return null;
    const declaration = await db
      .selectFrom('symbols as s')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select(['s.name', 'f.path as file_path', 's.line'])
      .where('s.id', '=', declarationId)
      .executeTakeFirst();
    if (declaration === undefined) return null;

    const entry = await buildEntry(db, declaration.name, declaration.file_path, declaration.line, signatureLimit);
    // The entry answers for the name the signature uses; its text is the
    // declaration, under the name it was declared with.
    return { ...entry, name: typeName };
  }

  // 3. Global fallback — any exported interface, type alias, or class.
  const globalRow = await db
    .selectFrom('symbols as s')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['s.name', 'f.path as file_path', 's.line'])
    .where('s.name', '=', typeName)
    .where('s.kind', 'in', ['interface', 'type', 'class'])
    .where('s.is_exported', '=', 1)
    .orderBy('f.path', 'asc')
    .executeTakeFirst();

  if (globalRow !== undefined) {
    return buildEntry(db, typeName, globalRow.file_path, globalRow.line, signatureLimit);
  }

  return null;
}

/**
 * The name the module exports for what an import row binds as `localName`, or
 * null when the row does not bind it. `import { Shape as Outline }` binds
 * `Outline`, not `Shape`: `symbols` holds the exported name of every specifier,
 * so an exported name counts only where a specifier leaves it unrenamed.
 */
function exportedNameOf(
  localName: string,
  row: { readonly symbols: string; readonly aliases: string | null },
): string | null {
  const exported = JSON.parse(row.symbols) as string[];
  const aliases = row.aliases === null ? {} : (JSON.parse(row.aliases) as Record<string, string>);
  if (Object.hasOwn(aliases, localName)) return aliases[localName] ?? null;
  const written = exported.filter((name) => name === localName).length;
  const renamed = Object.values(aliases).filter((name) => name === localName).length;
  return written > renamed ? localName : null;
}

/** Fetch the text of the symbol's first chunk and build a `TypeContextEntry`. */
async function buildEntry(
  db: Db,
  name: string,
  filePath: string,
  line: number,
  signatureLimit: number,
): Promise<TypeContextEntry> {
  const rows = await db
    .selectFrom('chunks')
    .select('content')
    .where('symbol_name', '=', name)
    .where('file_path', '=', filePath)
    .orderBy('id')
    .limit(1)
    .execute();

  const raw = rows[0]?.content ?? name;
  const truncated = raw.length > signatureLimit;
  return {
    name,
    signature: truncated ? raw.slice(0, signatureLimit) + '…' : raw,
    file_path: filePath,
    line,
    truncated,
  };
}

// ---------------------------------------------------------------------------
// Project skeleton (exported symbols, by directory)
// ---------------------------------------------------------------------------

export interface SkeletonRow {
  file_path: string;
  symbol_name: string;
}

/** Return all exported top-level symbols, optionally within a directory prefix. */
export async function queryProjectSkeleton(
  db: Db,
  directoryPrefix = '',
): Promise<SkeletonRow[]> {
  // A constant and an enum have a chunk and no symbol row, and a re-exported
  // name has a symbol row and no chunk (D367).
  const names = db
    .selectFrom('symbols as s')
    .innerJoin('files as f', 'f.id', 's.file_id')
    .select(['f.path as file_path', 's.name as symbol_name', 's.line as line'])
    .where('s.is_exported', '=', 1)
    .where('s.kind', '!=', 'method') // methods surface via class_shell
    .unionAll(db
      .selectFrom('chunks')
      .select(['file_path', sql<string>`symbol_name`.as('symbol_name'), 'start_line as line'])
      .where('is_exported', '=', 1)
      .where('chunk_type', '=', 'block')
      .where('symbol_name', 'is not', null));
  let q = db.selectFrom(names.as('n')).select(['n.file_path', 'n.symbol_name']);
  if (directoryPrefix !== '') {
    // The prefix is caller-supplied, so LIKE here also meant a `_` or `%` in a
    // directory name silently widened the filter.
    q = q
      .where('n.file_path', '>=', directoryPrefix)
      .where('n.file_path', '<', pathPrefixUpperBound(directoryPrefix));
  }
  return q.orderBy('n.file_path', 'asc').orderBy('n.line', 'asc').execute();
}

/** Whether the index holds a file whose path begins with `prefix`. */
export async function hasFilesUnder(db: Db, prefix: string): Promise<boolean> {
  const row = await db.selectFrom('files').select('path')
    .where('path', '>=', prefix).where('path', '<', pathPrefixUpperBound(prefix))
    .limit(1).executeTakeFirst();
  return row !== undefined;
}

/** A constant that is not a function, or an enum: it has a chunk and no symbol row. */
export interface ConstantRow {
  readonly name: string;
  readonly file_path: string;
  readonly line: number;
  readonly content: string;
}

/** Find the constants and enums of a name, optionally restricted to one file (D367). */
export async function queryConstantsNamed(db: Db, name: string, filePath?: string): Promise<ConstantRow[]> {
  let q = db
    .selectFrom('chunks')
    .select([sql<string>`symbol_name`.as('name'), 'file_path', 'start_line as line', 'content'])
    .where('symbol_name', '=', name)
    .where('chunk_type', '=', 'block');
  if (filePath !== undefined) q = q.where('file_path', '=', filePath);
  return q.orderBy('is_exported', 'desc').orderBy('file_path', 'asc').orderBy('start_line', 'asc').execute();
}

const PARTLY_READ_PATHS = 5;

/** The files the parser could not read all of (D381). */
export async function queryPartlyReadFiles(db: Db): Promise<PartlyReadFiles> {
  const rows = await db.selectFrom('files').select('path').where('partly_read', '=', 1).orderBy('path').execute();
  return { count: rows.length, paths: rows.slice(0, PARTLY_READ_PATHS).map((r) => r.path) };
}
