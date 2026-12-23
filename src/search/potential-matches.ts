import type { Db } from '../graph/db.js';
import { FILE_TOP_LEVEL, type PotentialMatch } from '../ast/types.js';
import { searchIdentifiers, countIdentifierMatches } from './fts.js';
import { queryCheckerVerdicts } from '../graph/queries.js';

// ---------------------------------------------------------------------------
// Potential-match collection (§9 mast_callers) — the single shared definition
// of "what counts as a potential match", consumed by mast_callers,
// mast_rename_impact (both via mcp/tools/_helpers.ts), and the
// `mast index --checker` pass (graph/checker-resolver.ts). Lives in `search/`
// rather than `mcp/tools/` so the checker pass (which sits at the graph/indexer
// layer) can depend on it without an mcp/tools → graph/indexer inversion —
// `search` already sits between `graph`/`store` and `mcp`/indexer consumers.
// ---------------------------------------------------------------------------

/** The chunk fields candidate collection actually reads. */
export interface CandidateChunkRecord {
  readonly chunk_id: string;
  readonly file_path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly symbol_name: string | null;
  readonly chunk_type: string;
}

/**
 * Role interface (§4.3) over "fetch chunks by id" — the only capability this
 * module needs from a chunk store. `SqliteChunkStore` satisfies it
 * structurally, so `mast_callers`/`mast_rename_impact` pass their
 * `ctx.chunkStore` directly. The `mast index --checker` pass passes an
 * in-memory prefetched source instead: its Phase A runs candidate collection
 * for EVERY indexed symbol, and one round-trip per symbol was measured at
 * 50+ CPU-minutes on the kluster monorepo (10,733 symbols, against the
 * pre-M1 LanceDB chunk store) without completing — one full scan up front
 * plus Map lookups keeps identical semantics at a fraction of the cost.
 */
export interface ChunkByIdSource {
  getChunksByIds(ids: readonly string[]): Promise<readonly CandidateChunkRecord[]>;
}

/**
 * Chunk-level detail behind a potential match. `collectPotentialMatches` (the
 * public shape `mast_callers`/`mast_rename_impact` consume) and the checker
 * pass (which additionally needs `end_line` and the call site's enclosing
 * symbol to classify, and on a definite match, write a caller edge) both
 * derive from this one query — never forked.
 */
export interface PotentialMatchCandidate {
  readonly file_path: string;
  readonly start_line: number;
  readonly end_line: number;
  /** The call site's own enclosing symbol (e.g. the function it appears
   *  inside) — NOT the queried symbol. Null for a `block` chunk (top-level
   *  code with no enclosing declaration). */
  readonly chunk_symbol_name: string | null;
  readonly chunk_type: string;
}

/**
 * The page size every capped read tool uses — `mast_callers` / `mast_rename_impact`'s
 * potential matches (F10, since 2026-08), and `mast_signature` / `mast_implementors` /
 * `mast_exports` (D043, 2026-08-20).
 *
 * ONE constant, exported and re-exported rather than repeated, and that is the point. D043 was
 * not "a tool had no cap" — it was a cap applied to the tool where the problem was noticed and
 * to none of its three siblings. A second literal `50` elsewhere would be the same defect
 * wearing the same number, and would drift the first time one of them was tuned.
 *
 * 50 is inherited from F10 rather than re-derived. It is a page size, not a limit on what
 * exists: every tool reports the real uncapped total alongside a truncated page, so a caller can
 * always tell a full answer from a first page.
 */
export const DEFAULT_RESULT_LIMIT = 50;

/**
 * A direct verified caller, as far as the collector reads it: the file, the
 * line of the call, and the line the caller is declared on. A caller reached
 * through another caller is not one: its chunk may mention the name without a
 * verified call of it.
 */
export interface VerifiedCallSite {
  readonly file_path: string;
  readonly line: number;
  readonly caller_line: number;
  readonly caller_symbol: string;
}

