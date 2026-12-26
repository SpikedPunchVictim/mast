/** All domain types shared across MAST subsystems. */

// ---------------------------------------------------------------------------
// Core index types
// ---------------------------------------------------------------------------

export type ChunkType =
  | 'function'
  | 'method'
  | 'class_shell'
  | 'interface'
  | 'type'
  | 'export'
  | 'block'
  /** Markdown document section (heading-based chunking, §10.1). */
  | 'doc';

export type Language = 'typescript' | 'javascript' | 'markdown';

/**
 * A single indexed code chunk — maps to one AST declaration (or a sub-chunk
 * when the declaration exceeds `chunk_split_threshold` lines).
 *
 * `start_line` / `end_line` always reflect AST declaration boundaries.
 * `content` may extend `context_lines` beyond those boundaries for display.
 */
export interface Chunk {
  readonly chunk_id: string;       // sha256(file_path + ":" + start_line)
  readonly file_path: string;      // relative to project_root
  readonly start_line: number;     // 1-indexed, AST boundary
  readonly end_line: number;       // 1-indexed, inclusive, AST boundary
  readonly content: string;        // raw source, context_lines-expanded
  readonly chunk_type: ChunkType;
  readonly symbol_name: string | null;
  /** Enclosing class name for `method` chunks; null for all others. */
  readonly parent_symbol: string | null;
  readonly is_exported: boolean;
  readonly language: Language;
  readonly file_mtime: number;     // unix seconds at index time
  /**
   * sha256 of the symbol's signature (declaration up to, not including, the
   * body). Transient: computed from the AST during extraction and consumed by
   * `symbolsFromChunks`; NOT persisted to chunks.lance. Undefined on
   * `block` chunks and on chunks reconstructed from the store.
   */
  readonly declaration_hash?: string;
  /**
   * sha256 of the symbol's body. For `class_shell`, the sorted member
   * signatures (no method bodies), per §10.1. Transient — see `declaration_hash`.
   */
  readonly body_hash?: string;
  /**
   * True on the second and later sub-chunks of a split declaration. The split
   * is for search; the graph has one symbol per declaration (§10.3), so
   * `symbolsFromChunks` skips these (D097). Transient — see `declaration_hash`.
   */
  readonly continues_declaration?: true;
  /**
   * On a `class_shell`: the members the class declares that get no chunk and
   * no symbol. Absent when there are none. Transient — see `declaration_hash`.
   */
  readonly class_fields?: ClassFieldNames;
  /** On a `method`: declared `static`. Transient — see `declaration_hash`. */
  readonly is_static?: true;
  /**
   * On a function or a method: what it writes for each of its parameters, in
   * the order a call gives them (R-25). Transient — see `declaration_hash`.
   */
  readonly params?: readonly ParamSignature[];
  /**
   * On a `class_shell`: the decorators on the class and on its members, as
   * written, without `@`. The outline leaves them out, and a decorator
   * without parentheses has no edge, so without this no answer lists it
   * (D395). Not stored: it goes into the chunk's identifiers.
   */
  readonly decorators?: readonly string[];
  /**
   * On a class or an interface: the `Event<X>` members it declares, with the
   * type argument each hands its listener (R-22). Transient — see
   * `declaration_hash`.
   */
  readonly events?: readonly EventSignature[];
  /**
   * On an interface or a type alias: the function-valued properties it
   * declares (O). Transient — see `declaration_hash`.
   */
  readonly properties?: readonly ObjectProperty[];
}

/**
 * The names a class declares as a field, a `declare`d property or a
 * constructor parameter property. None of these has a symbol row, and a class
 * that has one of the name still declares the name: a call of it does not run
 * the method a class above declares (D115). Static and instance members are
 * two namespaces.
 */
export interface ClassFieldNames {
  readonly instance: readonly string[];
  readonly static: readonly string[];
  /**
   * The instance names declared with `?`, which a value of the type may not
   * have. Absent when there is none.
   */
  readonly optional?: readonly string[];
}

/**
 * What a declaration writes for one of its parameters, as `symbols.fields`
 * holds it (R-25). `callback` is the type each parameter of a written function
 * type names, in order, and null for one that names no class: what a function
 * passed at this position takes.
 */
export interface ParamSignature {
  /** The name bound, or null when the parameter is destructured. */
  readonly name: string | null;
  /** The one class the annotation names, or null for a union, an array, a type parameter. */
  readonly type: string | null;
  /** For a parameter annotated with a function type: what each of its parameters is. */
  readonly callback?: readonly (string | null)[];
  /**
   * For a parameter annotated with an object type: its function-valued
   * properties and the parameter types each takes (O). A named type has none
   * here; `type` names it and its own row carries them.
   */
  readonly properties?: readonly ObjectProperty[];
}

/** A function-valued property of an object type, and what each of its parameters is (O). */
export interface ObjectProperty {
  readonly name: string;
  readonly callback?: readonly (string | null)[];
}

/**
 * A symbol row's `fields` as stored: a class's member names (D115), a function
 * or method's parameters (R-25), or a type alias's members. One column holds
 * all three, so a reader parses the key it wants and leaves the others.
 */
export interface SymbolFields {
  readonly instance?: readonly string[];
  readonly static?: readonly string[];
  readonly optional?: readonly string[];
  readonly params?: readonly ParamSignature[];
  /**
   * The `Event<X>` members the type declares, by member name (R-22): a call in
   * another file hands the listener passed at the first position one `X`.
   */
  readonly events?: readonly EventSignature[];
  /**
   * The function-valued properties the type declares, by name (O): an object
   * literal passed as a parameter of this type may hold a function there.
   */
  readonly properties?: readonly ObjectProperty[];
}

/** An `Event<X>`-typed member and the type its listener is given (R-22). */
export interface EventSignature {
  readonly member: string;
  readonly type: string;
}

/**
 * Listed among the instance names of a type alias that has a part the
 * extractor could not read (a mapped type, a union, `Pick<…>`): after the
 * types it names, it has members nobody listed. No member is called `*`.
 */
export const UNLISTED_MEMBERS = '*';

/**
 * Listed among the field names of a class that has a member the extractor
 * cannot name: a field with a computed name (`[key] = …`), or, on the static
 * side, whatever a namespace of the class's name exports. A walk that asks the
 * class for any member stops there. No member is called `[]`.
 */
export const UNNAMED_MEMBERS = '[]';

/**
 * The name of a parent record for a parent with no one name (`extends ns.T`,
 * `extends mixin(Base)`). No row has it, so the record is never placed, and a
 * parent that is not placed is where a walk for a member stops.
 */
export const UNNAMED_PARENT = '?';

/**
 * Between the names of a union a receiver is declared with (`A|B`), where one
 * name would be. No type name has it. A call record is written for each name,
 * with the whole in `oneOf`.
 */
export const UNION_SEPARATOR = '|';

/**
 * The `edgeType` of a record that says what a member of a class or an
 * interface is declared to be. It makes no row of `edges`: it is stored in
 * `member_types`, which has the member's name in its key.
 */
export const TYPED_AS = 'TYPED_AS';

