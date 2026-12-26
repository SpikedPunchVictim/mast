import { countPendingEdgeRepairs, listPendingEdgeRepairs, listUnannouncedFiles } from '../../graph/importer-repair.js';
import type { Db } from '../../graph/db.js';
import type { ResolvedConfig } from '../../store/config.js';
import { methodsBehindConstants } from '../../graph/populate.js';
import { querySymbolByName, queryVerifiedCallers, type SymbolRow } from '../../graph/queries.js';
import { collectPotentialMatchCandidates } from '../../search/potential-matches.js';
import type { CallsRecordedUnder, NameWithoutEntryFields, OtherDeclaration, PendingEdgeRepairsFields, PotentialMatch } from '../../ast/types.js';
import { resolveWaitingFiles, waitingFilesNaming } from '../../indexer/waiting-files.js';
import type { AppContext } from '../context.js';
import { checkAndRefreshIfStale, type StalenessCheckResult } from '../staleness.js';

/** @see {@link DEFAULT_RESULT_LIMIT} — re-exported so every capped tool reads one constant (D043). */
export { DEFAULT_RESULT_LIMIT } from '../../search/potential-matches.js';

// collectPotentialMatches/collectPotentialMatchCandidates moved to
// search/potential-matches.ts (Stage 1.2) so the `mast index --checker` pass
// (graph/checker-resolver.ts) can share the exact same "what counts as a
// potential match" definition without an mcp/tools → graph layering
// inversion — `search` already sits between `graph`/`store` and their
// consumers. Re-exported here so mast_callers/mast_rename_impact's existing
// `from './_helpers.js'` imports keep working unchanged.
export {
  collectPotentialMatches,
  collectPotentialMatchCandidates,
  type ChunkByIdSource,
  type PotentialMatchCandidate,
  type PotentialMatchCandidatesResult,
  type PotentialMatchesResult,
} from '../../search/potential-matches.js';

// ---------------------------------------------------------------------------
// M6 Part B (eval/GITNEXUS_COMPARISON.md §13.8 item 4): empty-index signal.
// ---------------------------------------------------------------------------

/**
 * True when the `chunks` table has zero rows — i.e. nothing is indexed yet,
 * whether that's a never-indexed state dir mid-background-reindex (the
 * legitimate §7.4 startup-ladder window Part A deliberately leaves alone) or
 * a genuinely empty corpus. Every read tool with a primary result array
 * calls this ONLY on its empty-result path (`ast/types.ts`'s `index_empty`
 * field) to distinguish "empty because nothing indexed" from "empty because
 * no match" — never called when results were found, so a populated index
 * pays nothing extra per call.
 */
export async function isIndexEmpty(ctx: AppContext): Promise<boolean> {
  return (await ctx.chunkStore.chunkCount()) === 0;
}

/**
 * How exhaustive a tool's answer claims to be. This is what decides whether a
 * partial index is worth mentioning alongside a *non-empty* result, and the two
 * cases are genuinely different claims rather than a style choice.
 *
 * - `exhaustive-set` — the answer is "these are the ones there are"
 *   (`mast_callers`, `mast_rename_impact`, `mast_implementors`, `mast_search`,
 *   `mast_project_skeleton`). A **non-empty** answer is the dangerous one here:
 *   "3 verified callers" computed over a corpus missing forty files is what
 *   drives a delete, and it reads exactly like a complete answer.
 * - `named-lookup` — the answer is about one thing the caller named
 *   (`mast_signature`, `mast_exports`, `mast_dependencies`). If it was found,
 *   the answer is correct however much else is unindexed; only *not finding* it
 *   is ambiguous between "absent" and "never indexed".
 */
export type CompletenessClaim = 'exhaustive-set' | 'named-lookup';

/**
 * The partial-index warning (D054), for every tool that returns a primary
 * result set — not just `mast_search`, which had it first only because that is
 * where it was written.
 *
 * The severity zero: a caller reads an empty or thin answer, concludes "it
 * isn't there", and edits or deletes code that is in fact referenced from a
 * file the index never saw. `index_empty` covers the all-or-nothing case; this
 * covers the far commoner partial one, where the index is populated and merely
 * behind.
 *
 * Free to call. `peekUnindexed` reads a TTL-cached count synchronously and
 * never awaits a walk (see `mcp/freshness-probe.ts`), so unlike `isIndexEmpty`
 * this costs nothing on a populated response and needs no empty-path guard for
 * performance — only for meaning.
 *
 * `null` from the probe means *no measurement has landed yet*, which is
 * unknown, not zero. Both render as an omitted field, but they are kept
 * distinct here because the next reader to add a branch would otherwise inherit
 * "unknown means clean" — the exact conflation this signal exists to prevent.
 */
