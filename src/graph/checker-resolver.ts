import { sep } from 'node:path';
import type { CompilerOptions } from 'typescript-native/sync';
import { SymbolKind, type Db } from './db.js';
import type { ChunkStore } from '../store/sqliteChunkStore.js';
import type { ResolvedConfig } from '../store/config.js';
import { withLock } from '../store/lock.js';
import { constructorIdsOf, queryVerifiedCallers, querySymbolByName } from './queries.js';
import { collectPotentialMatchCandidates, type ChunkByIdSource, type CandidateChunkRecord } from '../search/potential-matches.js';
import { chunkValuesForSqlite } from './sqliteBatch.js';
import { removeCheckerResults } from './populate.js';

// ---------------------------------------------------------------------------
// `mast index --checker` — opt-in TypeScript-checker enrichment pass
// (IMPLEMENTATION_PLAN_VEXP.md Feature 1 / Stage 1.2, MAST_SPEC §10.3.2).
//
// Upgrades `potential_matches` (identifier-FTS hits the tree-sitter heuristic
// resolver, §10.3.1, could not statically link) into either a verified
// POTENTIAL_CALL edge (resolution 'checker') or a `checker_verdicts` row that
// permanently filters a non-call-site / wrong-declaration candidate out of
// future `potential_matches` responses.
//
// Reshaped from the plan's original "always-on background worker" design to
// an opt-in CLI pass by the Stage 1.1 spike: holding the programs of all 25
// monorepo projects at once measured 2.45 GB peak RSS, over the 2 GB gate
// (eval/spikes/checker-edges/REPORT.md Q2). This module holds exactly ONE
// program at a time and disposes it before moving to the next tsconfig
// project — the spike's warm-pass anomaly (all-programs-alive made a "warm"
// re-check 42.6s vs 21.8s cold, via GC pressure) is the cautionary tale.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// TypeScript-project discovery
// ---------------------------------------------------------------------------

/** One tsconfig project the checker pass can have the compiler load. */
export interface TsProjectDescriptor {
  /** Directory containing tsconfig.json, relative to the project root (POSIX separators). */
  readonly configDir: string;
  /** Absolute paths TypeScript itself resolved via this tsconfig's "include"/"files". */
  readonly fileNames: readonly string[];
  readonly compilerOptions: CompilerOptions;
}

/** A tsconfig.json that was found but is not a standalone checkable project. */
export interface TsProjectSkip {
  readonly configDir: string;
  readonly reason: string;
}

export interface TsProjectDiscoveryResult {
  readonly projects: readonly TsProjectDescriptor[];
  readonly skipped: readonly TsProjectSkip[];
}

/**
 * Convert an absolute path to a POSIX-separated path relative to `root`.
 * Returns `.` when `absPath` IS `root` (the fold-app-scale shape: a single
 * package's own directory as project_root, tsconfig.json living directly in
 * it — found running the real pass against align-kimik27-02/packages/core,
 * IMPLEMENTATION_PLAN_VEXP.md Stage 1.2 addendum. Without this case the
 * prefix-strip below never matches — `root` has no trailing slash to align
 * against — and `configDir` came back as the full absolute path instead).
 */
export function relPath(absPath: string, root: string): string {
  const norm = absPath.split(sep).join('/');
  const rootNorm = root.split(sep).join('/').replace(/\/$/, '');
  if (norm === rootNorm) return '.';
  const withSlash = rootNorm + '/';
  return norm.startsWith(withSlash) ? norm.slice(withSlash.length) : norm;
}

// ---------------------------------------------------------------------------
// Call-site classification — the TS program/checker boundary
// ---------------------------------------------------------------------------

/** One call-site candidate to classify against a loaded project's program. */
export interface ClassifyInput {
  /** File containing the candidate call site, relative to the project root. */
  readonly relFilePath: string;
  /** Bare (post-`.`) name being searched for — `ClassName.method` → `method`. */
  readonly bareName: string;
  /** The potential match's chunk start/end lines: its declaration's own lines.
   *  A call is looked for on these lines only, so a `resolves_to_queried`
   *  result's `callLine` is always inside them. */
  readonly startLine: number;
  readonly endLine: number;
  /** The queried symbol's own declaration site, for the resolved-declaration comparison. */
  readonly queriedFilePath: string;
  readonly queriedLine: number;
}