/** The member a `TYPED_AS` record is about, and how its type was written. */
export interface TypedMember {
  readonly name: string;
  readonly isStatic: boolean;
  /** The type is what calling the member returns, not what reading it gives. */
  readonly isCall: boolean;
  /** The type was written inside `Promise<…>`: it is what awaiting the value gives. */
  readonly awaited: boolean;
  /** Read off `= new X()` and not off an annotation, so the name is a value's. */
  readonly constructed?: true;
  /**
   * Which part of an intersection the record's type is, counted from 0 in the
   * order written (`A & B`: `B` is 1). Left out for the first part and for a
   * type that is no intersection.
   */
  readonly part?: number;
  /**
   * The type is written `this`: whatever the member was read on, which is the
   * owner or a type below it. The record names the owner.
   */
  readonly self?: true;
  /**
   * The record is about a name the file exports that has no row, and about
   * no member: `name` is that name, and there is no owner. Stored in
   * `constant_types`. The record's `toName` is the type of a constant that
   * says one, and `UNTYPED` for any other: the file exports the name, which is
   * then nothing an `export *` of the file brings in under it.
   */
  readonly constant?: true;
  /**
   * The type is whatever the class written as this argument of the call
   * constructs (`get<T>(type: new () => T): T`), counted from 0. The record
   * names the owner, and the caller's file says which class. With `self`,
   * the type is the value given there as it is (`add<T>(o: T): T`), which
   * the caller's file says where it writes `new X(…)`.
   */
  readonly argument?: number;
  /**
   * With `argument`, on a member declared several ways: the record names, in
   * place of the owner, the type another signature takes at that position,
   * and the position holds only if no class is a value of that type, which
   * the type's own file says (`refusesAClass` in the store).
   */
  readonly unlessGiven?: true;
  /**
   * The type named is generic and written with the declaration's own type
   * parameter as this one of its type arguments, counted from 0, and with
   * that parameter nowhere else in them. Without `argument`, the record is
   * about what a function returns (`make<T>(…): Ref<T>`), which then carries
   * whatever type argument a call of it writes. With `argument`, the record
   * names the type of the parameter at that position and not what the call
   * returns: the call returns the type the value given there carries
   * (`use<T>(ref: Ref<T>): T`).
   */
  readonly typeArgument?: number;
  /**
   * The record is about a constant of the file set to a call of a function
   * with one type argument written (`const ref = make<X>(…)`), and about no
   * member: `name` is the constant, there is no owner, and the record's
   * `toName` is `X`. Stored in `made_constants`.
   */
  readonly madeBy?: MadeBy;
  /**
   * The record is about a constant of the file set to a method bound to the
   * value it was read from (`const run = tool.run.bind(tool)`), and about no
   * member: `name` is the constant, there is no owner, and the record's
   * `toName` is the type `tool` is declared with. Stored in `bound_constants`.
   */
  readonly boundTo?: BoundTo;
  /**
   * The record is about a name a `declare module '<specifier>' { … }` block of
   * the file declares (a class, an interface, a function), and about no member:
   * `name` is the declared name, there is no owner, and the record's `toName`
   * is the specifier, which `toResolvedPath` places as an import is. Stored in
   * `module_augmentations`. A name so declared has members and overloads that
   * the file declaring it does not list (D186, D192).
   */
  readonly augments?: true;
}

/** The method a constant was bound from. */
export interface BoundTo {
  readonly member: string;
  /** The constant is declared in an `export` statement. */
  readonly isExported: boolean;
}

/** The function a constant was set to a call of, placed as a record's own name is. */
export interface MadeBy {
  readonly name: string;
  /** As `EdgeRecord.importModule`. */
  readonly importModule?: string | null;
  /** The constant is declared in an `export` statement. */
  readonly isExported: boolean;
}

/**
 * The `member` of a chain step that is no member: the call of the function
 * the chain starts at (`f().m()`), and of the `TYPED_AS` record that says what
 * calling a function returns. No member has this name.
 */
export const RETURNED = '';

/** The `toName` of a record about an exported name (`TypedMember.constant`) that says no one type. */
export const UNTYPED = '';

/** One member read on the way to the method a chained call ends with. */
export interface ChainStep {
  /** The member's name, or `RETURNED` for the call of the function the chain starts at. */
  readonly member: string;
  /** The member is called (`a.b().m()`), and the next step is on what it returns. */
  readonly called?: true;
  /** The value is awaited before the next step. */
  readonly awaited?: true;
  /**
   * On a called step: what is written at each position of the call, for the
   * positions that are a bare name the file imports or may declare, such a
   * name constructed (`new X(…)`), or a call the file's own rules place the
   * receiver of, and null for any other. Absent when no
   * position is one of the two, when one of them is a spread, and when the
   * call writes its type arguments out.
   */
  readonly args?: readonly (StepArgument | null)[];
}

/** A name written as an argument of a call in a chain, placed as a record's own name is. */
export interface StepArgument {
  readonly name: string;
  /** The argument is written `new X(…)` and `name` is `X`: a value of the class, not the class. */
  readonly constructed?: true;
  /**
   * As `EdgeRecord.importModule`: the module the file imports the name from,
   * and null when it imports no such name. Every record the extractor returns
   * says one of the two.
   */
  readonly importModule?: string | null;
  /**
   * The argument is a call (`a.make()` in `s.add(a.make())`) and the value is
   * what it returns: `name` is the class its chain starts at, as the part
   * before the dot of an edge's `toName` is, read by `resolution`, and
   * `through` is the members read from there, the last of them the call.
   * `inStaticMethod` as on an edge.
   */
  readonly called?: CalledArgument;
}

/** The call a `StepArgument` is, as the chain an edge would carry to a method called on it. */
export interface CalledArgument {
  readonly resolution: CallerResolution;
  readonly through: readonly ChainStep[];
  readonly inStaticMethod?: true;
}

/**
 * What a namespace import's local name stands for in an import record's
 * `aliases`: every export of the module. No export can have this name.
 */
export const WHOLE_MODULE = '*';

/** Stability hashes stored per chunk for incremental reindex optimisation. */
export interface ChunkHashes {
  readonly chunk_id: string;
  /** sha256 of signature text only (excludes body). */
  readonly declaration_hash: string;
  /** sha256 of body text; for class_shell, over sorted member signatures. */
  readonly body_hash: string;
}

// ---------------------------------------------------------------------------
// Graph population records (produced by AST extraction, consumed by populate.ts)
// ---------------------------------------------------------------------------

export interface SymbolRecord {
  readonly name: string;
  /** `function | class | interface | type | const | method` */
  readonly kind: string;
  readonly line: number;
  readonly isExported: boolean;
  /** sha256 of signature text only (excludes body). */
  readonly declarationHash: string | null;
  /** sha256 of body text; for class_shell, over sorted member signatures. */
  readonly bodyHash: string | null;
  /** On a method: declared `static`. */
  readonly isStatic?: true;
  /** On a declaration that is the file's default export (D148). */
  readonly isDefaultExport?: true;
  /**
   * On a class: its fields, which have no row of their own; on a function or a
   * method: its parameters (R-25). Absent when it has neither.
   */
  readonly fields?: SymbolFields;
}

export interface ImportRecord {
  readonly module: string;
  readonly symbols: readonly string[];
  /**
   * Local name to exported name, for each specifier written `{ a as b }`.
   * `symbols` holds the exported name, which is what a change to the module is
   * matched on; this is what the importing file calls it. A namespace import's
   * local name is here too, under `WHOLE_MODULE`. Absent when there is neither.
   */
  readonly aliases?: Readonly<Record<string, string>>;
  /**
   * The names under which the file exports all of this module: `ns` for
   * `export * as ns from`, and for `import * as ns from` followed by
   * `export { ns }`. It is the only record that a name a file exports is a
   * namespace, and of which module. Absent when there is none.
   */
  readonly exportedAs?: readonly string[];
  readonly isExternal: boolean;
  /** Resolved relative path for intra-monorepo imports; null for external. */
  readonly resolvedPath: string | null;
}

/**
 * A call written inside a function that was passed as a call's argument, on a
 * parameter of that function whose type the callee's declaration writes
 * (R-25). The call cannot be placed where it is written — the declaration is
 * usually another file's — so the edge is placed when it is stored, from the
 * `params` that declaration's row carries.
 */
export interface CallbackParameter {
  /** The declaration the function is passed to, as the call reaches its name. */
  readonly callee: string;
  /**
   * Where that name comes from: the specifier of the namespace import that
   * binds it, or absent when the calling file's own imports and declarations
   * place it (the rule every call on a name gets).
   */
  readonly importModule?: string;
  /** How the declaration was reached, which is how it is placed. */
  readonly resolution: CallerResolution;
  /** The position of the argument the function is passed at. */
  readonly position: number;
  /** The position of the parameter within the written function type. */
  readonly index: number;
  /**
   * The property of an argument object literal the function is written under
   * (O). Absent when the function is the argument itself.
   */
  readonly property?: string;
}