export function unindexedFilesField(
  ctx: AppContext,
  claim: CompletenessClaim,
  isEmpty: boolean,
): { readonly unindexed_files?: number } {
  if (claim === 'named-lookup' && !isEmpty) return {};
  const unindexed = ctx.freshness?.peekUnindexed() ?? null;
  return unindexed !== null && unindexed > 0 ? { unindexed_files: unindexed } : {};
}

/** Extract the first JSDoc comment block from chunk content, if present. */
export function extractDoc(content: string): string | null {
  const match = /\/\*\*([\s\S]*?)\*\//.exec(content);
  return match != null ? match[0].trim() : null;
}

// globToRegex moved to indexer/walker.ts (file-discovery domain) so watch mode
// can use it without an indexer → mcp dependency; re-exported for existing users.
export { globToRegex } from '../../indexer/walker.js';

/**
 * Look up the stored mtime for `filePath` from the `files` table and run a JIT
 * single-file re-parse if the disk version is newer. Returns `{ busy: false,
 * refreshed: false }` when the file is not yet indexed.
 */
export async function jitRefreshFile(
  db: Db,
  config: ResolvedConfig,
  filePath: string,
): Promise<StalenessCheckResult> {
  const row = await db
    .selectFrom('files')
    .select('mtime')
    .where('path', '=', filePath)
    .executeTakeFirst();
  if (row === undefined) return { busy: false, refreshed: false };
  return checkAndRefreshIfStale(db, config, filePath, row.mtime);
}

// countStaleFiles removed 2026-08-20 (D035). It enumerated the `files` table,
// so a file on disk that was never indexed was in no row and therefore
// invisible to it — `mast_status` reported a fresh index while `mast status`
// reported the same index stale. Freshness now has one producer for both
// surfaces: `indexer/freshness.ts` `measureFreshness`.

/**
 * Milliseconds a question about one symbol spends resolving waiting files
 * before it is answered. At 700 ms a question about a function changed in a
 * widely used file found 15 to 25 of its 48 callers; at 2 s all of them, and the
 * next question was quick. Longer gains little: with over a hundred files
 * waiting, 4 s was not enough either (ADR 024, X-26).
 */
export const WAITING_FILES_BUDGET_MS = 2_000;

/** What {@link resolveWaitingFilesFor} left undone for one symbol. */
export interface WaitingForSymbol {
  readonly symbol: string;
  /** Waiting files that name the symbol or what carries it, so may hold a link to it ({@link waitingFilesNaming}). */
  readonly naming: number;
}

/**
 * Resolves the waiting files that can hold a link to `symbol` before a tool
 * answers from edges (ADR 024, T-5c). `transitive` also spends what is left of
 * the budget on the other files, since a caller of a caller need not name the
 * symbol; undefined is then returned while any file waits, because no count of
 * files naming the symbol says whether such an answer is whole.
 */
export async function resolveWaitingFilesFor(ctx: AppContext, symbol: string, transitive = false): Promise<WaitingForSymbol | undefined> {
  const { db, config } = ctx;
  const budgetMs = ctx.waitingFilesBudgetMs ?? WAITING_FILES_BUDGET_MS;
  const kept = ctx.keptRecords === undefined ? {} : { keptRecords: ctx.keptRecords };
  const startedAt = Date.now();
  // Looked up again after each round: linking one file can put another on the
  // list, or show one more to ask for, as a class below the one just linked.
  const linked = new Set<string>();
  let naming = await waitingFilesNaming(db, config, symbol);
  while (naming.some((path) => !linked.has(path))) {
    const left = budgetMs - (Date.now() - startedAt);
    if (left <= 0) break;
    for (const path of naming) linked.add(path);
    await resolveWaitingFiles(db, config, { only: naming, budgetMs: left, ...kept });
    naming = await waitingFilesNaming(db, config, symbol);
  }
  if (transitive) {
    const left = budgetMs - (Date.now() - startedAt);
    if (left > 0 && (await countPendingEdgeRepairs(db)) > 0) await resolveWaitingFiles(db, config, { budgetMs: left, ...kept });
    return undefined;
  }
  // The files importing an unannounced file are not on the list yet, so no
  // count of files naming the symbol says the answer is whole (D328).
  if ((await listUnannouncedFiles(db)).length > 0) return undefined;
  return { symbol, naming: naming.length };
}