/**
 * Whether a verified call accounts for `chunk`: the chunk is where the caller
 * is declared, or it is a piece of the caller and the call is on one of its
 * lines. The first alone misses a call far down a caller long enough to be
 * split. The call's line alone misses a decorator, which is written above the
 * member it is a call from, and would take a class's chunk for a call made in
 * one of its methods (D156). A file's top-level code has no declaration line,
 * and its chunks carry another name or none, so there the call's line decides.
 */
function isCoveredBy(chunk: CandidateChunkRecord, sites: readonly VerifiedCallSite[] | undefined): boolean {
  return sites !== undefined && sites.some((site) =>
    site.caller_line === chunk.start_line ||
    ((site.caller_symbol === chunk.symbol_name || site.caller_symbol === FILE_TOP_LEVEL) && site.line >= chunk.start_line && site.line <= chunk.end_line));
}

export interface PotentialMatchCandidatesResult {
  readonly candidates: readonly PotentialMatchCandidate[];
  /**
   * F10 (Stage 3, IMPLEMENTATION_PLAN.md): the real, uncapped `identifier_fts`
   * match count for `symbolName` — present ONLY when the capped fetch
   * (`limit`) came back full AND the true count exceeds it (an exactly-full
   * fetch with no more real matches is not truncation). `mast_callers` /
   * `mast_rename_impact` surface this as `summary.potential_truncated`
   * (MAST_SPEC.md §9.0's Confidence signals table). Omitted whenever the
   * fetch returned fewer rows than `limit` — the fetch count already IS the
   * real count on that path, so the extra `COUNT(*)` query
   * ({@link countIdentifierMatches}) is never run and would be pure waste.
   */
  readonly truncatedMatchCount?: number;
}

/**
 * Identifier-FTS hits for `symbolName` that are NOT already covered by a
 * verified caller — the raw candidate pool behind `potential_matches` (§9
 * mast_callers), before checker-verdict filtering.
 */
export async function collectPotentialMatchCandidates(
  db: Db,
  chunkSource: ChunkByIdSource,
  symbolName: string,
  verified: readonly VerifiedCallSite[],
  limit = DEFAULT_RESULT_LIMIT,
): Promise<PotentialMatchCandidatesResult> {
  const identRows = await searchIdentifiers(db, symbolName, limit);
  const chunks = await chunkSource.getChunksByIds(identRows.map((r) => r.chunk_id));

  const sitesByFile = new Map<string, VerifiedCallSite[]>();
  for (const site of verified) {
    const sites = sitesByFile.get(site.file_path) ?? [];
    sites.push(site);
    sitesByFile.set(site.file_path, sites);
  }
  const candidates: PotentialMatchCandidate[] = [];
  for (const chunk of chunks) {
    if (isCoveredBy(chunk, sitesByFile.get(chunk.file_path))) continue;
    candidates.push({
      file_path: chunk.file_path,
      start_line: chunk.start_line,
      end_line: chunk.end_line,
      chunk_symbol_name: chunk.symbol_name,
      chunk_type: chunk.chunk_type,
    });
  }

  // The capped fetch hides how many real matches exist. Only worth paying
  // for an uncapped COUNT(*) when the fetch actually came back full — under
  // the cap, identRows.length already IS the real count (see F10 note above).
  let truncatedMatchCount: number | undefined;
  if (identRows.length === limit) {
    const rawCount = await countIdentifierMatches(db, symbolName);
    if (rawCount > limit) truncatedMatchCount = rawCount;
  }

  return truncatedMatchCount !== undefined ? { candidates, truncatedMatchCount } : { candidates };
}

/** A direct caller whose call runs one of `one_of` declarations, the symbol asked about among them. */
export interface OneOfCallSite extends VerifiedCallSite {
  readonly one_of: number;
}

export interface PotentialMatchesResult {
  readonly matches: readonly PotentialMatch[];
  /** Candidates the checker pass classified as not a call site (§10.3.2), dropped from `matches`. */
  readonly checkerClassifiedNonCallSite: number;
  /** Candidates the checker pass resolved to a DIFFERENT declaration, dropped from `matches`. */
  readonly checkerClassifiedDifferentDeclaration: number;
  /** @see {@link PotentialMatchCandidatesResult.truncatedMatchCount} — same signal, passed through unchanged. */
  readonly truncatedMatchCount?: number;
}