export interface EdgeRecord {
  readonly fromName: string;
  /**
   * The line of the declaration the record comes from, as its symbol has it.
   * Two declarations in a file can have one name (a static and an instance
   * member, a getter and a setter, an interface merged with a class), and the
   * line says which of them holds the edge (D121). Absent on a `RE_EXPORTS`
   * record, whose source is the marker of the name.
   */
  readonly fromLine?: number;
  readonly toName: string;
  /** `PARENT_OF` only: the line of the member, which says which row of the name it is (D121). */
  readonly toLine?: number;
  readonly edgeType: string;
  /** How a POTENTIAL_CALL receiver was statically linked (§10.3.1). */
  readonly resolution?: CallerResolution;
  /**
   * Where the first name of `toName` comes from, for a call, `extends` or
   * `implements` record: the specifier of the import that binds it, or `null`
   * when the file does not import it. `toName` then carries the name the module
   * exports, not a local alias. Absent on a record built without this
   * knowledge, which is placed by name.
   */
  readonly importModule?: string | null;
  /**
   * On a call whose receiver is declared with a union: the union, as the names
   * written joined by `UNION_SEPARATOR`. One record is written for each name,
   * and the call has an edge only when every one of them is placed. On one
   * row, the members inherit the method from one declaration and the edge is
   * like any other. On several, each record has an edge marked as one of that
   * many, unless `receiverTested`.
   */
  readonly oneOf?: string;
  /**
   * On a call whose receiver has a declared type: the receiver, or something
   * read from it, is tested or assigned to before the call in the function
   * the call is written in. The compiler may then know the receiver to be
   * fewer of a union's members than it was declared with, so a call that
   * leads to several declarations has no edge.
   */
  readonly receiverTested?: true;
  /**
   * On a call written on `(await x)`: what the call is on is what awaiting the
   * receiver gives, which is the receiver's own type only when neither it nor a
   * type above it has a `then` (D185). The extractor reads the `await` away
   * before any type is known, so the type is asked for when the edge is stored:
   * no edge when it has a `then`, or a parent with no row that may declare one.
   */
  readonly receiverAwaited?: true;
  /**
   * As `receiverTested`, wider: a method was called on the receiver earlier in
   * the function and its result decides something (a condition, an argument),
   * as `if (e.hasModel())` and `assertType(e.hasModel())` do. The compiler
   * narrows the receiver by such a call when the method is a type predicate.
   */
  readonly receiverQueried?: true;
  /**
   * On an `EXTENDS` or `IMPLEMENTS` record whose parent is written through a
   * namespace import (`extends ns.X`). The edge stored for it says so
   * (`NAMESPACE_PARENT`), because a call that reaches a method through it, on a
   * receiver tested before the call, has no edge (see `populate.ts`).
   */
  readonly viaNamespace?: true;
  /**
   * On a call whose receiver is a chain (`a.b.c.m()`): the members read, in
   * order, between the receiver `toName` begins with and the method it ends
   * with (`b` and `c`). The receiver is placed as the rule places it, and each
   * member by the type stored for it on the row reached so far. No edge when a
   * member on the way has no stored type.
   */
  readonly through?: readonly ChainStep[];
  /** On a `TYPED_AS` record: the member of `fromName` that `toName` is the type of. */
  readonly member?: TypedMember;
  /**
   * On a call whose receiver is a parameter of a function passed as a call's
   * argument: where that function was passed, so the call is placed from the
   * callee's stored parameter list (R-25). `toName` is then the parameter's own
   * name, which places nothing on its own.
   */
  readonly callback?: CallbackParameter;
  /**
   * On a `this_method` or `super_method` call written in a static method,
   * where `this` is the class and `super` the class above it, so the member
   * called is a static one (D118).
   */
  readonly inStaticMethod?: true;
  /** 1-indexed source line of the call site (POTENTIAL_CALL only). */
  readonly callLine?: number;
  /** Trimmed source text of the call-site line (POTENTIAL_CALL only). */
  readonly context?: string;
  /**
   * RE_EXPORTS only: the re-export's own module specifier resolved to a real
   * indexed file (null for an external/unresolvable module). This is the file
   * evidence `insertEdges` must use to pick the target when two files export a
   * same-named symbol — without it, resolution falls back to a bare-name match
   * across the whole graph, which races on insertion order (the RE_EXPORTS
   * sibling of the POTENTIAL_CALL false-green fixed in `populate.ts`;
   * IMPLEMENTATION_PLAN_VEXP.md §P, "Sibling false-green"). Undefined for
   * every other edge type.
   */
  readonly toResolvedPath?: string | null;
  /**
   * Set on a `RE_EXPORTS` record for `export { a as b }` with no `from`, where
   * `a` is a declaration of this file. The record makes no edge: `b` has a row
   * of its own, of `a`'s kind (§10.1). It is written to `reexport_aliases`, by
   * which an import of `b` is placed on `a` (D124).
   */
  readonly localAlias?: true;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface MastConfig {
  readonly state_dir: string;
  readonly project_root: string;
  readonly file_extensions: readonly string[];
  readonly exclude_patterns: readonly string[];
  /**
   * Dot directories to walk, as paths relative to the project root (ADR 018).
   * Default empty: a dot-leading directory is skipped unless it is named here,
   * and one nested inside a named directory needs its own entry.
   * `exclude_patterns` still applies inside them.
   */
  readonly include_dot_dirs: readonly string[];
  /**
   * Leave out the files git ignores (D068). Default false: a generated client
   * that is not committed is code an agent may ask about.
   */
  readonly respect_gitignore: boolean;
  /** Reciprocal Rank Fusion constant k (default 60). */
  readonly rrf_k: number;
  /**
   * F18 kill-switch (M2 decision memo condition 3): fuses the declaration-exact
   * ranker (ranker D, `src/search/declex.ts`) into `mast_search` ranking as a
   * third RRF input. Default true. Set false to restore pre-F18 ranking
   * without a code change.
   */
  readonly declaration_exact_ranker: boolean;
  /** Lines above which a declaration is split into overlapping sub-chunks. */
  readonly chunk_split_threshold: number;
  /** Source lines before/after AST boundaries included in stored content. */
  readonly context_lines: number;
  /**
   * Maximum ATX heading level that starts a new markdown doc chunk (§10.1).
   * Headings deeper than this fold into their enclosing section. Default 2 —
   * "one chunk per `##` section".
   */
  readonly markdown_heading_depth: number;
}

// ---------------------------------------------------------------------------
// Index metadata (index.json)
// ---------------------------------------------------------------------------

export interface IndexMeta {
  schema_version: string;
  /**
   * The `mast_version` of the build that wrote this stamp, or absent when the
   * build did not record one — every stamp written before this field existed.
   *
   * Recorded because `schema_version` cannot tell two builds of one schema
   * apart, and that is the case that did the damage: D080's index churn was a
   * server running old code at the current schema, where every version
   * comparison in the tree agreed with itself (S-2). Unlike the writer record,
   * which `mast_status` believes only while a lease is held, this survives the
   * process that wrote it.
   */
  mast_version?: string;
  last_indexed: string | null;   // ISO 8601, null when never indexed
  file_count: number;
  chunk_count: number;           // a close estimate after an incremental run; `mast status` counts
  parse_errors?: number;         // files skipped in the last index run due to parse failures
  write_errors?: number;         // files skipped in the last index run due to chunk-store write failures — never conflated with parse_errors (GITNEXUS_COMPARISON.md §15.3 item 3)
  seed_commit?: string;          // git rev baked into Docker seed layer
  /**
   * Set on a copy of the main checkout's index until a run has compared it with
   * this worktree's files. Reads refuse it. A run writes its stamp anew, without this.
   */
  awaiting_first_run?: boolean;
  /**
   * What `awaiting_first_run` becomes once that run has written every file and
   * has yet to link them. Reads that use links still refuse it.
   */
  awaiting_links?: boolean;
}

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

/** Attached to every read-tool response to track token savings. */
export interface ToolStats {
  readonly tool: string;
  readonly tokens_returned: number;
  readonly tokens_full_file_upper_bound: number;
  readonly files_referenced: readonly string[];
  /** 1 - (tokens_returned / tokens_full_file_upper_bound) */
  readonly efficiency_ratio: number;
  readonly duration_ms: number;
}

// ---------------------------------------------------------------------------
// MCP tool I/O types
// ---------------------------------------------------------------------------

// --- mast_search ---

export interface SearchInput {
  readonly query: string;
  readonly limit?: number;
  readonly language?: Language | null;
  readonly file_pattern?: string | null;
  readonly chunk_type?: ChunkType | null;
  readonly only_exported?: boolean;
}

/**
 * Presentation hint attached by the post-RRF shell/method dedup pass
 * (§9 mast_search). Exactly one shape:
 * - a surviving `method` whose class shell was suppressed carries
 *   `{ parent_symbol }` — "the class outline also matched";
 * - a surviving `class_shell` whose methods were suppressed carries
 *   `{ methods_matched }` — the qualified method names that also matched.
 */
export type RelatedHint =
  | { readonly parent_symbol: string }
  | { readonly methods_matched: readonly string[] };

export interface SearchResult {
  readonly file_path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly content: string;
  readonly chunk_type: ChunkType;
  readonly symbol_name: string | null;
  readonly parent_symbol: string | null;
  readonly is_exported: boolean;
  readonly match_score: number | null;       // BM25 score (negative); null when no FTS hit
  readonly rank: number;
  readonly match_snippet: string | null;
  /** Present only when the shell/method dedup pass suppressed a counterpart. */
  readonly related?: RelatedHint;
  /**
   * Stat-and-flag staleness (F7, split into its own field by C1). Set when
   * this result's `file_path` stat'd with a different mtime than its indexed one,
   * or the stat failed (file deleted/renamed) — `mast_search` can return
   * results spanning dozens of files, so unlike the single-file JIT-refresh
   * tools (whose `file_busy_returning_stale_cache` field means a refresh was
   * ATTEMPTED and lost to contention) no refresh is ever attempted here: no
   * lock is taken, no re-parse happens, only a `statSync`. Treat this
   * result's line coordinates as untrustworthy until a `mast_reindex` call,
   * or any JIT-refreshing tool call against the file, heals it — staleness
   * is NOT self-healing across repeated `mast_search` calls on its own.
   * Omitted when false, never present-and-false. See MAST_SPEC.md §9.0's
   * "Confidence signals (C1)" table for how this relates to the other
   * confidence fields.
   */
  readonly stale?: true;
}

/**
 * A "did you mean" candidate surfaced when a search returns no results.
 * Advisory only — suggestions are never counted as results (§9 mast_search).
 */
export interface SearchSuggestion {
  readonly symbol: string;
  readonly file_path: string;
  /**
   * Why this symbol is a candidate — e.g. "similar symbol name",
   * "matched split query terms", "identifier near-miss".
   */
  readonly reason: string;
}

/** Present only on an empty answer, when the question could not have found anything: no such file, or a pattern no file matches. */
export interface EmptyBecauseField {
  readonly empty_because?: string;
}

export interface SearchResponse extends EmptyBecauseField {
  readonly results: readonly SearchResult[];
  /**
   * Present (possibly empty) only when `results` is empty — the zero-result
   * assist path ran. Omitted entirely when results were found.
   */
  readonly suggestions?: readonly SearchSuggestion[];
  /**
   * M6 (`eval/GITNEXUS_COMPARISON.md` §13.8 item 4, MAST_SPEC.md §9.0 "Empty-index
   * signal"). Present (`true`) only when the primary result set (`results`
   * here) came back empty AND the `chunks` table has zero rows at that
   * moment — i.e. this response's emptiness is explained (at least in part)
   * by "nothing is indexed yet, or you pointed at the wrong state dir", not
   * merely "no match". An ordinary zero-result query against a populated
   * index never carries this flag. Independent of `suggestions` — a truly
   * empty index yields no suggestions either, but the two fields are not
   * coupled; either may be present without the other. Omitted entirely when
   * false, never present-and-false (the `stale` field's omitted-when-false
   * convention, §9.0). Computed by `mcp/tools/_helpers.ts`'s `isIndexEmpty`,
   * called only on the empty-result path so a non-empty response pays
   * nothing extra.
   */
  readonly index_empty?: true;
  /**
   * Files on disk that the index has never seen, as of the server's last
   * freshness measurement. Present only when the count is one or more, and
   * only when the surface has a freshness probe wired (`AppContext.freshness`)
   * that has completed a measurement — omitted, never present-and-zero, per
   * the `stale`/`index_empty` omitted-when-false convention (MAST_SPEC.md
   * §9.0).
   *
   * Where `index_empty` says "nothing is indexed", this says "the index is
   * populated but behind": these `results` were ranked over a corpus that is
   * missing N files, so a zero-hit or thin result set may mean "not indexed"
   * rather than "not present". Advisory only — it does not say whether any of
   * the N would have matched this query.
   *
   * Read from a TTL-cached value (`mcp/freshness-probe.ts`); computing it on
   * the request path would cost a full project walk per search.
   */
  readonly unindexed_files?: number;
  readonly _stats: ToolStats;
}

// --- mast_project_skeleton ---

export interface ProjectSkeletonInput {
  readonly directory?: string | null;
  readonly max_depth?: number;
  readonly file_pattern?: string | null;
}

export interface FileSkeleton {
  readonly file_path: string;
  readonly exports: readonly string[];
}

export interface ProjectSkeletonResponse extends EmptyBecauseField {
  readonly files: readonly FileSkeleton[];
  /** @see {@link SearchResponse.index_empty} — same empty-index signal, keyed on `files`. */
  readonly index_empty?: true;
  /**
   * Files on disk that the index has never seen, when the count is known and
   * non-zero (D054). Omitted when the index is complete, and equally when no
   * measurement has landed yet — absent means *not warned*, never *verified
   * clean*.
   *
   * The results below were computed over a corpus missing this many files, so
   * an empty or thin answer may mean "not indexed" rather than "not present".
   * Distinct from {@link SearchResponse.index_empty}, which is the
   * all-or-nothing case; this is the partial one.
   */
  readonly unindexed_files?: number;
  readonly _stats: ToolStats;
}

// --- mast_exports ---

export interface ExportsInput {
  readonly file_path: string;
}

export interface ExportEntry {
  /** `default` for `export default x`, `export=` for `export = x`. A default without a name has its file's. */
  readonly name: string;
  readonly kind: string;
  readonly signature: string;
  readonly line: number;
  readonly doc: string | null;
  /** The module it is exported from, as written. Absent when this file declares it. */
  readonly from?: string;
}

/** Files the parser could not read all of, so that what they declare may be missing (D381). */
export interface PartlyReadFiles {
  readonly count: number;
  /** The first few, by path. */
  readonly paths: readonly string[];
}

export interface ExportsResponse extends EmptyBecauseField {
  readonly file_path: string;
  readonly exports: readonly ExportEntry[];
  /** Modules of `export * from`, as written: what they export is exported here too, and is not in `exports`. */
  readonly exports_all_of?: readonly string[];
  /** Part of the file could not be read, and exports may be missing from the list (D381). */
  readonly partly_read?: true;
  /**
   * The REAL, uncapped number of exported symbols in the file, present ONLY when the response was
   * capped to `limit` — never present-and-equal-to-the-page-size, and never
   * present when nothing was omitted. Same contract as
   * `CallersResponse.summary.potential_truncated` (F10), so a caller learns
   * "this is a first page of N" from one shape across every tool that pages.
   *
   * D043: without this, a capped response and a complete one are
   * indistinguishable, which is a worse failure than the unbounded response it
   * replaced — the caller would conclude the file exports exactly `limit` symbols.
   */
  readonly exports_truncated?: number;