/** A call the compiler resolved to the declaration asked about. */
export interface ResolvedCall {
  readonly callLine: number;
  readonly context: string;
  /**
   * Set when the call is a decorator on a method, an accessor or a
   * constructor, or on one of its parameters: the line that member starts
   * on, after its decorators. The call is the member's (§10.3.1), and a
   * decorator above a method is on the class's lines, outside the
   * method's own. A line and not a name: two members can have one name
   * (a getter and a setter, a static and an instance method), and a
   * class nested in the candidate can have a member of the same name.
   */
  readonly decoratedMemberLine?: number;
}

export type CallSiteClassification =
  | { readonly kind: 'resolves_to_queried'; readonly calls: readonly [ResolvedCall, ...ResolvedCall[]] }
  | { readonly kind: 'resolves_to_different' }
  | { readonly kind: 'non_call_site' }
  | { readonly kind: 'unresolved' };

/**
 * A loaded TypeScript project — one program and its checker.
 *
 * Callers MUST call `dispose()` before loading the next project; the checker
 * pass holds exactly one handle at a time (see module doc — the RSS gate).
 */
export interface TsProjectHandle {
  classify(input: ClassifyInput): CallSiteClassification;
  /** Release the underlying program/checker. Idempotent; `classify()` after `dispose()` throws. */
  dispose(): void;
}

/**
 * Abstraction over "hold a TypeScript program for one project and classify
 * call sites against it." The real implementation, `NativeTsProjects`, asks
 * TypeScript 7 (the feature IS the compiler integration — a fake exists
 * only so `runCheckerPass`'s orchestration logic, persistence, and filtering
 * can be unit-tested without paying real compiler cost; the classification
 * logic itself is exercised only by the real implementation, in
 * `checker-resolver.test.ts`'s real-compiler fixtures).
 */
export interface TsProjectResolver {
  discoverProjects(): TsProjectDiscoveryResult;
  /** @throws UserError when the compiler cannot be started. So may `discoverProjects`. */
  loadProgram(descriptor: TsProjectDescriptor): TsProjectHandle;
  /** Ends the compiler. Idempotent. */
  close(): void;
}

/** `queried.name` may be qualified (`ClassName.methodName`, §9 mast_signature convention) — only the bare name is a real identifier token. */
function bareName(name: string): string {
  const parts = name.split('.');
  return parts[parts.length - 1] ?? name;
}

// ---------------------------------------------------------------------------
// Orchestration — the CLI pass itself
// ---------------------------------------------------------------------------

export interface CheckerPassOptions {
  /** DI seam for tests — defaults to `NativeTsProjects`. The pass closes it. */
  readonly resolver?: TsProjectResolver;
  readonly onProject?: (configDir: string, index: number, total: number) => void;
}

export interface CheckerProjectTiming {
  readonly configDir: string;
  readonly fileCount: number;
  readonly candidateCount: number;
  readonly durationMs: number;
}

export interface CheckerPassResult {
  readonly projectsChecked: number;
  readonly projectsSkipped: readonly TsProjectSkip[];
  readonly symbolsChecked: number;
  /** Potential-match candidates whose file has no owning tsconfig project — left untouched, not silently dropped. */
  readonly potentialSitesOutsideScope: number;
  /** Distinct edge rows this run stored, not classification attempts:
   *  several call sites in one caller, and a pair a heuristic rule already
   *  verified, collapse on the (from_id, to_id, edge_type) key. A run starts by
   *  removing the run before's, so a rerun over an unchanged tree reports the
   *  same number. Zero when `indexChangedDuringPass`. */
  readonly edgesUpgraded: number;
  readonly classifiedDifferentDeclaration: number;
  readonly classifiedNonCallSite: number;
  readonly unresolved: number;
  readonly perProjectTiming: readonly CheckerProjectTiming[];
  /**
   * Self-sampled peak RSS across the whole pass (`process.memoryUsage().rss`,
   * polled every 250ms). This is an approximation, not the Stage 1.1 spike's
   * external `ps`-on-a-child-process measurement — production runs in-process
   * (the same one-shot-process reasoning `index-cmd.ts` uses throughout),
   * and an in-process sampler can miss a spike inside a long synchronous
   * stretch that never yields the event loop. Reported honestly as an
   * approximation, not hidden.
   */
  readonly peakRssBytes: number;
  readonly durationMs: number;
  /**
   * True when a file's row changed between the start of the pass and one of
   * its writes. The pass then stores nothing and removes what it had stored:
   * the programs it classified against were of a tree that no longer exists.
   */
  readonly indexChangedDuringPass: boolean;
}