/**
 * Identifier-FTS hits for `symbolName` that are NOT already covered by a
 * verified caller — the "review required" set. Shared by `mast_callers` and
 * `mast_rename_impact` so the two tools can never disagree about what counts
 * as a potential match.
 *
 * When `mast index --checker` (Stage 1.2) has classified a candidate as
 * `non_call_site` or `resolves_to_different`, it is dropped here rather than
 * re-surfaced as a review site forever — a `resolves_to_queried` candidate is
 * also dropped defensively (it should already be excluded via `verified`
 * through the checker edge's own `call_line`, but the checker's more-precise
 * call line can differ from the chunk's `start_line` for a multi-line chunk;
 * this filter closes that gap using the SAME (file_path, start_line) key the
 * verdict was recorded against). `unresolved` candidates are never persisted
 * as verdicts (see `checker_verdicts` in `graph/db.ts`) and always remain.
 */
export async function collectPotentialMatches(
  db: Db,
  chunkSource: ChunkByIdSource,
  symbolId: number,
  symbolName: string,
  verified: readonly VerifiedCallSite[],
  limit = DEFAULT_RESULT_LIMIT,
  // Calls that run the symbol or another declaration of the method: review sites, and said to be.
  oneOf: readonly OneOfCallSite[] = [],
): Promise<PotentialMatchesResult> {
  const { candidates, truncatedMatchCount } = await collectPotentialMatchCandidates(db, chunkSource, symbolName, verified, limit);
  const verdicts = await queryCheckerVerdicts(db, symbolId);
  const verdictByKey = new Map<string, string>();
  for (const v of verdicts) verdictByKey.set(`${v.file_path}:${v.call_site_line}`, v.verdict);

  const matches: PotentialMatch[] = [];
  const listedOneOf = new Set<OneOfCallSite>();
  let checkerClassifiedNonCallSite = 0;
  let checkerClassifiedDifferentDeclaration = 0;
  for (const c of candidates) {
    const several = oneOf.find((site) =>
      site.file_path === c.file_path &&
      (site.caller_line === c.start_line || ((site.caller_symbol === c.chunk_symbol_name || site.caller_symbol === FILE_TOP_LEVEL) && site.line >= c.start_line && site.line <= c.end_line)));
    if (several !== undefined) listedOneOf.add(several);
    // A stored one-of edge is looked at before the verdicts. The checker pass
    // judges such a call `resolves_to_queried` and its edge does not replace
    // the marked row, so the verdict is not a verified caller here (D197).
    const verdict = several === undefined ? verdictByKey.get(`${c.file_path}:${c.start_line}`) : undefined;
    if (verdict === 'non_call_site') { checkerClassifiedNonCallSite++; continue; }
    if (verdict === 'resolves_to_different') { checkerClassifiedDifferentDeclaration++; continue; }
    if (verdict === 'resolves_to_queried') continue;
    matches.push({
      file_path: c.file_path,
      line: c.start_line,
      context: c.chunk_symbol_name ?? '',
      ...(several === undefined ? { reason: 'identifier_match_no_resolved_edge' as const } : { reason: 'one_of_several_targets' as const, one_of: several.one_of }),
    });
  }
  // A stored one-of edge is a site to review whether or not identifier search
  // found its chunk. A receiver typed with an alias of the union never writes
  // the member's owner, so its chunk was never a candidate (D233).
  for (const site of oneOf) {
    if (listedOneOf.has(site)) continue;
    matches.push({ file_path: site.file_path, line: site.caller_symbol === FILE_TOP_LEVEL ? site.line : site.caller_line, context: site.caller_symbol, reason: 'one_of_several_targets', one_of: site.one_of });
  }
  return truncatedMatchCount !== undefined
    ? { matches, checkerClassifiedNonCallSite, checkerClassifiedDifferentDeclaration, truncatedMatchCount }
    : { matches, checkerClassifiedNonCallSite, checkerClassifiedDifferentDeclaration };
}