  /**
   * §9.0 TOCTOU policy. `mast_exports` describes exactly one file and JITs it
   * with a single `checkAndRefreshIfStale` call, so staleness is a property
   * of the whole response, not of any one `ExportEntry` — set here rather
   * than per-entry. Present (`true`) only when the file was stale and the
   * JIT re-parse could not acquire `structure.lock`; omitted otherwise.
   */
  readonly file_busy_returning_stale_cache?: true;
  /** @see {@link SearchResponse.index_empty} — same empty-index signal, keyed on `exports`. */
  readonly index_empty?: true;
  /**
   * Files on disk that the index has never seen, when the count is known and
   * non-zero (D054). Omitted when the index is complete, and equally when no
   * measurement has landed yet — absent means *not warned*, never *verified
   * clean*.
   *
   * The results below were computed over a corpus missing this many files, so
   * an empty or thin answer may mean "not indexed" rather than "not present".
   * Distinct from {@link SearchResponse.index_empty}, which is the
   * all-or-nothing case; this is the partial one.
   */
  readonly unindexed_files?: number;
  readonly _stats: ToolStats;
}

// --- mast_outline / mast_section ---

/** One path `mast_outline` could not answer, and why. */
export interface OutlineError {
  readonly path: string;
  readonly error: string;
}

export interface OutlineResponse {
  /**
   * Plain text, not objects: a file's outline (header, front matter, one line
   * per heading with its line range and size), or one line per Markdown file
   * for a directory. Formats in `ast/markdown-outline.ts`. Empty when no path
   * could be answered.
   */
  readonly outline: string;
  /** Present only when some path failed; the others are still answered. */
  readonly errors?: readonly OutlineError[];
  /**
   * The real number of directory lines when the response was capped to `limit`.
   * Omitted when nothing was left out (D043's convention).
   */
  readonly files_truncated?: number;
  readonly _stats: ToolStats;
}

/** One requested part `mast_section` could not return, echoing the request. */
export interface SectionError {
  readonly file_path: string;
  readonly heading?: string;
  readonly start_line?: number;
  readonly end_line?: number;
  readonly error: string;
  /** For an ambiguous heading: each match as `<start>-<end> <heading path>`. */
  readonly candidates?: readonly string[];
}

export interface SectionResponse {
  /** Each part in request order: a `<path>:<start>-<end> <chars>c  <heading path>` line, then its text. */
  readonly sections: string;
  /** Present only when some part failed; the others are still returned. */
  readonly errors?: readonly SectionError[];
  readonly _stats: ToolStats;
}

// --- mast_signature ---

export interface SignatureInput {
  readonly symbol: string;
  readonly file_path?: string | null;
}

export interface ParamEntry {
  readonly name: string;
  readonly type: string;
}

export interface TypeContextEntry {
  readonly name: string;
  readonly signature: string;
  readonly file_path: string;
  readonly line: number;
  readonly truncated: boolean;
}

export interface SignatureResult {
  readonly symbol: string;
  readonly file_path: string;
  readonly line: number;
  readonly signature: string;
  readonly doc: string | null;
  readonly params: readonly ParamEntry[];
  readonly return_type: string | null;
  readonly type_context: readonly TypeContextEntry[];
  readonly file_busy_returning_stale_cache?: true;
}

export interface SignatureResponse extends EmptyBecauseField {
  readonly results: readonly SignatureResult[];
  /**
   * The REAL, uncapped number of matching declarations, present ONLY when the response was
   * capped to `limit` — never present-and-equal-to-the-page-size, and never
   * present when nothing was omitted. Same contract as
   * `CallersResponse.summary.potential_truncated` (F10), so a caller learns
   * "this is a first page of N" from one shape across every tool that pages.
   *
   * D043: without this, a capped response and a complete one are
   * indistinguishable, which is a worse failure than the unbounded response it
   * replaced — the caller would conclude the symbol has exactly `limit` declarations.
   */
  readonly results_truncated?: number;