/**
 * The `pending_edge_repairs` fields for a tool that answers from edges, or
 * nothing when no file is waiting.
 *
 * An incremental run that reaches its time budget leaves some files' edges
 * unresolved and records them (`IndexOptions.edgeRepairBudgetMs`). Until they
 * are done, a caller list or an implementor list can be short with nothing
 * else on the response to say so. One indexed count query per call.
 *
 * `asked` is what {@link resolveWaitingFilesFor} returned for the symbol the
 * answer is about. With it the response also says how many of the waiting
 * files name that symbol, its class or what else carries it. A file that names
 * none of these can still decide the answer (D352).
 */
export async function pendingEdgeRepairsField(ctx: AppContext, asked?: WaitingForSymbol): Promise<PendingEdgeRepairsFields> {
  const pending = await countPendingEdgeRepairs(ctx.db);
  if (pending === 0) return {};
  const waiting = `${String(pending)} indexed file(s) have not had their call and inheritance edges brought up to date after a recent change`;
  if (asked === undefined) {
    return {
      pending_edge_repairs: pending,
      pending_edge_repairs_hint: `${waiting}, so this answer may be incomplete. Run mast_reindex to finish, then ask again.`,
    };
  }
  return {
    pending_edge_repairs: pending,
    pending_edge_repairs_naming_symbol: asked.naming,
    pending_edge_repairs_hint: asked.naming === 0
      ? `${waiting}. None of them names "${asked.symbol}", but one that links it through another file may still change this answer. ` +
        'Ask again in a moment, or run mast_reindex to finish them all.'
      : `${waiting}, and ${String(asked.naming)} of them name(s) "${asked.symbol}" or something it is reached through, so this answer may be incomplete. ` +
        'Ask again to have more of them done, or run mast_reindex to finish them all.',
  };
}

/**
 * Links the waiting files among `paths` before a tool answers from their
 * imports (D353), for as long as {@link resolveWaitingFilesFor} may take.
 * Returns whether the imports of any of them may still be out of date.
 */
export async function areStillWaiting(ctx: AppContext, paths: readonly string[]): Promise<boolean> {
  const { db, config } = ctx;
  const asked = new Set(paths);
  const only = (await listPendingEdgeRepairs(db)).filter((path) => asked.has(path));
  const budgetMs = ctx.waitingFilesBudgetMs ?? WAITING_FILES_BUDGET_MS;
  if (only.length > 0 && budgetMs > 0) {
    await resolveWaitingFiles(db, config, { only, budgetMs, ...(ctx.keptRecords === undefined ? {} : { keptRecords: ctx.keptRecords }) });
  }
  // The files importing an unannounced file are not on the list yet (D328).
  if ((await listUnannouncedFiles(db)).length > 0) return true;
  return only.length > 0 && (await listPendingEdgeRepairs(db)).some((path) => asked.has(path));
}

/** How many other declaring files a response lists; past this only their number is given. */
export const MAX_OTHER_DECLARATIONS = 20;

interface OtherDeclarationsFields {
  readonly answered_for?: string;
  readonly other_declarations?: readonly OtherDeclaration[];
  readonly other_declarations_total?: number;
}

/**
 * The files that declare the name asked about and were not answered for, each
 * with its count of direct verified callers (D331). Empty when one file does.
 *
 * `symbols` is `querySymbolByName`'s answer, whose first row's file is the one
 * the response is about. Callers are not merged across files: two functions
 * that share a name share nothing else, and a rename of one must not edit the
 * other's call sites.
 */
