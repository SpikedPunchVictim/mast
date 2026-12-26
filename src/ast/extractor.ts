import type { Chunk, Language, SymbolRecord, ImportRecord, EdgeRecord } from './types.js';

// ---------------------------------------------------------------------------
// Language extractor contract (§13.4)
// ---------------------------------------------------------------------------

/**
 * One `identifier_fts` row: the identifier tokens extracted from a chunk.
 * Produced by the extractor (not the graph layer) because what counts as an
 * "identifier" is a language-level judgment — e.g. markdown prose contributes
 * none, since a doc that merely mentions a symbol name is not a call site.
 */
export interface IdentifierRow {
  readonly chunk_id: string;
  /** Space-separated identifier tokens for the FTS index. */
  readonly identifiers: string;
}

/**
 * File-level `export * from './x'` (star barrel re-export). Named re-exports
 * need no dedicated record — they ride the existing symbols + edges pipeline
 * (a marker symbol of kind `export` plus a RE_EXPORTS edge, §10.1). Stars
 * have no per-symbol identity, so they persist as `re_export_files` rows.
 */
export interface StarReExportRecord {
  readonly module: string;
  /** Resolved relative path for intra-monorepo targets; null for external. */
  readonly resolvedPath: string | null;
  /** 1-indexed source line of the `export *` statement. */
  readonly line: number;
}

/**
 * Everything the indexing pipeline needs from one source file. Each extractor
 * owns the full story for its language: languages without a symbol graph
 * (markdown) return empty `symbols` / `edges` / … and the pipeline needs no
 * per-language branches.
 */
export interface FileExtraction {
  /** Concrete language of THIS file — may differ from the extractor's primary
   *  language (the TypeScript extractor also handles `.js`/`.jsx`). */
  readonly language: Language;
  readonly chunks: readonly Chunk[];
  readonly symbols: readonly SymbolRecord[];
  readonly imports: readonly ImportRecord[];
  readonly edges: readonly EdgeRecord[];
  /**
   * Either empty, or **exactly one row per chunk, in chunk order** — including
   * chunks whose identifier bag is empty. `extractFile` relies on that positional
   * correspondence to re-key rows after `dedupeChunkIds`, and drops the empty ones
   * afterwards; a partial list cannot be re-keyed, because `chunk_id` does not
   * identify a chunk uniquely before dedup (D040).
   */
  readonly identifierRows: readonly IdentifierRow[];
  readonly starReExports: readonly StarReExportRecord[];
  /**
   * The parser could not read part of the file, and what it declares may be
   * missing here or stand inside another declaration (D381).
   */
  readonly partlyRead: boolean;
}

/** Per-run knobs passed to every extractor; each reads what applies to it. */
export interface ExtractorOptions {
  /** Absolute project root — used for import specifier resolution (§13.7). */
  readonly projectRoot: string;
  /** Source lines expanded around AST boundaries in stored content. */
  readonly contextLines: number;
  /** Lines above which a declaration/section splits into sub-chunks (§10.1). */
  readonly chunkSplitThreshold: number;
  /** Max ATX heading level that starts a markdown doc chunk (§10.1). */
  readonly markdownHeadingDepth: number;
}

/**
 * Contract every language extractor must satisfy.
 *
 * Parsing strategy is the implementer's concern — the TypeScript extractor
 * parses with tree-sitter internally, the markdown extractor line-scans. The
 * pipeline (extract.ts) only dispatches by extension and consumes the
 * `FileExtraction`; it never special-cases a language.
 */
export interface LanguageExtractor {
  /** Primary language identifier for this extractor. */
  readonly language: Language;
  /** File extensions this extractor handles (e.g. `['.ts', '.tsx']`). */
  readonly extensions: readonly string[];
  /**
   * Extract everything the index needs from one file. Called once per file
   * per index run. May throw on unparseable input — the indexer catches and
   * logs per §7.1 (never aborts the full run).
   *
   * @param src - Raw UTF-8 source text.
   * @param filePath - Relative to project root; used in chunk IDs.
   * @param fileMtime - File modification time at index time (unix seconds).
   */
  extract(src: string, filePath: string, fileMtime: number, options: ExtractorOptions): FileExtraction;
}