  /**
   * §9.0 TOCTOU policy, empty-result case (F14). The busy signal normally
   * rides on each {@link SignatureResult}; with zero results it has no
   * carrier, and "no results" from a stale, un-refreshable file would read
   * as "symbol doesn't exist". Present (`true`) only when a
   * `file_path`-narrowed query returned no results AND that file's JIT
   * re-parse could not acquire `structure.lock`; omitted otherwise —
   * non-empty responses carry the flag per-result, never here.
   */
  readonly file_busy_returning_stale_cache?: true;
  /** @see {@link SearchResponse.index_empty} — same empty-index signal, keyed on `results`. Independent of the `file_busy_returning_stale_cache` envelope flag above; either, both, or neither may be present. */
  readonly index_empty?: true;
  /**
   * Files on disk that the index has never seen, when the count is known and
   * non-zero (D054). Omitted when the index is complete, and equally when no
   * measurement has landed yet — absent means *not warned*, never *verified
   * clean*.
   *
   * The results below were computed over a corpus missing this many files, so
   * an empty or thin answer may mean "not indexed" rather than "not present".
   * Distinct from {@link SearchResponse.index_empty}, which is the
   * all-or-nothing case; this is the partial one.
   */
  readonly unindexed_files?: number;
  /** On an empty answer: the symbol may be declared in a file that could only be read in part (D381). */
  readonly partly_read_files?: PartlyReadFiles;
  /**
   * Present only when above zero, with {@link CallersResponse.pending_edge_repairs}'s
   * meaning: a `type_context` may be missing an entry or give an old one (D353).
   */
  readonly pending_edge_repairs?: number;
  /** Present with `pending_edge_repairs`: what to run to finish them. */
  readonly pending_edge_repairs_hint?: string;
  readonly _stats: ToolStats;
}

// --- mast_callers ---

export interface CallersInput {
  readonly symbol: string;
  readonly file_path?: string | null;
  readonly transitive?: boolean;
  readonly include_potential?: boolean;
}

export type CallerResolution =
  | 'import'
  | 'field_type'
  | 'parameter_type'
  | 'new_expression'
  /**
   * `new X()`: the call site constructs the class. The edge's target is the
   * class's `constructor` when it declares one and the class otherwise.
   * Distinct from `new_expression`, which is a method call on a value bound
   * by `const x = new X()`.
   */
  | 'construction'
  /**
   * `X.make()` where `X` is a name the file imports or declares: a static
   * method of the class `X`. The extractor cannot tell a class from an object,
   * so the edge exists only when the file declaring `X` has a symbol `X.make`,
   * or exports a constant `X` whose declared type has a method `make`.
   */
  | 'static_method'
  /**
   * `f().m()` where `f` is a function the file imports or declares: `m` of the
   * type `f` declares it returns, with any members read on the way.
   */
  | 'return_type'
  /**
   * `const x = e as C`: a constant whose declaration states its type with
   * TypeScript's cast. The cast is the evidence — the compiler names `C`'s
   * member whatever `e` was typed as — so the edge is `C.method`, placed by
   * the file evidence a written annotation gets. A cast to a union, a
   * primitive or a type written with a name that has no declaration is not
   * read (R-21).
   */
  | 'cast_type'
  | 'same_file'
  /**
   * Additive (Stage 1.2, `mast index --checker`): the tree-sitter heuristic
   * left this call site as a `potential_match` (no static resolution rule
   * applied), and an opt-in TypeScript-checker pass resolved it to the
   * queried declaration via `ts.TypeChecker.getSymbolAtLocation` (following
   * alias chains). See MAST_SPEC §10.3.2.
   */
  | 'checker'
  /**
   * Additive (F4, Stage 3): `this.foo()` inside a class method body,
   * resolved to the enclosing class's qualified method via a receiver
   * binding seeded per method (`emitClassEdges`), not inference. Excludes
   * calls inside a nested non-arrow function/generator body — those have
   * their own dynamic `this` and are never seeded (§10.3.1). See
   * MAST_SPEC.md §10.3.1 "Method calls on super and this".
   */
  | 'this_method'
  /**
   * Additive (F4, Stage 3): `super.foo()` inside a class method body,
   * resolved to the parent class named in the `extends` clause. Only seeded
   * when an `extends` clause exists; a class with no parent never produces
   * this resolution (falls to the `identifier_fts` potential set instead).
   * See MAST_SPEC.md §10.3.1 "Method calls on super and this".
   */
  | 'super_method';

export interface VerifiedCaller {
  readonly file_path: string;
  readonly line: number;
  readonly caller_symbol: string;
  readonly context: string;
  readonly resolution: CallerResolution;
  readonly file_busy_returning_stale_cache?: true;
}

export interface PotentialMatch {
  readonly file_path: string;
  readonly line: number;
  readonly context: string;
  /**
   * `identifier_match_no_resolved_edge`: the name is written there and no
   * edge accounts for it. `one_of_several_targets`: a call there runs the
   * symbol asked about or another declaration of the method, because its
   * receiver is declared with a union of types that each declare it.
   */
  readonly reason: 'identifier_match_no_resolved_edge' | 'one_of_several_targets';
  /** With `one_of_several_targets`: how many declarations the call may run. */
  readonly one_of?: number;
}

/** How the answers drawn from edges say that files are still waiting. See `CallersResponse`. */
export type PendingEdgeRepairsFields = Pick<CallersResponse, 'pending_edge_repairs' | 'pending_edge_repairs_naming_symbol' | 'pending_edge_repairs_hint'>;

/**
 * The name of the row a file's top-level calls are stored from (R-15): calls
 * written outside every declaration that has a row, which run as the file
 * loads. Not a name code can declare, so no lookup by name finds it by chance.
 */
export const FILE_TOP_LEVEL = '<top level>';

/** The line of that row: before the first, since the row is of no one place in the file. */
export const FILE_TOP_LEVEL_LINE = 0;

/** The method that calls of a constant are recorded under, when it is set to that method bound to a value (D341). */
export interface CallsRecordedUnder {
  /** The file that declares the constant. */
  readonly constant_file_path: string;
  /** What to ask for instead, with `file_path`. */
  readonly symbol: string;
  readonly file_path: string;
  /** Direct verified callers of the method, through this constant or any other way. */
  readonly verified_count: number;
}

/** What a tool that answers from edges adds for a name mast may have no entry for (D341). */
export interface NameWithoutEntryFields extends EmptyBecauseField {
  /**
   * Present only when mast has no entry for the name, as for a constant that
   * is not a function: why no caller is verified, and what to do about it.
   */
  readonly no_entry_hint?: string;
  /** Present only when a constant of the name is set to a bound method, `tool.run.bind(tool)`. */
  readonly calls_recorded_under?: readonly CallsRecordedUnder[];
}

/** A line that calls a member of the name asked about and has no edge. */
export interface UnlinkedCallPlace {
  readonly file_path: string;
  /** The line of the call, or of the class when a field is set to the call. */
  readonly line: number;
  readonly context: string;
}

/** Calls of `.save` that mast could not link to a declaration, for an answer about `Draft.save`. */
export interface UnlinkedCalls {
  /** Lines, not calls. Any of them may be of another class or of a library. */
  readonly count: number;
  /** Present only when there were too many to read them all. */
  readonly at_least?: true;
  /** Present only when they are few enough to be read one by one. */
  readonly places?: readonly UnlinkedCallPlace[];
  readonly hint: string;
}

/** Present only when there are some: 0 verified callers then does not mean unused. */
export interface UnlinkedCallsField {
  readonly unlinked_calls?: UnlinkedCalls;
}

/** A file that declares the name asked about and was not answered for (D331). */
export interface OtherDeclaration {
  readonly file_path: string;
  readonly line: number;
  /** Direct verified callers of the name as that file declares it. */
  readonly verified_count: number;
}

export interface CallersResponse extends NameWithoutEntryFields, UnlinkedCallsField {
  readonly verified_callers: readonly VerifiedCaller[];
  readonly potential_matches: readonly PotentialMatch[];
  /**
   * Present, with `other_declarations`, only when no `file_path` was given and
   * several files declare the name: the file whose declaration the callers
   * below are of (D331).
   */
  readonly answered_for?: string;
  /**
   * The other files that declare the name, most called first. A caller of one
   * of these is not in `verified_callers`: ask again with its `file_path`.
   */
  readonly other_declarations?: readonly OtherDeclaration[];
  /** How many there are, present only when the list above was cut short. */
  readonly other_declarations_total?: number;
  /**
   * §9.0 TOCTOU policy. `mast_callers` JITs only the FILE THAT DECLARES the
   * queried symbol (when `file_path` disambiguates it) — not the files each
   * caller lives in. Staleness there means the target-symbol resolution
   * itself may be stale, which taints the whole response (which edges were
   * even considered), not one caller's line number. That is a different
   * file than `VerifiedCaller.file_path`, so `VerifiedCaller`'s own
   * (currently unused) per-entry flag would misleadingly imply the CALLER's
   * file is stale — set here at the envelope instead. Present (`true`) only
   * when that JIT re-parse could not acquire `structure.lock`.
   */
  readonly file_busy_returning_stale_cache?: true;
  /** @see {@link SearchResponse.index_empty} — same empty-index signal; set only when BOTH `verified_callers` and `potential_matches` are empty. */
  readonly index_empty?: true;
  /**
   * Files on disk that the index has never seen, when the count is known and
   * non-zero (D054). Omitted when the index is complete, and equally when no
   * measurement has landed yet — absent means *not warned*, never *verified
   * clean*.
   *
   * The results below were computed over a corpus missing this many files, so
   * an empty or thin answer may mean "not indexed" rather than "not present".
   * Distinct from {@link SearchResponse.index_empty}, which is the
   * all-or-nothing case; this is the partial one.
   */
  readonly unindexed_files?: number;
  /**
   * Present only when above zero: indexed files whose edges are waiting to be
   * resolved again after another file changed. This answer is drawn from edges,
   * so it may be missing or misplacing one from those files.
   */
  readonly pending_edge_repairs?: number;
  /**
   * Of those, the files that name the symbol asked about or, for a member, its
   * class, a class below that or a constant it is bound to, so may hold a link
   * to it or decide where one leads. 0 does not settle the answer: a file that
   * names none of these can still decide it (D352). Absent on a transitive
   * answer, which can be missing a file that never names the symbol.
   */
  readonly pending_edge_repairs_naming_symbol?: number;
  /** Present with `pending_edge_repairs`: what to run to finish them. */
  readonly pending_edge_repairs_hint?: string;
  readonly summary: {
    readonly verified_count: number;
    readonly potential_count: number;
    readonly transitive: boolean;
    /**
     * Candidates the checker pass classified as NOT a call site (comment,
     * string, or type position) and dropped out of `potential_matches` —
     * additive, always 0 when `mast index --checker` has never run.
     */
    readonly checker_classified_non_call_site: number;
    /**
     * Candidates the checker pass resolved to a DIFFERENT declaration (a
     * same-name collision) and dropped out of `potential_matches` — additive,
     * always 0 when `mast index --checker` has never run.
     */
    readonly checker_classified_different_declaration: number;
    /**
     * F10 (Stage 3): present ONLY when the raw `identifier_fts` match count
     * for this symbol exceeded the capped fetch (50 entries) — carries the
     * real, uncapped count. See MAST_SPEC.md §9.0's Confidence signals (C1)
     * table.
     *
     * **Precision note**: this reports RAW FTS-match truncation only.
     * `potential_matches` itself may still be smaller than the fetch cap even
     * when this field is present — verified-overlap exclusion and
     * checker-verdict filtering both run AFTER the capped fetch. Those are
     * *filtering*, not truncation, and are already visible via
     * `checker_classified_non_call_site` / `checker_classified_different_declaration`
     * above. Omitted when the fetch came back under the cap (the fetch count
     * already IS the real count) — same omitted-when-false convention as
     * `file_busy_returning_stale_cache` / `index_empty` above.
     */
    readonly potential_truncated?: number;
  };
  readonly _stats: ToolStats;
}

// --- mast_rename_impact ---

export interface RenameImpactInput {
  readonly symbol: string;
  readonly file_path?: string | null;
}

export interface DeclarationSite {
  readonly file_path: string;
  readonly line: number;
  readonly kind: string;
  readonly is_exported: boolean;
}

export interface BarrelExportSite {
  readonly file_path: string;
  /** Line of the re-export specifier; null for star barrels (file-level). */
  readonly line: number | null;
  /** Name the barrel exposes — differs from the symbol name when aliased. */
  readonly exported_as: string;
  readonly via: 'named' | 'star';
}

/**
 * Composed refactor checklist for renaming a symbol (§9 mast_rename_impact).
 * Every section reuses an existing query capability — declarations from the
 * symbols table, callers from POTENTIAL_CALL edges, review sites from
 * identifier_fts, barrels from RE_EXPORTS + re_export_files.
 */
export interface RenameImpactResponse extends NameWithoutEntryFields, UnlinkedCallsField {
  readonly symbol: string;
  readonly declaration_sites: readonly DeclarationSite[];
  readonly verified_callers: readonly VerifiedCaller[];
  readonly potential_matches: readonly PotentialMatch[];
  /**
   * Present, with `other_declarations`, only when no `file_path` was given and
   * several files declare the name: the file whose declaration the callers
   * below are of (D331).
   */
  readonly answered_for?: string;
  /**
   * The other files that declare the name, most called first. A caller of one
   * of these is not in `verified_callers`: ask again with its `file_path`.
   */
  readonly other_declarations?: readonly OtherDeclaration[];
  /** How many there are, present only when the list above was cut short. */
  readonly other_declarations_total?: number;
  readonly barrel_exports: readonly BarrelExportSite[];
  /** See {@link CallersResponse.file_busy_returning_stale_cache} — same envelope-vs-per-entry reasoning; `mast_rename_impact` shares `mast_callers`' JIT policy. */
  readonly file_busy_returning_stale_cache?: true;
  /** @see {@link SearchResponse.index_empty} — same empty-index signal; set only when ALL FOUR of `declaration_sites`, `verified_callers`, `potential_matches`, and `barrel_exports` are empty. */
  readonly index_empty?: true;
  /**
   * Files on disk that the index has never seen, when the count is known and
   * non-zero (D054). Omitted when the index is complete, and equally when no
   * measurement has landed yet — absent means *not warned*, never *verified
   * clean*.
   *
   * The results below were computed over a corpus missing this many files, so
   * an empty or thin answer may mean "not indexed" rather than "not present".
   * Distinct from {@link SearchResponse.index_empty}, which is the
   * all-or-nothing case; this is the partial one.
   */
  readonly unindexed_files?: number;
  /**
   * Present only when above zero: indexed files whose edges are waiting to be
   * resolved again after another file changed. This answer is drawn from edges,
   * so it may be missing or misplacing one from those files.
   */
  readonly pending_edge_repairs?: number;
  /**
   * Of those, the files that name the symbol asked about or, for a member, its
   * class, a class below that or a constant it is bound to, so may hold a link
   * to it or decide where one leads. 0 does not settle the answer: a file that
   * names none of these can still decide it (D352). Absent on a transitive
   * answer, which can be missing a file that never names the symbol.
   */
  readonly pending_edge_repairs_naming_symbol?: number;
  /** Present with `pending_edge_repairs`: what to run to finish them. */
  readonly pending_edge_repairs_hint?: string;
  readonly summary: {
    readonly declaration_count: number;
    readonly verified_count: number;
    readonly potential_count: number;
    readonly barrel_count: number;
    /** Human-readable framing: "N verified…, M review-required…, K barrel…". */
    readonly checklist: string;
    /** See {@link CallersResponse.summary.checker_classified_non_call_site}. */
    readonly checker_classified_non_call_site: number;
    /** See {@link CallersResponse.summary.checker_classified_different_declaration}. */
    readonly checker_classified_different_declaration: number;
    /** See {@link CallersResponse.summary.potential_truncated} — same signal, same precision note. */
    readonly potential_truncated?: number;
  };
  readonly _stats: ToolStats;
}

// --- mast_dependencies ---

export interface DependenciesInput {
  readonly file_path: string;
}

export interface DependencyEntry {
  readonly module: string;
  readonly symbols: readonly string[];
  readonly is_external: boolean;
  readonly resolved_path?: string;
}

export interface DependenciesResponse extends EmptyBecauseField {
  readonly file_path: string;
  readonly imports: readonly DependencyEntry[];
  /** See {@link ExportsResponse.file_busy_returning_stale_cache} — same single-file envelope reasoning. */
  readonly file_busy_returning_stale_cache?: true;
  /** @see {@link SearchResponse.index_empty} — same empty-index signal, keyed on `imports`. */
  readonly index_empty?: true;
  /**
   * Files on disk that the index has never seen, when the count is known and
   * non-zero (D054). Omitted when the index is complete, and equally when no
   * measurement has landed yet — absent means *not warned*, never *verified
   * clean*.
   *
   * The results below were computed over a corpus missing this many files, so
   * an empty or thin answer may mean "not indexed" rather than "not present".
   * Distinct from {@link SearchResponse.index_empty}, which is the
   * all-or-nothing case; this is the partial one.
   */
  readonly unindexed_files?: number;
  /**
   * Present only when above zero, with {@link CallersResponse.pending_edge_repairs}'s
   * meaning: the imports of the file asked about may be out of date (D353).
   */
  readonly pending_edge_repairs?: number;
  /** Present with `pending_edge_repairs`: what to run to finish them. */
  readonly pending_edge_repairs_hint?: string;
  readonly _stats: ToolStats;
}

// --- mast_implementors ---

export interface ImplementorsInput {
  readonly interface_name: string;
}

export interface ImplementorResult {
  readonly class_name: string;
  readonly file_path: string;
  readonly line: number;
  readonly methods: readonly string[];
  /**
   * Stat-and-flag staleness (F7, split into its own field by C1). Set when
   * this result's `file_path` stat'd with a different mtime than its indexed one,
   * or the stat failed (file deleted/renamed) — `mast_implementors` can
   * return implementors spanning many files, so unlike the single-file
   * JIT-refresh tools (whose `file_busy_returning_stale_cache` field means a
   * refresh was ATTEMPTED and lost to contention) no refresh is ever
   * attempted here: no lock is taken and the line coordinates are not
   * re-parsed, only flagged via `statSync`. Refreshing here would mean up to
   * ~50 `structure.lock` acquisitions per call and could invalidate the
   * graph query that already selected these results (§9.0;
   * `eval/GITNEXUS_COMPARISON.md` §13.7). Treat this result's coordinates as
   * untrustworthy until a `mast_reindex` call, or any JIT-refreshing tool
   * call against the file, heals it. Omitted when false, never
   * present-and-false. See MAST_SPEC.md §9.0's "Confidence signals (C1)"
   * table.
   */
  readonly stale?: true;
}

export interface ImplementorsResponse {
  readonly results: readonly ImplementorResult[];
  /**
   * The REAL, uncapped number of implementors, present ONLY when the response was
   * capped to `limit` — never present-and-equal-to-the-page-size, and never
   * present when nothing was omitted. Same contract as
   * `CallersResponse.summary.potential_truncated` (F10), so a caller learns
   * "this is a first page of N" from one shape across every tool that pages.
   *
   * D043: without this, a capped response and a complete one are
   * indistinguishable, which is a worse failure than the unbounded response it
   * replaced — the caller would conclude the interface has exactly `limit` implementors.
   */
  readonly results_truncated?: number;