/**
 * Every indexed file's row id and stamp, as one string. Any write of a file
 * gives it a new stamp, and a deleted or added file changes the ids.
 */
async function indexedTreeStamp(db: Db): Promise<string> {
  const rows = await db.selectFrom('files').select(['id', 'mtime']).orderBy('id').execute();
  return rows.map((r) => `${r.id}:${r.mtime}`).join(',');
}

interface Candidate {
  readonly symbolId: number;
  readonly symbolName: string;
  readonly queriedFilePath: string;
  readonly queriedLine: number;
  readonly candidateFilePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly chunkSymbolName: string | null;
  readonly chunkType: string;
}

/**
 * Whether the candidate chunk is the innermost declaration around `callLine`.
 *
 * A class has a chunk spanning its whole body and each method has its own, so
 * a call in a method is on the lines of two candidates. The caller is the
 * method; the class's candidate must not write a second edge (D154).
 */
function isInnermostDeclaration(
  candidate: Pick<Candidate, 'startLine' | 'endLine' | 'chunkSymbolName'>,
  callLine: number,
  declarationsInFile: readonly CandidateChunkRecord[],
): boolean {
  return !declarationsInFile.some(
    (other) =>
      other.symbol_name !== candidate.chunkSymbolName &&
      other.start_line <= callLine &&
      callLine <= other.end_line &&
      other.start_line >= candidate.startLine &&
      other.end_line <= candidate.endLine &&
      (other.end_line - other.start_line < candidate.endLine - candidate.startLine ||
        // A class written on one line has the same lines as its method.
        (candidate.chunkSymbolName !== null && other.symbol_name?.startsWith(`${candidate.chunkSymbolName}.`) === true)),
  );
}

/**
 * The symbol row an edge from candidate `c` is written from.
 *
 * For code outside every declaration it is the file's top-level row, which a
 * file has when the resolver found a call in such code and could read it whole.
 * A constant's chunk is such code: it carries the constant's name, and a row of
 * that name is some other declaration, a type as a rule.
 * Otherwise it is the candidate's own (of the rows of its name, the last that starts
 * at or before it, and none when that does not single one out), except for a
 * decorator on a member. Written above
 * a method, that is on the class's lines, so the candidate is the class, and
 * the edge is the member's: the row of the candidate's member that starts on
 * `memberLine`. When the candidate has no such member (a class nested in it
 * has, or the member has no symbol) there is no row and no edge. Written on
 * the member's own lines (a parameter's decorator, or one line with the
 * method), the candidate is already the member.
 */
async function callerRow(
  db: Db,
  c: Pick<Candidate, 'chunkSymbolName' | 'chunkType' | 'candidateFilePath' | 'startLine'>,
  fileId: number,
  memberLine: number | undefined,
  declarationsInFile: readonly CandidateChunkRecord[],
): Promise<{ readonly id: number } | undefined> {
  if (c.chunkSymbolName === null || c.chunkType === 'block') {
    return db.selectFrom('symbols').select('id').where('file_id', '=', fileId).where('kind', '=', SymbolKind.MODULE).executeTakeFirst();
  }
  if (memberLine === undefined) {
    // Two declarations in a file can share a name (a getter and a setter, a
    // static and an instance method, an interface and a function), so the
    // name alone gives the first of them (D159). The candidate is a chunk of
    // the one that starts last at or before it: on its own first line, or
    // further up when a long declaration was split and this is a later piece.
    const rows = await querySymbolByName(db, c.chunkSymbolName, c.candidateFilePath);
    const startLine = Math.max(...rows.filter((row) => row.line <= c.startLine).map((row) => row.line));
    return rowOnLine(rows, startLine) ?? (rows.length === 1 ? rows[0] : undefined);
  }
  const member = declarationsInFile.find(
    (other) => other.start_line === memberLine && other.symbol_name?.startsWith(`${c.chunkSymbolName ?? ''}.`) === true,
  );
  const name = member?.symbol_name ?? (c.startLine === memberLine ? c.chunkSymbolName : null);
  if (name === null) return undefined;
  return rowOnLine(await querySymbolByName(db, name, c.candidateFilePath), memberLine);
}

/**
 * The one row that starts on `line`. Two rows of a name on one line (a getter
 * and a setter written on a single line) cannot be told apart by anything
 * stored, and a wrong caller is worse than a missing edge, so that is none.
 */
function rowOnLine<Row extends { readonly line: number }>(rows: readonly Row[], line: number): Row | undefined {
  const onLine = rows.filter((row) => row.line === line);
  return onLine.length === 1 ? onLine[0] : undefined;
}