export async function otherDeclarationsField(ctx: AppContext, symbols: readonly SymbolRow[]): Promise<OtherDeclarationsFields> {
  const byFile = new Map<string, SymbolRow[]>();
  for (const symbol of symbols) byFile.set(symbol.file_path, [...(byFile.get(symbol.file_path) ?? []), symbol]);
  const [answered, ...others] = [...byFile];
  if (answered === undefined || others.length === 0) return {};

  const listed = await Promise.all(others.map(async ([file_path, rows]) => ({
    file_path,
    line: Math.min(...rows.map((row) => row.line)),
    verified_count: (await queryVerifiedCallers(ctx.db, rows.map((row) => row.id), false)).length,
  })));
  listed.sort((a, b) => b.verified_count - a.verified_count);
  return {
    answered_for: answered[0],
    other_declarations: listed.slice(0, MAX_OTHER_DECLARATIONS),
    ...(listed.length > MAX_OTHER_DECLARATIONS ? { other_declarations_total: listed.length } : {}),
  };
}

/**
 * `calls_recorded_under` for the constants called `name`, or nothing when none
 * is bound to a method. Only the one in `filePath` when that file has one: the
 * file asked about may also be one that imports or re-exports the constant.
 */
export async function callsRecordedUnderField(ctx: AppContext, name: string, filePath: string | null): Promise<Pick<NameWithoutEntryFields, 'calls_recorded_under'>> {
  const all = await methodsBehindConstants(ctx.db, name);
  const own = all.filter((target) => target.constant_file_path === filePath);
  const targets = own.length > 0 ? own : all;
  const listed: CallsRecordedUnder[] = [];
  for (const { constant_file_path, method_id } of targets) {
    const method = await ctx.db
      .selectFrom('symbols as s')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select(['s.name', 'f.path'])
      .where('s.id', '=', method_id)
      .executeTakeFirst();
    if (method === undefined) continue;
    listed.push({ constant_file_path, symbol: method.name, file_path: method.path, verified_count: (await queryVerifiedCallers(ctx.db, [method_id], false)).length });
  }
  return listed.length === 0 ? {} : { calls_recorded_under: listed };
}

export interface NameWithoutEntry {
  readonly matches: readonly PotentialMatch[];
  readonly truncatedMatchCount?: number;
  readonly fields: NameWithoutEntryFields;
}

/**
 * What to answer for a name no row of `symbols` has (D341). A constant that is
 * not a function has none, so finding no row says nothing of whether the name
 * is used: the places that write it are looked up, and the response says why
 * none of them is verified.
 */
export async function answerWithoutEntry(ctx: AppContext, name: string, filePath: string | null, includePotential = true): Promise<NameWithoutEntry> {
  const [elsewhere] = filePath === null ? [] : await querySymbolByName(ctx.db, name);
  const recorded = await callsRecordedUnderField(ctx, name, filePath);
  const { candidates, truncatedMatchCount } = includePotential
    ? await collectPotentialMatchCandidates(ctx.db, ctx.chunkStore, name, [])
    : { candidates: [], truncatedMatchCount: undefined };
  // Over an empty index no name is there, however it is spelled.
  if (candidates.length === 0 && await isIndexEmpty(ctx)) return { matches: [], fields: {} };
  return {
    matches: candidates.map((c) => ({ file_path: c.file_path, line: c.start_line, context: c.chunk_symbol_name ?? '', reason: 'identifier_match_no_resolved_edge' })),
    ...(truncatedMatchCount === undefined ? {} : { truncatedMatchCount }),
    fields: {
      no_entry_hint: elsewhere !== undefined && recorded.calls_recorded_under === undefined
        ? `${String(filePath)} does not declare "${name}". ${elsewhere.file_path} does: ask again with that file_path, or with none.`
        : noEntryHint(name, recorded.calls_recorded_under !== undefined, includePotential, candidates.length),
      ...recorded,
    },
  };
}

function noEntryHint(name: string, isBound: boolean, includePotential: boolean, found: number): string {
  if (includePotential && found === 0 && !isBound) return `No indexed code has the name "${name}". Check its spelling.`;
  const why = `mast has no entry for "${name}" here, as for any constant that is not a function, so it verifies none of its callers`;
  if (isBound) return `${why}. It is a constant bound to a method: ask again with the symbol and file_path in calls_recorded_under.`;
  if (!includePotential) return `${why}. Ask again without include_potential: false for the places that write the name.`;
  return `${why}. This does not mean it is unused: potential_matches has the places that write the name.`;
}