  /** @see {@link SearchResponse.index_empty} — same empty-index signal, keyed on `results`. */
  readonly index_empty?: true;
  /**
   * Files on disk that the index has never seen, when the count is known and
   * non-zero (D054). Omitted when the index is complete, and equally when no
   * measurement has landed yet — absent means *not warned*, never *verified
   * clean*.
   *
   * The results below were computed over a corpus missing this many files, so
   * an empty or thin answer may mean "not indexed" rather than "not present".
   * Distinct from {@link SearchResponse.index_empty}, which is the
   * all-or-nothing case; this is the partial one.
   */
  readonly unindexed_files?: number;
  /**
   * Present only when above zero: indexed files whose edges are waiting to be
   * resolved again after another file changed. This answer is drawn from edges,
   * so it may be missing or misplacing one from those files.
   */
  readonly pending_edge_repairs?: number;
  /**
   * Of those, the files that name the symbol asked about or, for a member, its
   * class, a class below that or a constant it is bound to, so may hold a link
   * to it or decide where one leads. 0 does not settle the answer: a file that
   * names none of these can still decide it (D352). Absent on a transitive
   * answer, which can be missing a file that never names the symbol.
   */
  readonly pending_edge_repairs_naming_symbol?: number;
  /** Present with `pending_edge_repairs`: what to run to finish them. */
  readonly pending_edge_repairs_hint?: string;
  readonly _stats: ToolStats;
}

// --- mast_reindex ---

export interface ReindexInput {
  readonly full?: boolean;
}

export interface ReindexResult {
  /** Files still waiting to have their edges resolved again; see `StatusResult.pending_edge_repairs`. */
  readonly pending_edge_repairs: number;
  readonly files_indexed: number;
  readonly files_skipped: number;
  readonly chunks_added: number;
  readonly chunks_removed: number;
  readonly parse_errors: number;
  readonly write_errors: number;
  /**
   * Files whose write was refused by the monotonic write-guard because the
   * stored row already carried a newer mtime. NOT a failure — the index is
   * correct — but the file was not written by THIS run, so it is excluded
   * from `files_indexed` and reported here instead of vanishing from the
   * accounting entirely (D039).
   */
  readonly stale_write_rejections: number;
  /**
   * Count of imports that resolved only because the filesystem ignored their
   * casing — broken on a case-sensitive filesystem. The count alone travels on
   * the wire; `mast index` prints the offending files.
   */
  readonly miscased_imports: number;
  /**
   * Edges and verdicts of `mast index --checker` this run removed. A run that
   * writes or deletes any file removes all of them (§10.3.2), so a fall in
   * verified callers beside a nonzero count here is the pass's results going,
   * not the code changing. Zero when the pass never ran.
   */
  readonly checker_edges_removed: number;
  readonly checker_verdicts_removed: number;
  readonly duration_ms: number;
}

// --- mast_status ---

/**
 * Why the index is not fully fresh (null when it is). Stage 7.2
 * (IMPLEMENTATION_PLAN.md "Stage 7: Vector-store deletion") removed
 * `'embedding_backlog'`/`'both'` — the Phase 2 embedder that could produce a
 * backlog distinct from Phase 1 (chunk line coordinates lagging disk,
 * corrected by JIT on read) no longer exists, so a two-cause union asserted a
 * distinction the code can no longer draw.
 *
 * Widened again 2026-09-01 (D049) under that same rule, in the other
 * direction: `measureFreshness` *does* draw three distinctions, and collapsing
 * them onto `'phase1_stale'` asserted a cause nothing had determined — it
 * reported "chunk coordinates lag disk" for a count that was 99.97% deleted and
 * never-indexed files. Each member below is decided by a counted category, not
 * inferred.
 *
 * - `root_mismatch`  — nothing on disk here is known to the index, and the
 *   index knows files that are not here: it was built for a different project
 *   root. Reindexing will not change it; the path or `--state-dir` is wrong.
 * - `phase1_stale`   — indexed files whose content has changed since. Corrected
 *   by JIT re-parse on read (§9.0) or by reindexing.
 * - `unindexed_files`— files on disk this index has never seen.
 * - `deleted_files`  — files the index still lists that are gone from disk.
 * - `index_version`  — `index.json` names another schema version than this
 *   binary's. Decided before the counts and whatever they say: the rows may be
 *   wrong for this code. `mast index` rebuilds an older index; a newer one
 *   needs a newer mast.
 * - `stamp_unreadable` — `index.json` is there and is not a stamp, so the
 *   version that built the index is not known. `mast index` rebuilds it.
 */
export type FreshnessCause =
  | 'root_mismatch'
  | 'phase1_stale'
  | 'unindexed_files'
  | 'deleted_files'
  | 'edge_repair_pending'
  | 'index_version'
  | 'stamp_unreadable'
  | null;

/**
 * The three categories `stale_files` sums, reported alongside it.
 *
 * `stale_files` has always counted three things (MAST_SPEC §9 `mast_status`),
 * but both surfaces published only the total, so a caller could read the spec
 * and still not act on the distinction it draws — a 3391 that was 1 changed
 * file and 3390 paths belonging to another tree read exactly like 3391 stale
 * files (D049).
 */
export interface StaleBreakdown {
  /** Indexed, on disk, content changed since indexing. */
  readonly changed: number;
  /** On disk, absent from the index. */
  readonly unindexed: number;
  /** In the index, absent from disk. */
  readonly deleted: number;
}

/**
 * The paths behind each `StaleBreakdown` count, sorted, at most
 * `STALE_PATHS_CAP` (`indexer/freshness.ts`) per category.
 *
 * A count says the index is behind; only a name says where. A category whose
 * count exceeds the length of its list here was cut at the cap.
 */
export interface StalePaths {
  readonly changed: readonly string[];
  readonly unindexed: readonly string[];
  readonly deleted: readonly string[];
}

export interface StatusResult {
  readonly state_dir: string;
  /**
   * `CURRENT_SCHEMA_VERSION` as compiled into the **running binary** — not the
   * value stored in `index.json`.
   *
   * After a normal startup the two are equal, because §7.4 Step 2 rebuilds an
   * index of an older version. They differ when a long-lived process still
   * executes one build while another mast has restamped the state directory
   * it holds open (D8). Sourcing this from disk would report the other mast's
   * value, so it is read from the binary's own constant, and the stamp's
   * value is `index_schema_version` below.
   */
  readonly schema_version: string;
  /**
   * The schema version `index.json` says built the index, or null when there
   * is no stamp or it cannot be read. Printed beside `schema_version` because
   * a divergence can only be seen with both in the response (D138).
   */
  readonly index_schema_version: string | null;
  /**
   * The `mast_version` that wrote the index, or null when the stamp does not
   * say — it is absent from `index.json` or unreadable, or the index was written
   * before the field existed.
   *
   * Reported because `index_schema_version` cannot show a server running old
   * code at the current schema, and that is the case that has done damage here:
   * D080's index churn, where every version comparison in the tree agreed with
   * itself (S-2). Unlike `writer`, below, this outlives the process that wrote
   * the index.
   */
  readonly index_mast_version: string | null;
  readonly last_indexed: string | null;
  readonly indexed_files: number;
  readonly chunk_count: number;
  /**
   * How many OS watches this server's file watch holds — one for the whole project
   * on the current backend — or null when the server answering holds no watch: one
   * without `--watch`, one whose watcher has stopped, or a one-shot
   * `mast query`, which never has one.
   *
   * The field exists for D158: on 2026-10-09 six servers of 0.4.0 held 94,528 of this
   * machine's 122,880 file handles between them — one per watched path — and every
   * process on the machine stopped being able to open files, with nothing readable
   * that would have shown it. The watch is one subscription now, so this reports a
   * constant while a watch exists: it says that this server is watching, and a
   * backend that went back to a handle per path would say so here again. The size of
   * the project is `indexed_files`, not this.
   *
   * On Linux the OS still holds one inotify watch per directory beneath the
   * subscription, which this cannot count without a walk.
   *
   * It is this process's watch, not the machine's: several servers on one
   * repository each report their own.
   */
  readonly watched_paths: number | null;
  /** The checkout this answer is about: the one `root` named, or the server's own. */
  readonly project_root: string;
  /**
   * How the index follows the files on disk. `watch`: this server watches them.
   * `lazy`: each question compares them first. Null: neither here; another
   * server may watch.
   */
  readonly watch_mode: 'watch' | 'lazy' | null;
  /**
   * Files whose on-disk state the index does not reflect: content changed
   * since it was indexed, plus files present on disk but absent from the index
   * (never indexed, or lost to a failed run), plus files the index still knows
   * about that are gone from disk. Produced by `indexer/freshness.ts`
   * `measureFreshness`, which `mast status` shares — the two surfaces answer
   * one question and computed it differently until 2026-08-20
   * (`docs/defects/LEDGER.md` D035).
   */
  readonly stale_files: number;
  /** `stale_files` split into the three categories it sums. */
  readonly stale_breakdown: StaleBreakdown;
  /** The files `stale_breakdown` counts, capped per category. */
  readonly stale_paths: StalePaths;
  readonly parse_errors: number;
  readonly write_errors: number;
  /** Read, but not all of it: declarations in these files may be missing (D381). `parse_errors` counts files that could not be read at all. */
  readonly partly_read_files: PartlyReadFiles;
  /**
   * Indexed files whose edges are waiting to be resolved again after another
   * file changed. Not counted in `stale_files`. While it is above zero,
   * `mast_callers`, `mast_implementors` and `mast_rename_impact` may miss or
   * misplace an edge from one of these files; `mast_reindex` finishes them.
   */
  readonly pending_edge_repairs: number;
  readonly index_fresh: boolean;
  readonly freshness_cause: FreshnessCause;
  readonly seed_commit?: string;
  /**
   * The writer recorded in `<state dir>/writer.json` (ADR 021), or null when
   * none is recorded or the file cannot be read as a record. Only the holder of
   * the writer lease writes background index runs, so this names the server
   * doing that work. `pid` is that server's process id.
   */
  readonly writer: {
    readonly pid: number;
    /** ISO-8601 time the holder took the lease. */
    readonly started_at: string;
    /** The package version the holder runs. */
    readonly mast_version: string;
    /** `CURRENT_SCHEMA_VERSION` the holder runs. */
    readonly schema_version: string;
    /**
     * True when the server answering this call is the writer. A user looking
     * for a stray server checks this, and `pid`, to find which process it is.
     */
    readonly is_this_server: boolean;
    /**
     * True when the holder runs the same mast_version as the server answering.
     * Separate from `is_this_server`, which compares processes: a writer that is
     * another process is ordinary, and a writer running another build is the one
     * worth acting on. It is the pair that distinguishes them, which is why both
     * are reported rather than a single "this is fine" flag.
     */
    readonly runs_this_version: boolean;
  } | null;
}

// --- mast_efficiency ---

export interface EfficiencyInput {
  readonly scope: 'session' | 'global';
  readonly since_minutes?: number;
}

export interface EfficiencyResult {
  readonly scope: 'session' | 'global';
  readonly window_started_at: string;
  readonly tokens_returned: number;
  readonly tokens_full_file_upper_bound: number;
  readonly efficiency_ratio: number;
  readonly calls_total: number;
  readonly calls_by_tool: Readonly<Record<string, number>>;
  readonly tokenizer: string;
  readonly counterfactual: string;
}