type PendingWrite =
  | { readonly kind: 'verdict'; readonly queriedSymbolId: number; readonly fileId: number; readonly line: number; readonly verdict: string; readonly mtime: number }
  | { readonly kind: 'edge'; readonly fromId: number; readonly toId: number; readonly callLine: number; readonly context: string };

/**
 * Run the checker pass over every tsconfig project in `config.resolved_project_root`.
 *
 * Two phases per project, kept strictly separate so the DB write lock is held
 * in short batches (§7.6) rather than across the compiler-heavy classify loop:
 * 1. Classify every candidate for the project against its program (no lock).
 * 2. Flush the resulting edge/verdict writes under `structure.lock` (short batch).
 */
/** One `files` row's identity and freshness stamp, keyed by path. */
export interface FileMeta {
  readonly id: number;
  readonly mtime: number;
}

/**
 * Look up `files` rows for `paths` in one pass, batched under SQLite's bound
 * parameter ceiling.
 *
 * Extracted from the checker pass so the batching is testable without standing
 * up a TypeScript program: the path list is every distinct candidate file in
 * one tsconfig project, accumulated across every symbol the pass examines, so
 * nothing in its construction bounds it below SQLite's bound-parameter ceiling
 * (`SQLITE_MAX_VARIABLES`, `./sqliteBatch.ts`). A single `IN` list past that
 * ceiling throws `too many SQL variables` and fails
 * the whole project's checker pass.
 *
 * Paths with no row are simply absent from the returned map — the caller
 * already treats that as "file row vanished mid-run" and skips the candidate.
 */
export async function loadFileMetaByPath(
  db: Db,
  paths: readonly string[],
): Promise<Map<string, FileMeta>> {
  const meta = new Map<string, FileMeta>();
  for (const batch of chunkValuesForSqlite(paths)) {
    const rows = await db
      .selectFrom('files')
      .select(['id', 'path', 'mtime'])
      .where('path', 'in', [...batch])
      .execute();
    for (const r of rows) meta.set(r.path, { id: r.id, mtime: r.mtime });
  }
  return meta;
}

export async function runCheckerPass(
  db: Db,
  chunkStore: Pick<ChunkStore, 'getAllChunks'>,
  config: ResolvedConfig,
  options: CheckerPassOptions = {},
): Promise<CheckerPassResult> {
  const startMs = Date.now();
  // Imported here so that an index made without `--checker` never loads the compiler.
  const resolver = options.resolver ?? new (await import('./ts-projects.js')).NativeTsProjects(config.resolved_project_root);

  let peakRssBytes = process.memoryUsage().rss;
  const rssTimer = setInterval(() => {
    const rss = process.memoryUsage().rss;
    if (rss > peakRssBytes) peakRssBytes = rss;
  }, 250);

  try {
    const { projects, skipped } = resolver.discoverProjects();
    const lockOptions = { maxRetries: 5, retryIntervalMs: 1_000, caller: 'checker-resolver' };

    // The results are a snapshot of one tree, so a run starts from none: what
    // an earlier run stored is computed again or is gone. Without this an edge
    // the pass no longer finds stays for as long as no file is written.
    const treeAtStart = await withLock(config.resolved_state_dir, 'structure', lockOptions, async () => {
      await removeCheckerResults(db);
      return indexedTreeStamp(db);
    });
    let indexChangedDuringPass = false;

    // --- Phase A: gather candidates (pure DB/FTS reads, no compiler) ---
    const allSymbols = await db
      .selectFrom('symbols as s')
      .innerJoin('files as f', 'f.id', 's.file_id')
      .select(['s.id', 's.name', 'f.path as file_path', 's.line'])
      .where('s.kind', 'not in', ['export', SymbolKind.MODULE])
      .execute();

    // A file named by two projects is given to the deeper. `ownedFiles` is what
    // each project's program is then built from: a root tsconfig that names
    // every package's files again is given the few no package names, and a
    // program of all of them is what ran the pass out of memory on n8n (D153).
    // A file a project names without owning is still loaded when an owned file
    // imports it.
    const fileToProject = new Map<string, TsProjectDescriptor>();
    const ownedFiles = new Map<string, string[]>();
    // Deepest first: discovery sorts by path, which puts a root `tsconfig.json`
    // ahead of `web/` and behind `packages/`, and the root must not own a
    // package's files in either case.
    const depth = (project: TsProjectDescriptor): number =>
      project.configDir === '.' || project.configDir === '' ? 0 : project.configDir.split('/').length;
    for (const project of [...projects].sort((a, b) => depth(b) - depth(a))) {
      const owned: string[] = [];
      for (const absFile of project.fileNames) {
        const rel = relPath(absFile, config.resolved_project_root);
        if (fileToProject.has(rel)) continue;
        fileToProject.set(rel, project);
        owned.push(absFile);
      }
      ownedFiles.set(project.configDir, owned);
    }

    const byProject = new Map<string, Candidate[]>();
    let potentialSitesOutsideScope = 0;

    // One full chunk scan up front, then Map lookups. Candidate collection
    // runs once per indexed symbol below; fetching chunks one-by-one instead
    // was measured at 50+ CPU-minutes on this monorepo (10,733 symbols)
    // without completing Phase A. Semantics are identical —
    // `collectPotentialMatchCandidates` only needs "chunks by id".
    const allChunks = await chunkStore.getAllChunks();
    const chunkById = new Map<string, CandidateChunkRecord>(allChunks.map((c) => [c.chunk_id, c]));
    const declarationsByFile = new Map<string, CandidateChunkRecord[]>();
    for (const chunk of allChunks) {
      if (chunk.symbol_name === null) continue;
      const inFile = declarationsByFile.get(chunk.file_path) ?? [];
      inFile.push(chunk);
      declarationsByFile.set(chunk.file_path, inFile);
    }
    const chunkSource: ChunkByIdSource = {
      getChunksByIds: (ids) =>
        Promise.resolve(ids.flatMap((id) => {
          const chunk = chunkById.get(id);
          return chunk === undefined ? [] : [chunk];
        })),
    };

    for (const sym of allSymbols) {
      const verifiedRows = await queryVerifiedCallers(db, [sym.id], false);
      // F10 (Stage 3): collectPotentialMatchCandidates now also returns an
      // optional truncatedMatchCount — Phase A has no use for it (it isn't a
      // tool-response summary), so it's destructured away and ignored here.
      const { candidates } = await collectPotentialMatchCandidates(db, chunkSource, sym.name, verifiedRows);
      for (const c of candidates) {
        const project = fileToProject.get(c.file_path);
        if (project === undefined) {
          potentialSitesOutsideScope++;
          continue;
        }
        const bucket = byProject.get(project.configDir) ?? [];
        bucket.push({
          symbolId: sym.id,
          symbolName: sym.name,
          queriedFilePath: sym.file_path,
          queriedLine: sym.line,
          candidateFilePath: c.file_path,
          startLine: c.start_line,
          endLine: c.end_line,
          chunkSymbolName: c.chunk_symbol_name,
          chunkType: c.chunk_type,
        });
        byProject.set(project.configDir, bucket);
      }
    }

    // --- Phase B: classify project by project, ONE program at a time ---
    let edgesUpgraded = 0;
    let classifiedDifferentDeclaration = 0;
    let classifiedNonCallSite = 0;
    let unresolved = 0;
    const perProjectTiming: CheckerProjectTiming[] = [];

    for (let i = 0; i < projects.length; i++) {
      const project = projects[i]!;
      options.onProject?.(project.configDir, i + 1, projects.length);
      const bucket = byProject.get(project.configDir);
      if (bucket === undefined || bucket.length === 0) continue; // nothing to check — don't pay program cost

      const t0 = Date.now();
      const handle = resolver.loadProgram({ ...project, fileNames: ownedFiles.get(project.configDir) ?? project.fileNames });
      const pending: PendingWrite[] = [];
      try {
        // File id/mtime cache — one query for the whole project's bucket
        // instead of one per candidate.
        const filePaths = [...new Set(bucket.map((c) => c.candidateFilePath))];
        const fileMeta = await loadFileMetaByPath(db, filePaths);

        for (const c of bucket) {
          const meta = fileMeta.get(c.candidateFilePath);
          if (meta === undefined) continue; // file row vanished mid-run — defensive

          const result = handle.classify({
            relFilePath: c.candidateFilePath,
            bareName: bareName(c.symbolName),
            startLine: c.startLine,
            endLine: c.endLine,
            queriedFilePath: c.queriedFilePath,
            queriedLine: c.queriedLine,
          });

          if (result.kind === 'unresolved') {
            unresolved++;
            continue;
          }

          // The verdict row is keyed by the candidate's OWN chunk identity (not
          // the checker's more-precise call line) — this must match
          // collectPotentialMatchCandidates' dedup key exactly, see _helpers.ts.
          const verdict: PendingWrite = {
            kind: 'verdict',
            queriedSymbolId: c.symbolId,
            fileId: meta.id,
            line: c.startLine,
            verdict: result.kind,
            mtime: meta.mtime,
          };

          if (result.kind === 'non_call_site') {
            classifiedNonCallSite++;
            pending.push(verdict);
            continue;
          }
          if (result.kind === 'resolves_to_different') {
            classifiedDifferentDeclaration++;
            pending.push(verdict);
            continue;
          }

          // result.kind === 'resolves_to_queried'. The declaration inside this
          // one that a call is written in is a candidate of its own.
          const declarationsInFile = declarationsByFile.get(c.candidateFilePath) ?? [];
          const call = result.calls.find(({ callLine }) => isInnermostDeclaration(c, callLine, declarationsInFile));
          if (call === undefined) {
            pending.push(verdict);
            continue;
          }
          const fromSymbol = await callerRow(db, c, meta.id, call.decoratedMemberLine, declarationsInFile);
          // With no row to write the edge from, the verdict is not stored
          // either: it takes the site off the review list, and a call known to
          // be real was then in neither list (D333).
          if (fromSymbol === undefined) continue;
          pending.push(verdict);

          // A call that resolves to a class is `new X()`, and the resolver's
          // rule for it stores the caller on the constructor X declares
          // (§10.3.1 rule 9). Stored on the class, the two rules disagree and
          // one caller is listed under both (D155).
          const [constructorId] = await constructorIdsOf(db, c.symbolId);

          pending.push({ kind: 'edge', fromId: fromSymbol.id, toId: constructorId ?? c.symbolId, callLine: call.callLine, context: call.context });
        }
      } finally {
        handle.dispose();
      }

      // --- Flush this project's writes in one short lock-held batch (§7.6) ---
      if (pending.length > 0) {
        await withLock(config.resolved_state_dir, 'structure', lockOptions, async () => {
          // Classification holds no lock, so the watcher or a read-time refresh
          // can have written a file since the programs were built. Its write
          // removed everything stored so far; storing more would put back
          // results of the tree before it.
          if ((await indexedTreeStamp(db)) !== treeAtStart) {
            await removeCheckerResults(db);
            indexChangedDuringPass = true;
            return;
          }
          for (const w of pending) {
            if (w.kind === 'verdict') {
              await db
                .insertInto('checker_verdicts')
                .values({
                  queried_symbol_id: w.queriedSymbolId,
                  call_site_file_id: w.fileId,
                  call_site_line: w.line,
                  verdict: w.verdict,
                  call_site_mtime: w.mtime,
                })
                .onConflict((oc) =>
                  oc.columns(['queried_symbol_id', 'call_site_file_id', 'call_site_line']).doUpdateSet((eb) => ({
                    verdict: eb.ref('excluded.verdict'),
                    call_site_mtime: eb.ref('excluded.call_site_mtime'),
                  })),
                )
                .execute();
            } else {
              const [insert] = await db
                .insertInto('edges')
                .values({
                  from_id: w.fromId,
                  to_id: w.toId,
                  edge_type: 'POTENTIAL_CALL',
                  resolution: 'checker',
                  call_line: w.callLine,
                  context: w.context,
                })
                .onConflict((oc) => oc.doNothing())
                .execute();
              // Rows that landed, not attempts: ON CONFLICT collapses several
              // call sites in one caller and a pair a heuristic rule already
              // verified (3,935 attempts to 1,885 rows on the first monorepo run).
              edgesUpgraded += Number(insert?.numInsertedOrUpdatedRows ?? 0n);
            }
          }
        });
      }

      perProjectTiming.push({
        configDir: project.configDir,
        fileCount: project.fileNames.length,
        candidateCount: bucket.length,
        durationMs: Date.now() - t0,
      });
      if (indexChangedDuringPass) break;
    }

    return {
      projectsChecked: perProjectTiming.length,
      projectsSkipped: skipped,
      symbolsChecked: allSymbols.length,
      potentialSitesOutsideScope,
      edgesUpgraded: indexChangedDuringPass ? 0 : edgesUpgraded,
      classifiedDifferentDeclaration,
      classifiedNonCallSite,
      unresolved,
      perProjectTiming,
      peakRssBytes,
      durationMs: Date.now() - startMs,
      indexChangedDuringPass,
    };
  } finally {
    clearInterval(rssTimer);
    resolver.close();
  }
}
