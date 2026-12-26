# MAST — Monorepo AST Search Tool
## Technical Specification

---

## 1. Overview

**mast** is a lexical + declaration-exact code search engine exposed over two surfaces:
an MCP server (used by the agent inside the claude-runner container) and a CLI (used by
humans and hooks outside the container). It replaces ad-hoc `Grep`, `Glob`, and
whole-file `Read` calls with targeted, index-backed queries that return structured
subsets of code rather than full file contents.

A single on-disk index — written to a configurable state directory — is shared by both
surfaces. The index persists on the mounted workspace volume across container runs,
so each new container inherits the index built by previous tasks.

**Note on prior discussions of a semantic/vector search leg:** an earlier revision of
this system fused BM25 with a vector-embedding ranker (LanceDB + a local ONNX model).
That subsystem was removed 2026-08-06 per the M2 decision (`adr/003-2026-08-04-vector-store-deletion.md`);
the pre-deletion system is preserved at the git tag
`mast-pre-vector-delete`. Everything below describes the system as it exists today.

---

## 2. Goals

- Return **chunks not files**: every query response contains only the lines the agent
  needs, not the full file.
- **Zero BT involvement** after init: the MCP server startup check keeps the index
  fresh automatically.
- **Configurable state directory**: the SDD pipeline writes state under
  `.kluster/.mast`; the default for standalone use is `.mast` at the project root.
- **Synchronous freshness on demand**: the agent can call `mast_reindex` mid-task after
  writing files and be guaranteed the next query sees those changes.
- **Single codebase, two surfaces**: the same index and query engine backs both the
  MCP tools and CLI commands.

## 3. Non-Goals

- Code generation or explanation.
- PR review, wiki generation, story generation.
- A persistent background daemon — freshness is handled by the startup check and
  `mast_reindex`, and by a comparison with the disk at each
  question (§8, `mast serve`, and ADR 024). *Narrow carve-out:* `mast serve`'s file watcher
  (§11.4), which runs only with `--watch`. It is
  scoped to the serve process lifetime (not a daemon) and is a
  discovery-freshness optimization. JIT staleness handling (§9.0) guarantees
  line-coordinate and content correctness for already-indexed files without
  either, but is structurally blind to files the index has never seen, which is
  what the comparison and the watcher cover.
- Support for non-TypeScript/JavaScript projects in v1 (AST layer is extensible but
  v1 targets the SDD stack).

---

## 4. Configuration

The state directory itself is resolved first, independent of everything else (it must
be known before its own persisted config can be loaded from inside it):

1. CLI flag `--state-dir <path>` (or env `MAST_STATE_DIR`)
2. `state_dir` key in `mast.config.json` in the project root
3. Default: `<project_root>/.mast`

Any of the three may name a directory outside the checkout. In a git worktree that is
refused for writes, with an error naming the route that supplied the path; the
`mast serve` section says why (D279).

Every other config key (`file_extensions`, `exclude_patterns`, `include_dot_dirs`, `respect_gitignore`, `rrf_k`,
`declaration_exact_ranker`, `chunk_split_threshold`, `context_lines`,
`markdown_heading_depth`) is then resolved in this priority order, highest first:

1. Explicit CLI overrides — `mast init --extensions <ext,...>` / `--exclude <pattern,...>`
   (F9, Stage 3.5)
2. `mast.config.json` in the project root
3. The persisted `<state_dir>/config.json` from a previous `mast init` / `mast serve`
   in this state directory (F9 — previously write-only; now read back on every
   resolution)
4. Built-in defaults

**What the saved file holds.** `<state_dir>/config.json` has the customisation keys that nothing else
supplies: those given to `mast init`, and any edited into it. A value equal to the default or to the
one in `mast.config.json` is left out, so a key deleted from `mast.config.json` goes back to its
default (D375). No path is saved, and one an older mast saved is not read: the same volume may be
mounted elsewhere.

**Values are checked in both files** and in `--extensions`. One of the wrong type, a `chunk_split_threshold`
below 1 or an extension with a wildcard is refused with the file and the key named (D384). `ts` is read as `.ts`.

**A running server follows the settings** (D374). It resolves them again for each question and each
watched change. Once they differ from those it started with, the server's own index and watcher are
retired for good, and the checkout is served as a worktree is, with the settings as they are then.
While `mast.config.json` cannot be read, a question gets the error and no answer.

### 4.1 `mast.config.json`

```json
{
  "state_dir": ".mast",
  "project_root": ".",
  "file_extensions": [".ts", ".tsx", ".js", ".jsx", ".md"],
  "exclude_patterns": [
    "**/node_modules/**",
    "**/dist/**",
    "**/build/**",
    "**/coverage/**",
    "**/.next/**",
    "**/.turbo/**",
    ".mast/**",
    "**/*.test.ts",
    "**/*.spec.ts"
  ],
  "include_dot_dirs": [],
  "respect_gitignore": false,
  "rrf_k": 60,
  "declaration_exact_ranker": true,
  "chunk_split_threshold": 100,
  "context_lines": 3,
  "markdown_heading_depth": 2
}
```

`rrf_k` is the constant in the Reciprocal Rank Fusion formula (see §7.3). The default
of 60 is standard. Higher values reduce the influence of rank differences.

`declaration_exact_ranker` (default `true`) is the F18 kill-switch: it fuses the
declaration-exact ranker (ranker D — see §7.3) into `mast_search` ranking as an
additional RRF input. Set `false` to restore pre-F18 ranking without a code change.
The flag exists because ranker D's harm surface on identifier-free queries is
monitored, not proven safe (M2 decision memo, condition 3); its D-fire telemetry
(§14.3 `declex_json`) is the input signal for that monitoring.

There is deliberately **no `similarity_threshold` key** — it gated a vector-search leg
that no longer exists (removed 2026-08-06, §1); no replacement config key was needed.

`chunk_split_threshold` is the line count above which a single declaration is split
into overlapping sub-chunks. Below this threshold, a declaration is always one chunk
regardless of length.

`context_lines` controls how many source lines before and after a chunk's AST
boundaries are included in the stored `content` field. When a chunk's AST span is
`[start_line, end_line]`, the stored content covers
`[max(1, start_line - context_lines), min(file_lines, end_line + context_lines)]`.
This gives agents surrounding context (e.g., the `const` binding before a function
expression, or the closing brace of an enclosing block) without requiring a full file
read. The `start_line` and `end_line` fields in the chunk record always reflect the
AST declaration boundaries, not the expanded content boundaries.

`include_dot_dirs` lists the dot directories to walk (ADR 018). A directory whose name
starts with a dot is skipped unless it is on this list. A dot-leading file is always
skipped, inside a listed directory too. Each entry is a directory path relative to the project root (`.agents`,
`packages/app/.storybook`), not a glob; it is walked recursively, a dot directory nested
inside it needs its own entry, and `exclude_patterns` still applies. Entries are
normalised on resolution (a leading `./` and trailing slashes are dropped) and resolution
throws for one that is empty, absolute, padded with whitespace, has a `..` segment, contains
a glob character, a pipe or a backslash, or has no dot-leading segment. Symbolic links are not followed,
so an entry that is one, or sits behind one, walks nothing. The default is empty.

`respect_gitignore` (default `false`, D068) leaves out the files git ignores, on top of
`exclude_patterns`. Git is asked (`git ls-files --others --ignored --exclude-standard`), so nested
`.gitignore` files, `.git/info/exclude` and the user's own excludes file all count, and a tracked
file is kept whatever they say. In a directory that is in no repository it changes nothing. When git
cannot answer, the walk fails with an error rather than index files that were to be left out.

`markdown_heading_depth` is the maximum ATX heading level that starts a new `doc`
chunk when indexing markdown files (§10.1). Headings deeper than this fold into
their enclosing section. The default of 2 means one chunk per `##` section.

Vendored markdown noise (dependency READMEs and the like) is handled by the
existing `exclude_patterns` — `node_modules/**` is authoritative; there is no
markdown-specific exclusion logic.

Every field above except `state_dir`/`project_root` is also read back from
`<state_dir>/config.json` when `mast.config.json` and CLI flags don't override it (§4,
F9) — see §5 for the file's read/write semantics.

### 4.2 SDD Pipeline Configuration

The claude-runner passes `--state-dir` at serve time:

```json
// claude-runner/.mcp.json
{
  "mcpServers": {
    "mast": {
      "command": "mast",
      "args": ["serve", "--no-watch", "--state-dir", "/workspace/.kluster/.mast"],
      "type": "stdio"
    }
  }
}
```

This is the only configuration change needed in the SDD pipeline after `mast init`.

---

## 5. Storage Layout

```
<state_dir>/
├── config.json              # Settings given to `mast init` or edited here (§4)
├── index.json               # Index metadata: last_indexed, file_count, schema_version
├── file_manifest.json       # {path: mtime} snapshot from last index run
├── run.lock                 # Held for one whole index run, so that no two work here in turns (§7.6)
├── import_settings.json     # The aliases and workspace packages the links were made with (§13.7)
├── structure.lock              # Advisory write lock for coarse writers (index, mast_reindex, manifest)
├── watch-snapshot           # The file watch's own bookmark, in the event source's format. Meaningless
                           # after a restart and overwritten at every start; it is what lets the watch
                           # report the files written while the subscription was being established (§11.4)
└── graph.db                 # Knowledge graph, chunks, and FTS5 index (SQLite, WAL mode)
```

`index.json` example:
```json
{
  "schema_version": "1.8.0",
  "index_schema_version": "1.8.0",
  "index_mast_version": "0.6.0",
  "last_indexed": "2026-05-13T14:22:00Z",
  "file_count": 142,
  "chunk_count": 1840
}
```

---

## 6. Data Model

### 6.1 Chunk (`chunks` table — `graph.db`)

| Field | Type | Description |
|---|---|---|
| `chunk_id` | `str` | `sha256(file_path + ":" + start_line)` |
| `file_path` | `str` | Relative to `project_root` |
| `start_line` | `int` | 1-indexed |
| `end_line` | `int` | 1-indexed, inclusive |
| `content` | `str` | Raw source text of the chunk |
| `chunk_type` | `str` | `function` \| `method` \| `class_shell` \| `interface` \| `type` \| `export` \| `block` \| `doc` |
| `symbol_name` | `str \| None` | Top-level symbol name if applicable. For `method` chunks, qualified as `ClassName.methodName`. For `doc` chunks, the heading path (§10.1). |
| `parent_symbol` | `str \| None` | For `method` chunks, the enclosing class name (unqualified). `None` for all other chunk types. Enables fast "find all methods of class X" queries against the `chunks` table without joining the graph. |
| `is_exported` | `bool` | True if the declaration carries an `export` modifier. For `method` chunks, inherited from the enclosing `class_shell`'s `is_exported` *and* the method's accessibility (anything not `private` is treated as exported when the class is exported). |
| `language` | `str` | `typescript` \| `javascript` \| `markdown` |
| `file_mtime` | `float` | File mtime at index time — used for staleness detection |

`is_exported` enables `mast_search` to filter results to public API surface only,
which is the correct scope when an agent is looking for a service to call rather than
an internal utility to modify.

**`class_shell` content is synthesized, not raw source.** For a `class_shell` chunk,
the stored `content` field is the class declaration line followed by every member
signature (with TSDoc comments), ordered as they appear in source — but with method
bodies stripped. This is the "outline" view used for orientation and for
`mast_signature` calls that target a class rather than a specific method. The raw
class body source is *not* stored as a single chunk; it is decomposed into N
`method` chunks, each its own row in the `chunks` table (see §10.1).

### 6.3 Knowledge Graph (SQLite — `graph.db`)

SQLite with WAL mode replaces KuzuDB. WAL mode is correct for containerised
shared-volume access: it tolerates concurrent readers and a single writer without
exclusive locks that can deadlock across container boundaries.

Recursive CTEs handle multi-hop graph traversal (callers of callers, transitive
dependency chains) with sub-millisecond latency at monorepo scale.

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS files (
  id       INTEGER PRIMARY KEY,
  path     TEXT NOT NULL UNIQUE,
  language TEXT NOT NULL,
  mtime    REAL NOT NULL,
  ctime    REAL,                 -- NULL when too recent to trust: the next check reads the file
  size     INTEGER,
  content_hash TEXT,             -- git blob id of the bytes the rows were made from (since 1.5.0)
  partly_read INTEGER            -- 1 when the parser could not read part of the file (since 1.8.0, D381)
);

CREATE TABLE IF NOT EXISTS symbols (
  id               INTEGER PRIMARY KEY,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,   -- function | class | interface | type | const
  file_id          INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  line             INTEGER NOT NULL,
  is_exported      INTEGER NOT NULL DEFAULT 0,  -- boolean
  declaration_hash TEXT,            -- sha256 of signature text only (excludes body)
  body_hash        TEXT,            -- sha256 of body text only (excludes signature)
  fields           TEXT,            -- on a class: the names of its fields, which have no row,
                                    -- as {"instance":[...],"static":[...]}; NULL otherwise
  is_static        INTEGER,         -- 1 on a method declared `static`, 0 otherwise
  is_default_export INTEGER         -- 1 on a declaration that is its file's default export
  -- If both declaration_hash and body_hash are unchanged on incremental reindex:
  -- skip the KG rebuild for this symbol (§7.1's file-level stability-hash skip).
);

CREATE TABLE IF NOT EXISTS edges (
  from_id    INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  to_id      INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  edge_type  TEXT NOT NULL,
  resolution TEXT,    -- POTENTIAL_CALL only: which §10.3.1 rule matched
                      -- (import | field_type | parameter_type | new_expression | same_file
                      -- | this_method | super_method | construction | static_method)
                      -- or 'checker' (§10.3.2) — the opt-in `mast index --checker`
                      -- pass upgraded a heuristic-unresolved potential match via
                      -- the real TypeScript checker. 'this_method'/'super_method' (F4,
                      -- Stage 3) are additive values for `this.foo()`/`super.foo()`
                      -- call sites — see §10.3.1, cases 7 and 8.
                      -- 'construction' is `new X()`: the edge goes to X's
                      -- `constructor` symbol when the class declares one and to
                      -- the class otherwise. 'static_method' is `X.make()` on a
                      -- class the file imports or declares.
                      -- Additive values, no schema change.
  call_line  INTEGER, -- POTENTIAL_CALL only: 1-indexed source line of the call site
  context    TEXT,    -- POTENTIAL_CALL only: trimmed source text of the call-site line
  one_of     INTEGER, -- POTENTIAL_CALL only, and null on most: the call runs this
                      -- declaration or another of `one_of` in all, because its receiver
                      -- is declared with a union whose members declare the method
                      -- separately (§10.3.1). Such an edge is not a verified caller.
  -- POTENTIAL_CALL | IMPLEMENTS | EXTENDS | MADE_OF | ONE_OF | RE_EXPORTS | PARENT_OF
  -- POTENTIAL_CALL: name-resolved reference. The local heuristic resolver (see §10.3)
  --                 produces these edges when it can statically link the receiver of a
  --                 method call to a known symbol. Coverage is partial by design — see
  --                 §10.3 for what the resolver catches and what it doesn't. Tools that
  --                 consume these edges (mast_callers) MUST also surface identifier-FTS
  --                 matches as "potential" results to compensate for missed edges.
  -- RE_EXPORTS:     file A re-exports a symbol from file B via export * or export { x }
  -- PARENT_OF:      class symbol → method symbol. Emitted once per method during
  --                 class_body decomposition (see §10.1). Enables "list all methods of X"
  --                 queries via a single indexed lookup.
  -- MADE_OF:        type alias → a type it names (`type A = B & C` is made of B and C).
  --                 Read only to find the member a call on an alias-typed receiver goes
  --                 to (§10.3.1). No tool lists it, and it is not an `extends`.
  -- ONE_OF:         type alias → a member of the union it is (`type A = B | C`). Read
  --                 like MADE_OF, with the rule for a union (§10.3.1). No tool lists it.
  -- UNPLACED_PARENT: a row → itself, where a parent it names (by `extends`, or as a
  --                 part of an alias) has no row. Stored in that parent's place among
  --                 the row's EXTENDS / MADE_OF edges, once, for the first such parent.
  --                 A walk for a member stops at it (§10.3.1). No tool lists it.
  PRIMARY KEY (from_id, to_id, edge_type)
);

CREATE TABLE IF NOT EXISTS re_export_files (
  -- Tracks export * from '...' at the file level (no specific symbol known at parse time)
  from_file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  to_file_id    INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  PRIMARY KEY (from_file_id, to_file_id)
);

CREATE TABLE IF NOT EXISTS member_types (
  -- What a member of a class or an interface is declared to be: the row of the one type
  -- its annotation names (§10.3.1, "A call through a chain of members"). A field has no
  -- row in `symbols` (D115), so the member is here by name. Not rows of `edges`: that
  -- table's key has no room for the member, and no tool lists these.
  owner_id   INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  member     TEXT NOT NULL,     -- '' on a function's row: what calling the function returns
  is_static  INTEGER NOT NULL,
  is_call    INTEGER NOT NULL,  -- 1: what calling the member returns; 0: what reading it gives
  awaited    INTEGER NOT NULL,  -- 1: the type is written inside Promise<…>
  is_self    INTEGER NOT NULL,  -- 1: the type is written `this`; type_id is then the owner
                                -- With `argument` and no `type_argument`, 1: the call returns
                                -- the value given as that argument, as it is
  type_id    INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  argument   INTEGER,           -- set: the type is what the class written as this argument of
                                -- the call constructs, from 0; type_id is then the owner
  type_argument INTEGER,        -- set: type_id is a generic type written with the declaration's
                                -- own type parameter as this one of its type arguments, from 0.
                                -- With no `argument`, what a function returns. With `argument`,
                                -- the type of the parameter there: the call returns what the
                                -- value given carries
  part       INTEGER NOT NULL DEFAULT 0,  -- which part of an intersection type_id is, from 0 in
                                -- the order written; 0 for a type that is no intersection
  PRIMARY KEY (owner_id, member, is_static, is_call, part)
);

CREATE TABLE IF NOT EXISTS made_constants (
  -- A constant at the top level of a file set to a call of a function with one type
  -- argument written (`const ref = make<X>(…)`), by its file and name: the function's
  -- row and the row of `X` (§10.3.1, "A call that returns what the constant it is given
  -- was made for").
  file_id      INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  is_exported  INTEGER NOT NULL,  -- 1: declared in an `export` statement
  maker_id     INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  type_id      INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  PRIMARY KEY (file_id, name)
);

CREATE TABLE IF NOT EXISTS bound_constants (
  -- A constant at the top level of a file set to a method bound to the value it was
  -- read from (`const run = tool.run.bind(tool)`), by its file and name: the row of
  -- the type `tool` is declared with, and the method's name (§10.3.1, "A call of a
  -- constant bound to a method").
  file_id      INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  is_exported  INTEGER NOT NULL,  -- 1: declared in an `export` statement
  type_id      INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  member       TEXT NOT NULL,
  PRIMARY KEY (file_id, name)
);

CREATE TABLE IF NOT EXISTS constant_types (
  -- A name a file exports that has no row in `symbols`, by its file and name: a
  -- constant, a variable, a namespace, a local exported in a list. For a constant
  -- that says the one type it is, `type_id` is the row of the type its annotation
  -- names, or of the class it is constructed from; null for any other (§10.3.1, "A
  -- call on what a function returns, and on a constant another file exports").
  file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  type_id  INTEGER REFERENCES symbols(id) ON DELETE SET NULL,
  PRIMARY KEY (file_id, name)
);

CREATE TABLE IF NOT EXISTS chain_reads (
  -- A row that a chained call in the file was placed by reading, whether or not the call
  -- got an edge. It is how the file is found again when that row's file changes.
  from_file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  to_id         INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  PRIMARY KEY (from_file_id, to_id)
);

CREATE TABLE IF NOT EXISTS file_faces (
  -- `2:`, then hashes of what other files can see of the file: its declarations, what they are
  -- made of, and what it re-exports, each after a hash of the name it is about. Not bodies or
  -- lines (§10.3.1, "A re-written file, all or part of which looks the same to others").
  -- No row for a file an older mast indexed.
  file_id  INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  face     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS edge_repair_pending (
  -- Files whose edges wait to be resolved again after another file changed (§10.3.1).
  -- Re-writing or deleting the file removes its entry by cascade.
  file_id  INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS module_augmentations (
  -- A class, interface or function that a `declare module '<module>' { … }` block of the
  -- file adds to. A call placed by reading one of that name in `module_path` is not placed.
  file_id      INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  module       TEXT NOT NULL,   -- as written (since 1.7.0)
  module_path  TEXT NOT NULL,   -- the file it leads to, or '' for none (since 1.7.0)
  name         TEXT NOT NULL,
  PRIMARY KEY (file_id, module, name)
);

CREATE TABLE IF NOT EXISTS star_reexport_unresolved (
  -- An `export * from` whose module matched no indexed file (§10.3.1).
  -- Read when a file is added, to find the barrels that may name it.
  file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  module   TEXT NOT NULL,
  PRIMARY KEY (file_id, module)
);

CREATE TABLE IF NOT EXISTS reexport_aliases (
  -- One `export { source_name as exported_name }` of a file (§10.3.1). The marker
  -- symbol holds the exported name only; this ties it to the name it re-exports,
  -- whether or not that name resolves. Read when another file changes.
  file_id        INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  exported_name  TEXT NOT NULL,
  source_name    TEXT NOT NULL,
  PRIMARY KEY (file_id, exported_name)
);

CREATE TABLE IF NOT EXISTS imports (
  file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  module        TEXT NOT NULL,
  symbols       TEXT NOT NULL,   -- JSON array of imported symbol names
  is_external   INTEGER NOT NULL DEFAULT 0,
  resolved_path TEXT,            -- NULL for external modules; populated by path resolver
  aliases       TEXT             -- JSON object, local name -> exported name, for `{ a as b }`,
                                 -- `import b from` (-> `default`) and `const { a: b } = await
                                 -- import()`, and the local name of `import * as b` (-> `*`,
                                 -- every export of the module); NULL when there is none. `symbols` keeps
                                 -- the exported name (since 1.4.0). A name written as a string
                                 -- (`{ "a b" as c }`) is stored without its quotes, here and in
                                 -- `symbols.name` and `reexport_aliases` (D139)
  exported_as   TEXT             -- JSON array of the names under which the file exports all of
                                 -- the module: `ns` for `export * as ns from` (which gets a row
                                 -- here though it binds nothing in the file) and for `import *
                                 -- as ns` then `export { ns }`; NULL when there is none. The
                                 -- only record that a name a file exports is a namespace
                                 -- (since 1.4.0)
);

-- FTS5 with external content (since 1.6.0): the index holds the words, and reads the text
-- and the other columns from the `chunks` row whose `id` is its rowid. Nothing writes to
-- chunk_fts by name: triggers on `chunks` add and remove its rows, because FTS5 has to be
-- given the OLD text of a row that goes and reports nothing when it gets another. A SELECT
-- from chunk_fts without MATCH is answered from `chunks`, so it cannot show a difference;
-- `INSERT INTO chunk_fts(chunk_fts, rank) VALUES('integrity-check', 1)` does.
-- trigram tokenizer: substring matching for camelCase identifiers, prose, and partial
-- queries. Used by mast_search BM25 ranking via bm25(chunk_fts) (returns negative scores).
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(
  content,
  symbol_name UNINDEXED,   -- stored for retrieval; trigram on content already surfaces symbol names
  chunk_id    UNINDEXED,
  file_path   UNINDEXED,
  content       = 'chunks',
  content_rowid = 'id',
  tokenize    = 'trigram'
);

-- Identifier-exact FTS: a search for "findUserByEmail" must match that identifier
-- exactly, NOT substrings like "findUser" or "findUserByEmailVerified". The trigram
-- tokenizer (above) is too noisy for this — it routinely returns dozens of false
-- positives on common method names. unicode61 with code-aware separators tokenizes
-- on identifier boundaries (.-_/()[]{}<>:;,=+*&|!?), giving exact-identifier match
-- semantics needed by mast_callers' "potential_matches" set (see §9 mast_callers).
--
-- The `identifiers` column is populated by Phase 1: it stores a whitespace-separated
-- list of every identifier token found in the chunk (deduplicated). Phase 1
-- extracts these via tree-sitter — no separate parse pass.
--
-- F5 (Stage 3, schema 1.3.0): the bag ALSO carries QUALIFIED compound strings
-- ("Class.method"), appended after the bare tokens. A phrase-quoted query for a
-- qualified method name (mast_callers/mast_rename_impact's documented
-- "Class.method" convention) requires the class and method tokens ADJACENT
-- under this tokenizer's '.' separator — the bare bag alone essentially never
-- produces that adjacency, silently emptying the potential set for any method
-- query. Two sources feed the compounds, both derived from the SAME
-- `LocalTypeEnvironment` resolution `extractEdges` already computes (no
-- parallel mechanism): (1) a method chunk's own qualified `symbol_name`
-- (declaration self-discoverability — constructor/getter/setter forms are
-- already qualified); (2) for every call site the resolver statically linked
-- to a receiver type, the resolved `Type.method` string, appended to the
-- CALLING chunk's bag — this also heals the case where the POTENTIAL_CALL
-- edge itself is later dropped by `insertEdges`' file-scoped resolution (e.g.
-- an unresolvable import), since extraction and edge-insertion are
-- independent. A receiver the resolver could NOT statically link (DI
-- containers, factories — §10.3.1's documented "does NOT catch" list)
-- contributes no compound; that residual gap is checker-pass (`--checker`)
-- territory, not this fix's.
CREATE VIRTUAL TABLE IF NOT EXISTS identifier_fts USING fts5(
  identifiers,
  chunk_id    UNINDEXED,
  tokenize    = "unicode61 separators '.-_/()[]{}<>:;,=+*&|!?'"
);

-- Hot-path index: name lookup returns file_id, line, kind directly from the index
-- tree without touching table rows (covering index for mast_signature / mast_search).
CREATE INDEX IF NOT EXISTS idx_symbols_lookup   ON symbols(name, file_id, line, kind);
CREATE INDEX IF NOT EXISTS idx_symbols_file     ON symbols(file_id);
CREATE INDEX IF NOT EXISTS idx_edges_from       ON edges(from_id);
CREATE INDEX IF NOT EXISTS idx_edges_to         ON edges(to_id);
-- Partial: the few parent edges, which every edit reads.
CREATE INDEX IF NOT EXISTS idx_edges_parent     ON edges(edge_type)
  WHERE edge_type IN ('EXTENDS', 'MADE_OF', 'ONE_OF', 'UNPLACED_PARENT');
CREATE INDEX IF NOT EXISTS idx_imports_file     ON imports(file_id);
CREATE INDEX IF NOT EXISTS idx_imports_resolved ON imports(resolved_path);
CREATE INDEX IF NOT EXISTS idx_imports_exported ON imports(file_id) WHERE exported_as IS NOT NULL;
```

**Recursive CTE example — transitive callers (verified set only):**
```sql
WITH RECURSIVE callers(id) AS (
  SELECT from_id FROM edges
  WHERE to_id = :target_id AND edge_type = 'POTENTIAL_CALL'
  UNION
  SELECT e.from_id FROM edges e
  JOIN callers c ON e.to_id = c.id
  WHERE e.edge_type = 'POTENTIAL_CALL'
)
SELECT s.name, f.path, s.line
FROM symbols s
JOIN files f ON s.file_id = f.id
JOIN callers c ON s.id = c.id;
```

This CTE only returns callers the heuristic resolver could statically link. It is
the **verified** set. `mast_callers` MUST also run an `identifier_fts` query for
the symbol name and present those hits as a separate **potential** set — see §9
`mast_callers`.

The walk as built has one more step (2026-10-09, D122). A call in a field
initializer is stored from the class, and `new X()` on `X.constructor` when X
declares one, so a class reached by the walk is followed to its constructor and
the walk goes on from the constructor's callers. The constructor is passed
through and is not itself reported unless it makes a call in the walk. The same
rule already held for the symbol asked about (`queryVerifiedCallers`).

**Recursive CTE example — barrel file / transitive re-export resolution:**

Used by `mast_signature` when the direct symbol lookup returns no result, indicating
the symbol may be re-exported through one or more barrel files.

Note: `re_export_files` edges are file-to-file (using `files.id`). `edges` with
`RE_EXPORTS` type are symbol-to-symbol (using `symbols.id`). The CTE below follows
the file-level chain from `re_export_files`, then locates the symbol in the terminal
file. This correctly separates file IDs from symbol IDs.

```sql
WITH RECURSIVE re_export_chain(file_id) AS (
  -- Start from the file where the agent queried the symbol
  SELECT :start_file_id
  UNION
  -- Follow export * from '...' edges to source files
  SELECT rf.to_file_id
  FROM re_export_files rf
  JOIN re_export_chain rec ON rf.from_file_id = rec.file_id
)
SELECT s.id, s.name, s.kind, s.line, f.path
FROM symbols s
JOIN files f ON s.file_id = f.id
JOIN re_export_chain rec ON s.file_id = rec.file_id
WHERE s.name = :symbol_name
  AND s.file_id != :start_file_id  -- exclude the barrel file itself
LIMIT 1;
```

---

## 7. Index Lifecycle

### 7.1 Indexing (Single Phase — Parse → Chunks → Graph → FTS)

Indexing is a single phase — there is no separate embedding step. `runIndex`:

1. Acquire `run.lock` for the whole run, waiting for as long as another run holds it, then
   `structure.lock` for one batch of writes at a time — see §7.6.
2. Walk project files matching `file_extensions`, respecting `exclude_patterns`.
   Dot directories are entered only where `include_dot_dirs` names them (§4.1).
   The state directory is never walked when it is below the project root, whatever it
   is called. A directory the walk may not read stops it with a message naming the
   directory; it is not skipped.
   Collect `{ path, mtime }` for every file found.
3. **Deleted file cleanup:** load `file_manifest.json` (previous scan's path set).
   Any path present in the manifest but absent from the current walk has been deleted.
   Remove its rows from `graph.db` `files` table (cascade deletes symbols, edges, and
   imports), and delete all matching rows from the `chunks` table.
4. For each file to index (all files on full run; only files where
   `mtime !== manifest[path]` on incremental run): wrap the parse in try/catch. On
   tree-sitter error, log at `warn` level with the file path and error message,
   increment `parse_errors`, and skip to the next file. Never abort the full run.
   On success: run the two-pass walk and extract chunks with type, symbol, `is_exported`,
   and `declaration_hash` metadata.
5. Write chunks to the `chunks` table. Delete and replace all existing chunks for the
   same `file_path`. Triggers on `chunks` keep `chunk_fts` in step. Multi-row inserts here (and for `symbols`,
   `imports`, `identifier_fts`, and `edges`) are batched under SQLite's 32,766
   bound-parameter ceiling, batch-by-batch inside the same per-file transaction
   (`graph/sqliteBatch.ts`), so file size never caps how many chunks get indexed
   (Stage 4.5 S1 — `adr/011-2026-08-17-indexing-scale.md`).
6. Populate `graph.db` from AST imports and relationships, wrapped in a single
   transaction per file (delete-and-replace). `mast index`, `mast init` and a query with `--reindex`,
   when no finished index is there, instead keep a transaction open for about 2 s
   (`BUILD_COMMIT_AFTER_MS`) and `structure.lock` with it, over the files and later over their edges; each
   batch of 16 files is a savepoint; if a file fails, the batch is undone and each of its files written by
   itself, so only that file is lost. If SQLite ends the transaction, as on a full
   disk, the run fails and the next one starts over. A server never does this. Record `RE_EXPORTS` edges from
   `export { x }` clauses and `re_export_files` rows from `export * from '...'`
   clauses.
7. **Stability hash optimisation (incremental only):** the `declaration_hash`
   (signature) and `body_hash` are computed from the AST (signature node vs body
   node), not by splitting chunk text.

   **File-level skip:** a file whose mtime changed but whose chunked content is
   byte-identical (same chunk-id set AND same per-symbol `declaration_hash`/
   `body_hash` signature, and no `block` chunks) is not re-written at all. A
   true *per-symbol* KG-rebuild skip was rejected: under the per-file
   delete-and-replace model (step 6), symbols are re-inserted with new ids, so
   edges must be rebuilt — preserving them per-symbol would be invasive surgery
   on the hot path for marginal gain.

   **Class shells use a member-signature hash, not a body hash.** A `class_shell`
   chunk's content is the synthesized outline (declaration + member signatures + TSDoc;
   no method bodies — see §6.1). Its `body_hash` is therefore computed as
   `sha256(sorted(member_signature_text + member_doc_text).join("\n"))`, where each
   `member_signature_text` is the method's signature line stripped of body. This means:
   - Renaming a method → shell content changes → shell `body_hash` changes → shell
     is rewritten. Correct: the outline visible to the agent now lists a new name.
   - Editing a method body without changing its signature → shell `body_hash`
     **unchanged** → shell content is NOT rewritten; only the affected `method` chunk is.
     Correct: the class's public interface didn't change, only its internals.
   - Adding or removing a method → shell content changes → shell is rewritten, plus
     the new/removed `method` chunk is added/deleted.

   Without this rule, the shell silently drifts out of sync with its members, and
   `mast_search "session validation"` returns a stale outline naming a method that
   no longer exists.
8. Write `file_manifest.json` with the current `{ path: mtime }` snapshot.
9. Write/update `index.json` with `last_indexed` and `file_count`.

Incremental variant: step 4 skips files where `mtime === manifest[path]` and the size and
ctime are those of the `files` row. A file that differs is read and hashed first; if it holds
the bytes its row was made from, the row takes the new stamp and the file is not parsed. Steps 3
(deleted file cleanup) and 8–9 always run.

BM25 search is handled by the `chunk_fts` FTS5 virtual table in `graph.db`, populated
incrementally during indexing (step 5). There is no separate serialization step.

### 7.3 Ranked Search with RRF

Search combines two rankers — FTS5 BM25 (lexical) and the declaration-exact
ranker (ranker D, structural) — using **Reciprocal Rank Fusion**:

$$Score(d) = \sum_{r \in R} \frac{1}{k + r(d)}$$

Where $r(d)$ is the rank of document $d$ in ranker $R$, and $k$ is `rrf_k` (default 60).

RRF is used instead of weighted score addition because the two rankers' scores are on
incomparable scales (a BM25 score and a structural match are not directly comparable).
Rank position, not the underlying score magnitude, is what RRF fuses.

Implementation: run FTS5 BM25 search (and, when enabled, ranker D) independently over a
candidate pool of **4× `limit` per ranker** (40 for the default `limit: 10`),
then apply RRF to produce a unified ranked list. Return the top `limit` results.

**Second RRF input — the declaration-exact ranker (ranker D, F18).** When
`declaration_exact_ranker` is enabled (§4.1, default on), a second ranked list
joins the fusion. Ranker D (`src/search/declex.ts`, the Q1/DECLEX-measured
construction) is symbol-gated and purely lexical-structural:

- The raw query is split on `/[A-Za-z0-9_$]+/` (no camelCase decomposition, no
  lowercasing); only **symbol-shaped** tokens survive the eligibility gate
  (contains an uppercase letter, `_`, `$`, or a digit adjacent to a letter) —
  bare lowercase prose words never reach the ranker.
- Each eligible token matches chunks whose own `symbol_name` **equals the
  token** (full-name match) or **ends with `.` + token** (final-dot-segment
  match — reaches `Class.method` chunks by their method name), both
  case-insensitive, via a direct SQL predicate against `chunks.symbol_name`
  (not FTS — the rule is a structural string comparison).
- Ordering is deterministic: full-name matches before segment-only matches,
  then ascending same-matched-name multiplicity (a uniquely-named match beats
  one of 140 `toJSON`s), then ascending `chunk_id`. The pool is capped at
  4× `limit` like BM25, and the list enters RRF **by rank** with the same
  `rrf_k`.
- Ranker D applies the caller's `file_pattern`/`language` scope to its candidate
  pool **before** ordering and capping, so a scoped search behaves as though the
  index held only the files in scope. Both filters are compiled once per call by
  `search/scope.ts` and applied identically by every ranker RRF fuses — a ranker
  that skipped them would put out-of-scope chunks into a scoped result set, which
  is what D did until 2026-08-20 (`docs/defects/LEDGER.md` D031; this bullet read
  "applies no `file_pattern`/`language` pre-filter (same semantics as BM25)",
  and the parenthetical was wrong about BM25 too — BM25 pre-filtered throughout).
  `chunk_type` and `only_exported` are part of both rankers' queries too, since
  D363: applied afterwards, they emptied a window of better matches of another
  kind. When
  `declaration_exact_ranker` is off, `mast_search` is BM25-only.
- `file_pattern` is a **glob**, compiled by `globToRegex` (`indexer/walker.ts`) —
  the same primitive that matches `exclude_patterns` at index time and backs
  `mast_project_skeleton`'s own `file_pattern`, so one pattern selects one set of
  files everywhere. `*` does not cross `/`, `**` does, `?` is a single non-`/`
  character, `{a,b}` is either, a leading `./` is dropped and a trailing `/`
  means all under it. Matching is case-sensitive, and every other character is
  literal, `[` and `(` too, which are common in the names of route folders.

Provenance: pre-registered and measured as Q1/DECLEX; shipped per the M2 decision
memo as F18 (`adr/004-2026-08-06-ranker-d.md`). The measured **escape variant**
(lowercase-token recovery under a match-count cap) is deliberately NOT shipped —
it is measured harmful off-stratum and requires a fresh pre-registration.
Per-call firing telemetry is persisted to `metrics.declex_json` (§14.3).

**FTS5 sign convention:** SQLite's `bm25(chunk_fts)` returns negative scores — more
negative means a better match. When sorting the FTS5 result set, sort ascending
(most negative first) before applying RRF ranks. Do not negate the scores; rank
position is all that RRF uses.

### 7.4 Startup Reindex (Primary Pipeline Hook)

When `mast serve` starts, the goal is **time-to-first-query in single-digit
seconds**. All 13 tools are registered and ready to serve as soon as Step 3
completes — there is no reduced-capability window and no discriminator on tool
responses to track. Cold-start dead time is the single biggest UX risk to MAST
adoption — see Failure 4 in the design review — so this ladder is structured to
eliminate it.

```
startup
  ├─ STEP 1 (sync, < 1s): bootstrap state directory
  │    ├─ if <state_dir> is missing or empty:
  │    │    └─ if /opt/mast-seed exists (Docker-baked seed, see §13.8):
  │    │         copy /opt/mast-seed → <state_dir>
  │    │    └─ else:
  │    │         run `mast init --no-index` to create config + empty state
  │    ├─ ensure lock markers exist; persist the resolved config
  │    └─ best-effort remove orphaned pre-vector-store state (`lance/`,
  │       `embed_cache/`, `vectors.lock`) left behind by a pre-2026-08-06
  │       install — logged, never fatal, runs on every startup
  │
  ├─ STEP 2 (sync, < 2s): schema version + open database
  │    ├─ if index.json names a NEWER schema_version: refuse to start,
  │    │    naming both versions; the index is left as it is
  │    ├─ if index.json names an OLDER schema_version, or cannot be read:
  │    │    set needs_full_reindex = true and leave the index as it is.
  │    │    Only the writer empties it, in its Step 4 run (`runIndex`,
  │    │    below); until then every read refuses its rows. This step runs
  │    │    in every server before the writer is known, and a reader that
  │    │    emptied the index here did so under the writer rebuilding it
  │    │    (D243)
  │    ├─ open graph.db (better-sqlite3, WAL mode)
  │    └─ verify chunk_fts and identifier_fts tables exist (created on first init)
  │
  ├─ STEP 3 (sync, < 1s): open MCP transport — SERVER READY
  │    ├─ register all 13 tools (mast_search, mast_project_skeleton,
  │    │  mast_exports, mast_signature, mast_callers, mast_dependencies,
  │    │  mast_implementors, mast_reindex, mast_status, mast_efficiency,
  │    │  mast_rename_impact, mast_outline, mast_section)
  │    └─ accept incoming MCP connections
  │
  └─ STEP 4 (async): background incremental reindex
       ├─ scan filesystem: collect {path, mtime} for all matched files
       ├─ deleted_files = manifest_paths - scanned_paths
       │    └─ for each: delete chunks/symbols (acquire structure.lock briefly)
       ├─ stale_files = [f for f in scanned if f.mtime > index.last_indexed
       │                 OR needs_full_reindex]
       ├─ acquire structure.lock
       │    ├─ run the indexer (§7.1) for stale_files
       │    ├─ update file_manifest.json + index.json.last_indexed
       │    └─ release structure.lock
       └─ FROM THIS POINT: the index is up-to-date for stale files
          (mast_search, mast_callers verified+potential, etc.)
```

Where the server watches (§11.4), the file watcher starts immediately
after Step 3's transport opens, independent of Step 4.

The freshness probe (`mcp/freshness-probe.ts`) behind `mast_search`'s
`unindexed_files` signal (§9.0) is primed here too — in the same background
task as Step 4 and strictly AFTER it, so the measurement reflects the index the
reindex just produced rather than racing it. Under `--no-startup-reindex` it is
primed immediately: no reindex is coming, so the drift the operator chose to
keep is exactly what wants measuring.

**`--no-startup-reindex` refusal (M6 Part A).** The empty-during-Step-4 window
above is legitimate and by design — but `--no-startup-reindex` disables Step 4
entirely, and a state dir that has never completed an index run under that
flag would then answer every query `{"results":[]}` forever, with nothing
left to ever fill it in (`eval/GITNEXUS_COMPARISON.md` §13.8 item 4). To catch
only that unrecoverable case, `mast serve` calls `assertServableIndex`
(`mcp/server.ts`) after Step 1 and before Step 2 opens `graph.db`: if
`--no-startup-reindex` was passed AND the state dir is never-indexed
(`graph.db` absent, or `index.json` reports `chunk_count: 0` with
`last_indexed` null/absent) or holds an index an older schema built (D243), the process exits with an error naming the state
dir and suggesting `mast init`/`mast index` or dropping the flag. A state dir
indexed over a genuinely empty file set (`last_indexed` set, `chunk_count: 0`)
is NOT refused — see §9.0's "Empty-index signal" for how that legitimate
empty-index case is surfaced to callers instead. With the startup reindex
enabled (the default), this check is a no-op and Step 3 opens the transport
exactly as described above.

The same check is made by every index run, not only at server startup: `runIndex`
reads `index.json` first, and when it names another version empties the index
under the structure lock and runs as a full index, whether or not `--incremental`
was asked for (D113). The index is emptied inside `graph.db`, not by deleting the
file: a process that has the file open then reads the rebuilt index (D125), and
the metrics tables in it are kept (D126). A run that cannot take the lock fails
with the old index untouched (D127). Without it the first `mast index --incremental` from a git hook after an
upgrade kept the old graph and wrote the new version over it.

What a run does with each stamp:

| `index.json` | The run |
|---|---|
| this version | as asked |
| an older version | prints one line on stderr naming both versions, empties the index, reads every file |
| a newer version | stops with exit 1, naming both versions and the two ways out: upgrade mast, or delete the state directory (D129) |
| unreadable (empty, cut short, or a version that is not three numbers) | as for an older version; the line says the stamp could not be read (D128) |
| absent | reads every file. The stamp is the last thing a run writes, so its absence means no run finished here, and the files a killed run did write would otherwise be skipped as unchanged before their edges were written (D137). When the database already has file rows the run prints one line saying so |

An index a newer mast built is never emptied by an older one: that mast would
find its index gone and rebuild it, and the two would undo each other's work on
every run.

**The version on each file row.** `index.json` is one value for the whole index. A
running `mast serve` of another version writes one file at a time: it refreshes an
edited file on a read, in the shape it knows, and leaves the stamp alone (D142).
So every `files` row carries the schema version that wrote it, in `written_by`,
a nullable column added by `ALTER TABLE` that an older mast does not fill. A row
whose mark is not this version's is treated as changed: an incremental run
queues it and does not skip it as unchanged, and `measureFreshness` counts it
under `changed`. The refresh on a read does not look at the mark.

`CURRENT_SCHEMA_VERSION` is a constant in the mast binary (currently `"1.8.0"`). A
version bump is required any time the SQLite schema or `index.json` fields change
in a way that makes old on-disk state unreadable by the new code. Incrementing
without a state wipe causes a corrupt or partial index; wiping without
incrementing loses the protection. Both are bugs — treat the version as a
migration guard, not a display string.

(Backward-compatible additions that do not break reading an old table — e.g. the
`edges.resolution`/`call_line`/`context` columns added via `ALTER TABLE … ADD
COLUMN` — do NOT require a bump, since `openDatabase` migrates them in place.) On
schema bump the seed index in `/opt/mast-seed` is also invalidated and a full
reindex runs in the background.

A bump is also required when the rows written for an unchanged file change and a
reader relies on the new ones. An old index stays readable in that case and is
still wrong: a file is re-written only when it changes, so the rest keep what the
old version stored. 1.4.0 is such a bump (repair relies on `reexport_aliases`
rows, D112; `mast_signature` on `imports.aliases`). 1.5.0 is another: a `files` row
without a content hash cannot be compared with the file. 1.6.0 changes the tables
themselves: `chunk_fts` reads its text from `chunks`. Until such an index is rebuilt,
`openDatabase` puts temporary triggers on the old tables, so that a read that refreshes
one file keeps them right. 1.7.0 stores a `declare module` block that leads to no file,
which an older index left out (D354). 1.8.0 reads more out of the same files (unnamed
default exports, every name of a `const` statement, JSX in `.js` and `.jsx`, names in any
alphabet, code fences in lists: D360 to D364 and D380) and marks a file that could only be
read in part.

**Fast first-task latency.** With a baked seed (§13.8), Steps 1–3 typically complete
in **2–4 seconds** on a cold container. Step 4 then catches up any files changed
since the seed was built in the background — the agent can begin useful work as
soon as Step 3 completes.

Be precise about what covers that window, because the obvious summary is wrong.
JIT re-parse (§9.0) makes an individual *already-indexed* file correct on read,
and only on the five re-parsing tools; `mast_search` and `mast_implementors`
flag such a file rather than refreshing it, and a file the seed never contained
is invisible to all seven until Step 4 reaches it. The window is therefore
bounded by Step 4, not eliminated by §9.0.

This is the **only hook required for the SDD pipeline**. The BT orchestrator needs no
reindex calls. Files committed by the previous task are picked up by Step 4's
filesystem scan. JIT re-parse (§9) covers files *modified* mid-task before Step 4
has caught up to them — on the five re-parsing tools; elsewhere they are flagged.
Files **created** mid-task are covered by neither and need `mast_reindex` (§11.2)
or the watcher (§11.4).

### 7.5 Mid-Task Reindex (`mast_reindex` MCP tool)

The agent calls `mast_reindex` immediately after writing files, before querying for
symbols it just created. This is synchronous — the tool does not return until the index
is updated. Incremental by default — only files with changed mtimes are touched. For a
typical single-file write this completes in <500ms.

### 7.6 Write Locking

Coarse writes are coordinated by **two advisory file locks**, managed by `proper-lockfile`:

- **`<state_dir>/run.lock`** — held by `runIndex` from start to end, whoever calls it. Another
  run waits for as long as that takes, and says so on stderr after 1 s. It then works from what it
  finds: a run that set out to build a first index goes on as an incremental one if the index was
  finished meanwhile, and one that was handed a walk of the project walks again. Before each batch
  of writes the run checks that the lock is still its own, and stops if it is not. A server that is
  closing gives up a run that still waits. Without this lock two runs worked in turns, which could
  lose links for good (`docs/defects/LEDGER.md` D349) and built a first index twice (D348).
  Taken before `structure.lock`, never inside it. A server's linking of waiting files does not
  take it: the run records those files again at its end.

- **`<state_dir>/structure.lock`** — held during chunk parsing, graph population, and
  FTS index writes (`chunks` table, `graph.db`, `chunk_fts`, `identifier_fts`) for
  **coarse writers only**: `mast index`, the startup full/incremental reindex, and
  `mast_reindex`. It also coordinates the manifest/`index.json` phase, which SQLite
  itself can never protect (plain `writeFileSync`, not a database write).

**Why `proper-lockfile`:** it writes the acquiring process's PID into the lock file and
checks liveness on encounter. If a container is killed mid-index and a `.lock` file is
left on the shared volume, the next process that tries to acquire the lock sees a PID
that is no longer running and breaks the stale lock automatically. No manual heartbeat
or timestamp logic is needed. Always pass `{ stale: 10000 }` (10 seconds) when calling
`lockfile.lock()`; this is the maximum age a lock file is considered valid without a
live PID, and ensures clean recovery from abrupt container exits on shared volumes.

**Behaviour by caller (structure.lock):**
- **CLI commands** (`mast index`): non-blocking — if the lock cannot be acquired within
  2 seconds, exit with a clear error message naming the operation that holds it.
- **`mast_reindex` MCP tool**: blocking with retries — attempt acquisition up to 5
  times with 1-second backoff, then return an error to the agent with the suggestion
  to retry after the current index run completes.
- **`mast serve` startup reindex**: blocking, same retry policy as `mast_reindex`.

**If the lock is compromised while held** — another process judged it stale and took it,
or the lock directory was removed — the operation fails with `LockCompromisedError` and
must be re-run; its result is not trustworthy, because the run was not exclusive.
`proper-lockfile` detects this on its refresh timer, inside an `fs.stat` callback with no
caller on the stack, so `onCompromised` must record rather than rethrow: the library's
default rethrow reached the process as an uncaught exception and killed it
(`docs/defects/LEDGER.md` D036). The error is raised at release instead. **Work already in
flight is not interrupted** — that would require an `AbortSignal` through `withLock` and is
not implemented. The exposure is bounded: SQLite writes stay serialised by `populateFile`'s
`BEGIN IMMEDIATE` regardless of this advisory lock, so what is at risk is the plain-JSON
manifest/`index.json` phase, which the re-run rewrites.

**JIT re-parse from a read tool does NOT acquire `structure.lock`.** `structure.lock`
is one global lock per state dir with no per-file component, so — measured directly
(`eval/e7-concurrency.json`) — it made a JIT re-parse of file A block a JIT re-parse of
file B despite the two touching disjoint rows, driving JIT failure rates as high as
88.5% under pure reader-vs-reader concurrency. Instead, the JIT write goes straight to
`populateFile` (§9.0), which opens its own transaction with `BEGIN IMMEDIATE` and a
**dedicated, short `busy_timeout` of 200ms** (`IMMEDIATE_WRITE_BUSY_TIMEOUT_MS`,
`graph/populate.ts`) — distinct from `graph.db`'s shared 5000ms connection default
(set once at `openDatabase`, `graph/db.ts`) — set immediately before the transaction and restored immediately after, so no
other statement on the connection ever inherits the short value. `BEGIN IMMEDIATE`
takes the write reservation up front instead of discovering contention on commit (the
`SQLITE_BUSY_SNAPSHOT` failure mode a plain deferred `BEGIN` is prone to), and its
`busy_timeout` wait — capped at 200ms rather than inheriting the shared 5000ms default
— is what bounds how long a genuinely contended write can hold up the calling tool. On
exhaustion (`SQLITE_BUSY`/`SQLITE_BUSY_SNAPSHOT`), fall through to the TOCTOU policy
below and return the stale chunk with a `file_busy_returning_stale_cache` flag rather
than blocking the agent indefinitely — the same contract the old lock-retry exhaustion
path used to produce, just reached by a different mechanism.

Coarse writers serialize against each other and against the manifest phase on
`structure.lock`. JIT writes serialize against each other cheaply within one `mast
serve` process (Kysely's SQLite dialect guards every connection acquisition on a `Db`
instance with an in-process mutex) and against coarse writers or other processes via
`BEGIN IMMEDIATE`'s own write-reservation semantics — not via `structure.lock`.
Concurrent readers (all MCP query tools) acquire no lock and take no part in either
mechanism — they only `stat()` files for staleness detection (§9).

`store/lockMetrics.ts`'s JSONL sink (`<state_dir>/lock-metrics.jsonl`) is the standing
instrument for this section's timing claims; `mast metrics --locks` (§14.6) summarizes
it into per-caller hold/wait percentiles and failed-acquisition counts.

---

## 8. CLI Interface

### `mast init [path] [options]`

Initialise mast for a project.

```
Options:
  --state-dir <dir>         Where to write index state (default: <path>/.mast)
  --extensions <ext,...>    File extensions to index (default: .ts,.tsx,.js,.jsx)
  --exclude <pattern,...>   Glob patterns to exclude
  --no-index                Create config only, skip initial indexing
```

`--extensions` and `--exclude` are honoured (F9, Stage 3.5): each is a comma-separated
list, trimmed and with empty entries dropped, where a comma inside braces belongs to the pattern (D385); `--extensions` additionally normalizes
bare names to leading-dot form (`py` and `.py` are both accepted). They take priority
over `mast.config.json` and any previously-persisted `<state_dir>/config.json` — see §4
for the full priority chain.

Creates `<state_dir>/`, writes `config.json`, runs a full index. A `path` that is not a
directory is refused before anything is written (`mast index` does the same), and a
config mast rejects is printed by every command as one line, `mast: <message>`, exit 1. On every subsequent
`mast init`/`mast index`/`mast serve`/`mast status`/`mast query`/`mast metrics` call
against the same state directory, the keys in `config.json` are read back
and applied unless a higher-priority source (CLI flags, `mast.config.json`) overrides
them (§4).

---

### `mast index [path] [options]`

Build or update the index.

```
Options:
  --state-dir <dir>    State directory (resolved from config if omitted)
  --incremental        Only reindex files changed since last index run
  --show-progress      Print indexing progress to stderr
  --checker            Opt-in TypeScript-checker enrichment pass (§10.3.2) —
                        upgrades potential_matches into verified 'checker'
                        edges or drops non-call-site/wrong-declaration noise.
                        Holds one project at a time; can take minutes
                        on a large monorepo — not part of the default
                        index path. Its results last until the next index
                        run that writes a file, which removes them.
```

---

### `mast serve [options]`

Start the MCP server over stdio.

```
Options:
  --state-dir <dir>       State directory
  --no-startup-reindex    Skip the startup staleness check (not recommended)
  --watch                 Watch source files and incrementally reindex on change
                          (see §11.4)
  --no-watch              Do not watch; each question first brings the index up to
                          date (the default)
```

The server runs until the parent process (Claude CLI) closes stdin.

`--no-startup-reindex` combined with a never-indexed state dir is refused at
startup (M6 Part A, §7.4) — that combination disables the one mechanism that
would ever fill the index, so `mast serve` exits with an error instead of
silently answering every query `{"results":[]}` forever. A never-indexed
state dir with the startup reindex left enabled (the default) is unaffected
and starts normally, as does `--no-startup-reindex` against an already-indexed
state dir (including one indexed over a genuinely empty file set).

**The server does not watch unless asked** (since 1.0.0, ADR 024): each question first
compares the files on disk with the index. `--watch` turns the watcher on, except in a linked
worktree (§11.4). Where there is a watcher, on
stdin close, SIGTERM or SIGINT the watcher's work stops, the subscription is
released — measured on nest at 10 to 13 ms end to end including the exit
(ADR 023 stage 3), against the 22 to 25 s the per-path chokidar watches cost to
close (D161) — and the server exits once an index run in flight has finished,
saying so on stderr. A second SIGTERM or SIGINT
leaves at once with exit code 1, cutting the run off (D259). A watcher startup failure
logs a warning and the server continues without watch — which is what makes the
default safe: it cannot prevent the server from starting.

**In a git worktree the watcher is off** (M7), with or without `--watch`. A checkout made
by `git worktree add` is recognised by its `.git` file, whose gitdir holds a `commondir`
file (a submodule's does not). Such a server still builds and serves an index of its own,
in its own state directory, and takes that directory's writer lease for its startup
reindex only, waiting for it if another server holds it, then gives it back (ADR 021,
decision 8, and D258); only the watcher is left out.

**A new worktree is seeded from the main checkout's index** (ADR 024). When the worktree has no
index and the main checkout has one of this schema, made with the same chunk settings, it is copied
under that index's write lock, as a clone where the file system has them. The first incremental run
then compares every file with the hash stored for it and parses only those that differ. From 200
files with a new stamp, git gives the hash of each file it finds unmodified (`git ls-files --stage`,
`git diff-files`); the rest, and all of them where git cannot answer, are read. Until that
run has ended `index.json` carries `awaiting_first_run`, and every read refuses the index: its rows
describe another checkout (D329). `--no-startup-reindex` copies nothing.

**Freshness at query time** (ADR 024). Where nothing watches, which is the default,
each tool call first walks the project and compares it with the index, and indexes only when
something differs. Calls that arrive together share one round; a call that arrives while a round is
looking gets a round of its own, because that one may have passed the file it is about. A call waits
at most 10 s. If the round is not done by then, or failed, the answer comes from what is stored and a
second text block says that it may miss recent changes. `--no-watch` with `--no-startup-reindex`
does none of this and serves the index as it is; `--no-startup-reindex` alone skips only the startup
run. Before each question the server also checks that `graph.db` is still the file it opened. If it was
deleted or replaced, as when a worktree is removed and made again at the same path, the server opens
the one there now (D350). The first question about an index also starts a short process that reads `graph.db` through, so
that it is in memory; it is skipped for a file larger than a quarter of the machine's memory.

**Worktrees are prepared before they are asked about** (ADR 024). A server that brings its index up
to date at query time, started in the main checkout, looks for linked worktrees after its startup
run and every 30 s after that, reading the records in the git common directory. It indexes each
once, the most recently used first and one at a time, then closes it. A worktree whose HEAD, index
and HEAD log git has not written for three days is left alone, and so is every worktree while the
main checkout has no index to copy. Between batches of files the run pauses while a question is
being answered, except a question about the worktree being prepared, which waits for the run itself.
A server started in a linked worktree prepares none.

**One server answers for every worktree of its repository.** Every tool takes an optional `root`,
a path in the server's own checkout or in another of the same repository, found by the git common
directory the two share. The answer comes from that checkout's own index, which is opened, and
seeded if need be, by the first call that names it. Up to eight stay open besides the server's own;
one more closes the one asked about longest ago, and one whose directory is gone is closed after the
next call. `root` is refused when it does not exist, when it is in another repository or in none,
and when its state directory would be another checkout's.

**A worktree writes only its own index.** When the state directory resolves outside the
checkout — through `--state-dir`, `MAST_STATE_DIR`, or a `mast.config.json` whose
`state_dir` is absolute and so shared by every worktree of the repository — the writes are
refused, with an error naming the route that supplied the path. `mast index`, `mast init`,
`mast_reindex` and the startup reindex all fail and write nothing; exit 1. The server still
starts and answers reads, because the damage is the write and refusing to start would leave
the session with no mast tools at all, which is the option ADR 021 rejected for a
reader-only server. Nothing on disk can tell the two indexes apart afterwards:
`freshness_cause`'s `root_mismatch` counts content rather than comparing roots, and a
worktree shares almost every file with its main checkout, so most paths match (D279).

---

### `mast walk [path] [options]`

Report what an index run would walk for the resolved config. Reads no index, writes
nothing.

```
Options:
  --depth <n>          Roll directories up to this many path segments
  --files              List every walked file instead of the directories
  --state-dir <dir>    State directory
  --json               Output as JSON
```

The text output is the resolved `project_root`, the `mast.config.json` read (or that
there is none), the `<state_dir>/config.json` read if one exists (it supplies any key
`mast.config.json` does not set, §4), `file_extensions`, `exclude_patterns` and `include_dot_dirs`, then one
line per directory holding a walked file, with its file count. `--json` emits
`{ project_root, config_file, saved_config_file, file_extensions, exclude_patterns, include_dot_dirs:
[{ directory, status, files }], total_files, directories: [{ directory, files }], files }`.
An `include_dot_dirs` entry with `files: 0` is flagged in the text output, and `status`
says why: `empty` (a real directory with nothing walked below it), `missing` (no entry
of exactly that name, compared case-sensitively as the walk compares it), `symlink`, or
`not_a_directory`. An entry that contributed files is `walked`.

Exit 0 when the walk ran. Exit 1, with one line on stderr, when the config is rejected or
the project path is not a directory.
Exit 2 for a `--depth` that is not a whole number of 1 or more.

---

### `mast status [path] [options]`

Print index health.

```
Options:
  --state-dir <dir>    State directory
  --json               Output as JSON
```

Output:
```
state_dir:      /workspace/.kluster/.mast
project_root:   /workspace/.kluster
schema_version: 1.8.0
index_schema_version: 1.8.0
index_mast_version: 0.6.0
last_indexed:   2026-05-13T14:22:00Z (3 minutes ago)
indexed_files:  142
chunk_count:    1840
stale_files:    0
parse_errors:   0
write_errors:   0
pending_edge_repairs: 0
index_fresh:    true
freshness_cause: none
```

`stale_files` prints its split inline when non-zero — `stale_files: 47  (changed
0, unindexed 27, deleted 20)` — because the field names one of the three things
it counts (§9, `mast_status`).
Each stale file is then named on its own indented line, prefixed with its category
(`  changed   src/a.ts`), at most 20 per category; a category cut at that cap ends with
`... and N more`. `--json` carries the same lists as `stale_paths`.

`project_root` names the tree the report was measured against. It is reported
because `state_dir` alone does not identify it and the two are set
independently: a relative `--state-dir` resolves against the **path argument**,
not the shell's working directory, so one project's index can be read while
another project's files are asked about.

`freshness_cause` carries the same semantics as the `mast_status` MCP tool (§9) —
it prints `none` in human output when the JSON value would be `null`. When it is
`root_mismatch` the table is followed by a plain-language block naming the tree
that was measured and saying that reindexing will not move the numbers. On a
never-indexed project the state directory is not created as a side effect of
running `status`.

`index_schema_version` is the version `index.json` says built the index, printed
under the binary's own `schema_version`. When the two differ, `index_fresh` is
`false`, `freshness_cause` is `index_version`, and the table is followed by two
lines naming both versions and the command that rebuilds. When `index.json` is
there and cannot be read, the line reads `unknown (index.json could not be read)`
and the cause is `stamp_unreadable`; that state is an index, and is not reported
as "not initialised" (D138).

`index_mast_version` is the build that wrote the index, printed under
`index_schema_version`, and `unrecorded` when the stamp does not name one. It
differs from the running binary's version whenever another mast wrote this index —
after an upgrade, that is the ordinary case and the next index run settles it. It
is printed because `index_schema_version` cannot show a writer running old code at
the current schema, which is what produced this repository's three-day edge loss
(D080, S-2).

---

### `mast query <tool> [json] [path]`

Invoke any MCP tool (§9) directly from the CLI — the read tools (`mast_search`,
`mast_project_skeleton`, `mast_exports`, `mast_signature`, `mast_callers`,
`mast_dependencies`, `mast_implementors`, `mast_rename_impact`, `mast_status`,
`mast_efficiency`) and `mast_reindex`, by their exact MCP names.

```
Options:
  --state-dir <dir>     State directory
  --reindex             Run an incremental index (§7.1) before dispatching
  --json                Emit the exact single-line MCP response text (machine
                        use); default pretty-prints the parsed response with
                        2-space indent for humans
```

`--reindex` (also on `mast search`) is the CLI's freshness mechanism. The CLI
has neither of the server's: no watcher (§11.4) and no freshness probe
(§9.0 `unindexed_files`), because a one-shot process has no lifetime over
which to amortise a TTL-cached measurement. Semantics:

- **Incremental, never full.** `mast index --full` remains the way to rebuild.
- **Refreshes, does not bootstrap.** It runs strictly *after* the never-indexed
  guard below, so a missing `graph.db` still fails fast with that guard's
  message rather than being silently created as a side effect of the flag.
- **Reports on stderr**, never stdout — the refresh is a side effect of the
  query, not part of its answer, and `--json` consumers must keep a parseable
  stdout.
- **Never fatal.** The run takes `structure.lock`, and with a `mast serve`
  writing it too (§11.4) losing that race to a concurrent writer is an
  ordinary outcome. A failed refresh warns and the query is answered from the
  existing index; failing the query over a refresh that did not happen would
  be a worse answer than a slightly stale one.

`json` (positional, default `'{}'`) is the tool's argument object as a JSON
string; `path` is the project root (same resolution as every other command's
`[path]`).

Identical-output-by-construction: `mast query` dispatches through the exact
same registered tool handler an MCP client's call would invoke — the same
schema validation, the same JIT/staleness handling, the same `_stats`
block — so CLI output can never drift from the MCP transport's, by
construction rather than by keeping two implementations in sync.

Examples:
```
mast query mast_status '{}' /path/to/project
mast query mast_search '{"query":"add","limit":5}' /path/to/project --json
mast query mast_exports '{"file_path":"src/math.ts"}'
```

Error behavior (all exit 1, message to stderr):
- **Unknown tool** — lists every registered tool name.
- **Malformed JSON argument** — names the parse failure.
- **Args that fail the tool's own zod schema** — the zod issues.
- **State dir with no `graph.db`** (never-indexed project) —
  ``no index found at <state_dir>; run `mast init` / `mast index` first``.
  In a linked worktree whose main checkout has an index, the command copies that one and brings it up to
  date instead, and says so on stderr (ADR 022).
  This is `mast query`'s own fail-fast guard, parallel to `mast serve`'s
  `--no-startup-reindex` refusal (M6 Part A, §7.4). Because `mast query`
  dispatches through the same registered tool handlers, the M6 Part B
  `index_empty` signal (§9.0) appears on its responses automatically — an
  indexed-but-empty corpus queries fine and says so.

---

### `mast install-hooks [path]`

Install `post-commit` and `post-checkout` hooks that run `mast index` incrementally on the checkout they
fire in (§11.3). `<path>` is the top directory of a checkout, linked worktrees included.

- The directory is the one git reports (`git rev-parse --git-path hooks`), so `core.hooksPath` and the
  directory worktrees share are followed. Husky's generated `.husky/_` stands for `.husky`. A directory
  outside the repository is refused: exit 1, nothing written.
- A shell hook that exists is kept, and mast's marked block goes above its own lines, where an `exit`
  cannot skip it. A second run changes nothing.
- A hook that is a link, is not a shell script, is not executable, or holds half a block is left as it
  is. The command names it on stderr with the block to add, and exits 1.

For developer ergonomics outside the SDD pipeline. Not required for the automated
pipeline.

---

## 9. MCP Tools

All tools are exposed on the `mast` MCP server. Tool names follow the convention
`mast_<action>`.

---

### 9.0 Staleness Handling (All Read Tools)

**An index of another schema version is refused.** Before it answers, each of the
eight tools that read stored rows (`mast_search`, `mast_project_skeleton`,
`mast_exports`, `mast_signature`, `mast_callers`, `mast_dependencies`,
`mast_implementors`, `mast_rename_impact`) reads `index.json`. When it names
another schema version than the binary's, the tool returns an error naming both
versions: over an older index it says to run `mast index` or call `mast_reindex`,
over a newer one to upgrade mast. The rows may be wrong for this code, and a
warning beside a wrong answer is still a wrong answer (D138, decided 2026-10-08).
Three states pass: no stamp, a stamp that cannot be read, and the stamp a rebuild
leaves while it runs (the old version's name over an emptied index), so a server
rebuilding at startup answers with `index_empty`. `mast_status`, `mast_reindex` and
`mast_efficiency` do not refuse. `mast query` and `mast search` run the same
handlers and so the same check; `mast search --reindex` rebuilds an older index
first and then answers. The check is one small file read per call: 26 to 47 µs
measured over five runs of 10,000 on one machine.

Every read tool that returns line coordinates (`mast_search`, `mast_signature`,
`mast_exports`, `mast_callers`, `mast_dependencies`, `mast_implementors`,
`mast_rename_impact`) performs a **mandatory server-side staleness check**
before returning. This is
not optional and is not controlled by the caller — the index is responsible for
its own consistency, not the agent. `mast_project_skeleton` is exempt: its
response is a directory map of exported symbol names with no line coordinates
to go stale (P3).

**The agent must never see a chunk whose line coordinates do not match the
current file on disk without being told.** Returning stale line numbers
unflagged leads directly to agent-assisted corruption: the agent issues an
`Edit` against the stale range and overwrites unrelated logic. This class of
failure does not surface as an error — it surfaces as silent, hard-to-attribute
breakage downstream. Two different mechanisms enforce this, chosen per tool by
how many files a single call's results can span:

- **Just-In-Time (JIT) re-parse** (`mast_signature`, `mast_exports`,
  `mast_callers`, `mast_dependencies`, `mast_rename_impact`) — these tools'
  results are scoped to one file, or a small, explicitly-named set, so a
  stale result can be transparently refreshed in place. See below.
- **Stat-and-flag** (`mast_search`, `mast_implementors`) — these tools can
  return results spanning dozens of files in one call, so JIT re-parsing
  every result file would mean up to ~50 tree-sitter re-parses and write
  transactions per call, and re-parsing a result file mid-response could
  shift its rank, gain or lose a match, or change its chunk boundaries —
  invalidating the ranking/query that already selected the result being
  "refreshed". Instead,
  after results are computed, each **unique** result `file_path` is
  `statSync`'d (no lock, no re-parse, no DB write) and its disk mtime
  compared against the indexed `files.mtime`. Any difference, or a failed
  stat (file deleted/renamed since indexing — its coordinates are
  definitely untrustworthy), sets `stale: true` on that result; a file
  absent from the `files` table (nothing indexed to be stale against) is
  left unflagged. **C1** split this signal into its own `stale` field,
  distinct from the JIT-refresh tools' `file_busy_returning_stale_cache`
  below — no lock is ever taken here, so nothing is ever "busy" in that
  sense; see the "Confidence signals (C1)" table below for the full
  picture.

**Just-In-Time (JIT) re-parse.** For every result a JIT-refresh tool is about to return:

1. `fs.stat()` the `file_path`. Compare disk `mtime` against the chunk's stored
   `file_mtime`.
2. If mtime, size and ctime are the stored ones → return the result unchanged. Fast path.
   If only the ctime differs (or none is stored, because the file was written under 50 ms
   before it was read), hash the file: the same content hash is the same file. An edit that
   puts the mtime back is caught here, and a `chmod` is not taken for one.
3. If they differ → the chunk is stale; an older mtime counts, since `cp -p`,
   `mv` and `tar` replace a file under one (D323). Re-index **this file
   only** (one tree-sitter parse, one `BEGIN IMMEDIATE` transactional
   delete-and-replace against the `chunks` table, `graph.db`, `chunk_fts`,
   `identifier_fts` — see §7.6; no `structure.lock` acquisition on this path).
   The edges out of the file are then resolved again, and those into it
   unless other files see no change in it, within a
   250 ms budget (§10.3.1); files not reached are reported as
   `pending_edge_repairs`.
   Re-resolve the tool's result against the refreshed chunks. A single-file
   re-parse typically completes in 10–50ms; the transactional write itself is
   bounded by a dedicated 200ms `busy_timeout` (§7.6), not the connection's
   shared 5000ms default a genuinely contended write would otherwise wait
   out.

JIT re-parse covers files already known to the index. It does not discover a
brand-new file or a newly-created symbol — those become searchable via the next
`mast_reindex` call, the startup reindex, or the watcher (§7.4/§11.4, on by
default) reaching them. `mast_search` reports the size of that blind spot as
`unindexed_files` when a serve process has measured it. The agent prompt should still recommend `mast_reindex` after writing new
files or symbols — not because JIT leaves existing files stale (it doesn't), but
because discovery of new ones requires an actual indexing pass.

**TOCTOU Policy (file mid-write).** Between `stat()` and `parse()`, the file
may be in the middle of being written by another process (e.g., the agent's
own `Edit` tool, an editor save, a `git checkout`). Tree-sitter on partial
source either throws or produces a truncated tree. The policy:

1. On parse error or empty tree, sleep **50ms** and retry **once**.
2. If the second attempt also fails, return the **previous (stale) chunk** with
   a `file_busy_returning_stale_cache: true` flag on the result. Do not throw
   — the agent has no recovery for a thrown error, but it can interpret the
   flag.
3. If the file no longer exists (deleted), remove its rows from the graph and
   chunk stores and return whatever results remain (possibly empty).

**`identifier_fts` and `chunk_fts` updates.** The JIT re-parse rewrites the
FTS5 rows for the affected file in the same transaction as the chunk/graph
rewrite. There is no separate sync step.

**Concurrency.** Two simultaneous read tools targeting different stale files
no longer serialize on any lock (§7.6) — each parses its own file fully in
parallel, and only briefly contends on the transactional write. That write
is bounded by the dedicated 200ms `busy_timeout`
(`IMMEDIATE_WRITE_BUSY_TIMEOUT_MS`, §7.6): under real contention, `BEGIN
IMMEDIATE`'s `busy_timeout` wait is a **synchronous** hold on the whole
`mast serve` process's event loop (better-sqlite3's busy-wait is native and
blocks the process, not just the calling request) — 200ms is the accepted
trade at this magnitude, comparable to the 3×100ms lock-retry budget the
pre-F11 JIT path used to pay, and far below the connection's shared 5000ms
default, which would otherwise freeze the entire process for up to 5 seconds
per contended write.

**Result shape.** Every JIT-refresh read tool's result objects MAY include
`file_busy_returning_stale_cache: true` (omitted when false). Result schemas
in the per-tool sections below document only the steady-state shape; this flag
is implicit on all of them. Tools whose response is a single-file envelope
(`mast_exports`, `mast_dependencies`) or whose staleness taints the whole
answer (`mast_callers`, `mast_rename_impact`) carry the flag at the envelope
level instead of per-entry. `mast_signature` carries it per-result — except
when a `file_path`-narrowed query returns **zero** results while that file's
JIT re-parse could not acquire the lock: with no result objects to carry the
signal, the flag appears on the response envelope (F14), so "no results" from
a stale, un-refreshable file never reads as "symbol doesn't exist".
`mast_search` and `mast_implementors` carry a **different** field, `stale`,
per-result — via stat-and-flag rather than JIT re-parse (F7, see above; split
into its own field by C1, see the table below) — each result's `stale`
reflects that result's own `file_path` statting newer-on-disk or failing to
stat, independent of every other result in the same response.

**Empty-index signal (M6 Part B).** Every read tool with a primary result
array — `mast_search`, `mast_project_skeleton`, `mast_exports`,
`mast_signature`, `mast_callers`, `mast_dependencies`, `mast_implementors`,
`mast_rename_impact` — MAY attach `index_empty: true` to its response
envelope. Present only when BOTH (a) that tool's primary result set came back
empty (for `mast_callers`, both `verified_callers` AND `potential_matches`;
for `mast_rename_impact`, all four of `declaration_sites`, `verified_callers`,
`potential_matches`, and `barrel_exports`) AND (b) the `chunks` table has zero
rows at that moment (`mcp/tools/_helpers.ts`'s `isIndexEmpty`, checked only on
the already-empty-result path — a populated response never pays for this
check). Distinguishes "`[]` because nothing is indexed yet, or you pointed at
the wrong state dir" from "`[]` because no match" — the exact ambiguity M6
(`eval/GITNEXUS_COMPARISON.md` §13.8 item 4) names, and the legitimate empty
window §7.4's startup ladder deliberately leaves servable (see the
`--no-startup-reindex` refusal note in §7.4, which catches only the
never-recoverable case, not this one). Omitted entirely when false, same
present-only-when-true convention as `file_busy_returning_stale_cache` above
— never present-and-false. Independent of `mast_search`'s `suggestions` field:
a truly empty index yields no suggestions either, but the two are not
coupled — either may be present without the other. `mast_status` is
unaffected (it already reports `chunk_count`/`index_fresh` directly — it IS
the diagnostic surface); `mast_efficiency` and `mast_reindex` have no primary
result array and never carry this flag.

#### Confidence signals (C1)

MAST does not compute a single scalar "confidence score" for a result — it
never has, and C1 does not introduce one (`eval/GITNEXUS_COMPARISON.md`
§13.8 item 5 / §14.8 item 5: "frame as unification, not a new feature").
What existed before C1 was a set of independently-evolved signals, computed
in different tools for different reasons, some sharing one misleading field
name. C1's only change is documentation and one field split — no new enum,
no wrapper object, no field beyond the rename (see the F7 result's
"Known naming tension" note above, and `adr/008-2026-08-09-honest-surfaces.md`;
the C1 result block is `adr/proposals/honest-surfaces/PLAN-EXCERPT.md` § "C1 result").
This table is the single place that lists every signal an agent may see
across all MCP tools, and what to do with each one:

| Field | Carried by | Meaning | Agent action |
|---|---|---|---|
| `resolution` | `VerifiedCaller` entries (`mast_callers`, `mast_rename_impact`) | How this call site was statically resolved to the queried declaration — one of ten values (`import`, `field_type`, `parameter_type`, `new_expression`, `same_file`, `checker`, `this_method`, `super_method`, `construction`, `static_method` — `this_method`/`super_method` added by F4, Stage 3, for `this.foo()`/`super.foo()` call sites; `construction` is `new X()`, listed as a caller of X's constructor when the class declares one and of the class otherwise; `static_method` is `X.make()` on a class). | High confidence. Safe to act on directly (e.g. as a rename/refactor site) without further verification. |
| `reason` | `PotentialMatch` entries (`mast_callers`, `mast_rename_impact`) | Why this call site could **not** be statically resolved — currently always `identifier_match_no_resolved_edge`. | Mandatory review. This is a name-match, not a verified edge; confirm it is a real call site before acting on it. |
| `file_busy_returning_stale_cache` | JIT-refresh tools' results/envelopes (`mast_signature`, `mast_exports`, `mast_callers`, `mast_dependencies`, `mast_rename_impact`) | A refresh **was attempted** (this file's JIT re-parse) and lost to genuine write contention (`populateFile`'s `BEGIN IMMEDIATE` exhausted its `busy_timeout`), so the previous, possibly-stale chunk was returned instead. | Contended, not wrong-by-design. Retry shortly — the contention is expected to clear (§7.6). |
| `stale` | `mast_search` / `mast_implementors` per-result (F7) | This result's `file_path` stat'd with a different mtime than its indexed one, or the stat failed — **no refresh was attempted by design** (stat-and-flag, not JIT re-parse; see above). | Treat this result's line coordinates as untrustworthy. A `mast_reindex` call, or any JIT-refreshing tool call against the file, heals it. |
| `index_empty` | Every primary-result read tool's envelope (M6) | Nothing is indexed at all — the empty result set is not "no match", it is "no index (yet)". | Run `mast init`/`mast index`, or — if a startup reindex is in progress — wait and retry. Over MCP a note beside the answer says which of the two applies. |
| `unindexed_files` | Every primary-result read tool's envelope (D054). The five whose answer claims to be an exhaustive *set* — `mast_search`, `mast_callers`, `mast_implementors`, `mast_rename_impact`, `mast_project_skeleton` — carry it whether or not they found anything, because a short list drawn from an incomplete corpus reads exactly like a complete one and is the form that gets acted on. The three that answer about one *named* thing — `mast_signature`, `mast_exports`, `mast_dependencies` — carry it only on an empty answer, where "absent" and "never indexed" are indistinguishable; a hit is correct however much else is missing. | This many files exist on disk and are **not in the index** — measured by the serve process and TTL-cached; the request never awaits a measurement, though it may schedule one (amortised, not free — `mcp/freshness-probe.ts` documents the residual). Where `index_empty` says "nothing is indexed", this says "the index is populated but behind": these results were ranked over a corpus missing N files. Advisory — it does not claim any of the N would have matched. Absent means either nothing is unindexed or no measurement has landed yet; the two are deliberately not distinguished on the wire, because both mean "no warning to give". | Do not conclude a symbol is absent. Call `mast_reindex`, then re-query. |
| `empty_because` | `mast_search`, `mast_project_skeleton`, `mast_exports`, `mast_signature`, `mast_callers`, `mast_rename_impact`, `mast_dependencies`, on an empty answer (D364–D366) | The question could not have found anything: there is no such file or folder in the index, no indexed file matches `file_pattern`, or the query has no word in it. The text says which. A `file_path` may be absolute, start with `./` or use `\`; the answer has it as the index does. | Correct the path or pattern and ask again. |
| `pending_edge_repairs` / `pending_edge_repairs_naming_symbol` / `pending_edge_repairs_hint` | `mast_callers`, `mast_implementors`, `mast_rename_impact`, `mast_dependencies`, `mast_signature` envelopes | That many indexed files have not had their edges resolved again after another file changed; a background run stopped at its time budget (§10.3.1). These tools answer from edges or resolved imports, so the answer may be missing an entry from one of those files, or hold one that is out of date. The tool resolves the waiting files that name the symbol before it answers, and for a member those that name its class, a class below that, a name either is exported again under, or a constant the member is bound to (§10.3.1, D352); `pending_edge_repairs_naming_symbol` counts those it did not get to, and is absent on a transitive answer. At 0 the answer can still change: a waiting file that names none of these can still decide it. `mast_dependencies` and `mast_signature` resolve the waiting files whose imports they read, and carry no such count (D353); the former carries the signal only when that file is still waiting or a changed file has not been announced to its importers yet. Present only when the count is above zero. | Nothing when the naming count is 0. Otherwise ask again, or run `mast_reindex` first. |
| `answered_for` / `other_declarations` / `other_declarations_total` | `mast_callers`, `mast_rename_impact` envelopes | No `file_path` was given and several files declare the name (D331). The callers are those of the declaration in `answered_for`. `other_declarations` lists the other files, most called first, each with its line and its number of direct verified callers; none of those callers is in `verified_callers`. At most 20 are listed, and `other_declarations_total` gives the number when there are more. All three are absent when one file declares the name. | If the one you mean is in the list, ask again with its `file_path`. |
| `no_entry_hint` / `calls_recorded_under` | `mast_callers`, `mast_rename_impact` envelopes | `no_entry_hint`: mast has no entry for the name in the file asked about, as for a constant that is not a function (D341). No caller can be verified; `potential_matches` holds the places that write the name. It also says when another file declares the name, and when no indexed code has it. `calls_recorded_under`: a constant of the name is set to a bound method (`const run = tool.run.bind(tool)`), and its calls are recorded under that method; each entry has the constant's file, the method, its file and its number of direct verified callers. It is also given beside an answer for a declaration of the same name, when no `file_path` was given. Both are absent otherwise. | With `calls_recorded_under`, ask again for that `symbol` and `file_path`. With the hint alone, review `potential_matches`: 0 verified callers does not mean unused. |
| `unlinked_calls` | `mast_callers`, `mast_rename_impact` envelopes, for a `Class.method` that the index declares (D397) | `count` lines hold `.method(` and have no edge, so are in neither list: the type of the receiver was not known. `at_least: true` when more than 1,000 pieces of code hold the name and only those were read. `places` (file, line, text) when there are 10 or fewer; for a call that sets a field, the line is the class's. Not counted: comments, Markdown, the places in `potential_matches`, every line of a piece of code that has a linked call of some `.method` (one line is stored for each caller and callee, so the rest cannot be told from repeats), and calls not written `.method(`, such as `.method<T>(`. The checklist of `mast_rename_impact` has the count too. | Read the `places`, or search the text for `.method(`, before concluding that a method is unused or a rename is complete. |
| `truncated` | `TypeContextEntry` (`mast_signature`'s `type_context`) | This referenced type's declaration was clipped at the 50-line cap. | Re-read the file directly (or call `mast_exports`/a narrower `mast_signature` query) for the full declaration if the clipped portion matters. |
| `potential_truncated` | `CallersResponse.summary` / `RenameImpactResponse.summary` (`mast_callers`, `mast_rename_impact`) | The `identifier_fts` fetch behind `potential_matches` is capped at 50 entries; this carries the real, uncapped match count when the cap is hit (F10, Stage 3). Reports RAW fetch truncation only — `potential_matches` may still be smaller than the cap even when this field is present, because verified-overlap exclusion and checker-verdict filtering run AFTER the capped fetch (already visible via `checker_classified_*`). | The potential set is incomplete — narrow the query, or run `mast index --checker` to classify candidates away. |
| `results_truncated` / `exports_truncated` | `SignatureResponse` / `ImplementorsResponse` / `ExportsResponse` envelopes (`mast_signature`, `mast_implementors`, `mast_exports`) | The result list is capped at `limit` (default 50, the same constant `potential_matches` uses); this carries the real, uncapped total when the cap is hit (D043). Unlike `potential_truncated` there is no post-cap filtering, so the returned page is always exactly `limit` long when this field is present. | A first page, not the answer. Pass a larger `limit` (max 500), or narrow with `file_path`. Before D043 these tools were unbounded: `mast_signature{symbol:'execute'}` over a 14k-file monorepo returned 580 declarations / 331k tokens in 78 s, which over MCP exceeded the client timeout and returned nothing. |

`file_busy_returning_stale_cache`, `stale`, `index_empty`, `unindexed_files`,
`potential_truncated`, `results_truncated` and `exports_truncated` all follow the same **omitted-when-false /
present-only-when-true** convention (never present-and-false) established
above — `potential_truncated`'s "false" case is "the fetch came back under
the cap," where the fetch count already IS the real count. `resolution` and
`reason` are always
present on their respective entry types (a `VerifiedCaller`/`PotentialMatch`
without one would be meaningless). `truncated` is the one exception: it is
an always-present `boolean` on every `TypeContextEntry`, not an optional
flag — callers check its value rather than its presence.

---

### `mast_search`

Lexical BM25 + declaration-exact search via RRF (§7.3). Returns chunks, not full files.

**Input:**
```json
{
  "query": "string",
  "limit": 10,
  "language": "typescript | javascript | markdown | null",
  "file_pattern": "glob pattern | null",
  "chunk_type": "function | method | class_shell | interface | type | export | block | doc | null",
  "only_exported": false
}
```

`only_exported: true` restricts results to chunks where `is_exported = true`. Use
this when looking for a service or utility to call into — it eliminates internal
implementation details from results.

**Output:** `SearchResponse`
```json
{
  "results": [
  {
    "file_path": "api/services/auth/src/handler.ts",
    "start_line": 42,
    "end_line": 58,
    "content": "export async function handleLogin(...) {",
    "chunk_type": "function",
    "symbol_name": "handleLogin",
    "parent_symbol": null,
    "is_exported": true,
    "match_score": -4.21,
    "rank": 1,
    "match_snippet": "...async function [1mhandleLogin[0m(req: [1mLoginRequest[0m..."
  }
  ]
}
```

`match_snippet` is produced by SQLite's `snippet(chunk_fts, 0, '**', '**', '...', 12)`
function. It returns a short fragment of the chunk content with matched terms marked,
so the agent can see immediately why the result was returned without reading the full
`content` field. The fragment length (12 tokens) is configurable.

`match_score` carries the BM25 score (negative — §7.3's FTS5 sign convention) when the
FTS ranker produced a hit for this chunk, and `null` when the chunk reached the result
set only through ranker D (declaration-exact, §7.3). `rank` is the chunk's position in
the RRF-fused list and is always present, starting at 1.

`parent_symbol` is populated only on `method` chunks (carries the enclosing
class name); `null` for all other chunk types.

**Zero-result assist (`suggestions`).** When a search returns no results — no
FTS or ranker-D hit within the scope and the `chunk_type` / `only_exported`
filters — the tool does not return a bare dead end. It runs a relaxation pass
and attaches a `suggestions` array of `{ symbol, file_path, reason }` "did you
mean" candidates.

```json
{
  "results": [],
  "suggestions": [
    { "symbol": "handleLogin", "file_path": "api/services/auth/src/handler.ts", "reason": "similar symbol name" },
    { "symbol": "handleLogout", "file_path": "api/services/auth/src/handler.ts", "reason": "matched split query terms" }
  ]
}
```

Candidates are gathered from three complementary passes, de-duplicated by
`(symbol, file_path)` and capped at `limit`:

- **Trigram symbol-name similarity** against the `symbols` table (Dice
  coefficient over character trigrams; SQLite ships no `pg_trgm`, so the ranking
  is computed in-process). `reason: "similar symbol name"`.
- **FTS retry over split query terms** — the query is split on camelCase,
  acronym, and snake/kebab boundaries (`getUserById` → `get`, `user`), then
  re-run against `chunk_fts`. `reason: "matched split query terms"`.
- **`identifier_fts` near-miss** — the same split terms are OR-matched against
  the identifier index. `reason: "identifier near-miss"`.

**Trigger and contract.** `suggestions` is present (possibly empty) **only when
`results` is empty**, and is omitted from the response entirely when results
were found. Suggestions are advisory: they are **never** promoted into
`results`, so `results` stays `[]` on the assist path. The agent should treat
them as vocabulary hints to re-query with, not as answers.

**Shell/method dedup (`related`).** Class decomposition (§10.1) means one query
can match both a `method` chunk and its parent `class_shell`, whose synthesized
outline repeats the same signature — returning both charges the agent twice for
one fact. A post-RRF presentation pass therefore keeps only the higher-ranked
half of every shell↔method pair and attaches a `related` hint to the survivor:

- surviving `method` (shell suppressed): `"related": { "parent_symbol": "AuthService" }`
  — the class outline also matched; query the class name for the full picture.
  When several methods of the class survive, the hint lands on the
  highest-ranked one only.
- surviving `class_shell` (methods suppressed): `"related": { "methods_matched":
  ["AuthService.validateSession", "AuthService.refresh"] }` — these specific
  members also matched; read them next instead of re-searching.

Rules: shell and method are paired by `parent_symbol` + the same `file_path`
(same-named classes in different files never collapse); methods never suppress
each other; ranking math is untouched — suppression frees slots that are
backfilled from the RRF candidate tail, so the response still returns up to
`limit` distinct results, and `rank` values are re-assigned after dedup so they
remain contiguous from 1. `related` is absent when no collision occurred.

**When used:** primary code discovery — replaces `Grep`, `Glob`, and exploratory `Read`.

---

### `mast_project_skeleton`

All file paths in the project with their exported top-level symbol names. Returns
names only — no signatures, no bodies. Designed to give the agent a compressed
architectural overview in a single call.

**Input:**
```json
{
  "directory": "api/services/auth | null",
  "max_depth": 2,
  "file_pattern": "glob pattern | null"
}
```

`directory` scopes the skeleton to a subtree of the project — essential for large
monorepos where a full skeleton would be noisy. `max_depth` limits directory traversal
depth relative to `directory` (or `project_root` if omitted). `directory` is a
whole folder: `src/api` does not take in `src/api-old` (D383). Both are optional;
omitting both returns the full project skeleton.

**Output:** array of `FileSkeleton`
```json
[
  {
    "file_path": "api/services/auth/src/index.ts",
    "exports": ["handleLogin", "handleLogout", "AuthPlugin"]
  },
  {
    "file_path": "api/services/auth/src/repository.ts",
    "exports": ["AuthRepository"]
  }
]
```

Sourced from the exported rows of `symbols` and, for constants and enums, which have
no row there, of `chunks` (D367). No tree-sitter reparsing at query time.

**When used:** early in a task for orientation — "what services exist and what do they
expose?" before deciding which files to query further. Replaces opening multiple
`index.ts` barrel files. Scope with `directory` when working within a known service
subtree to avoid noise from unrelated packages.

---

### `mast_exports`

All a single file exports, with type signatures. No function bodies.

It lists what the file declares and also what it exports by naming it (D361):
`export { x } from`, `export * as ns from`, `export { x }` of an import,
`export default x` (as `default`), `export = x` (as `export=`), namespaces and
`export import`. An entry that comes from another module has that module in
`from`. The names behind `export * from` are not repeated: `exports_all_of` lists
those modules. CommonJS (`module.exports`) is not read. `partly_read: true` says
that part of the file could not be parsed, so exports may be missing (D381);
`mast_signature` gives `partly_read_files` (`{ count, paths }`) with an empty
answer, and `mast_status` always. The mark is for an error that can move or hide a
declaration, not for every parse error: tree-sitter reads some valid code as one
(D340).

**Input:**
```json
{
  "file_path": "api/services/auth/src/index.ts",
  "limit": 50
}
```

`limit` is optional (default 50, max 500). When the file exports more than
`limit` symbols the response carries `exports_truncated` with the real total —
see §9.0's confidence-signals table (D043).

**Output:** array of `Export`
```json
[
  {
    "name": "handleLogin",
    "kind": "function",
    "signature": "export async function handleLogin(req: LoginRequest, reply: FastifyReply): Promise<void>",
    "line": 42,
    "doc": "Validates credentials and issues a session token. Throws UnauthorizedError on failure."
  },
  {
    "name": "AuthPlugin",
    "kind": "class",
    "signature": "export class AuthPlugin implements FastifyPlugin",
    "line": 12,
    "doc": null
  }
]
```

**When used:** "What does this file expose?" before deciding whether to open it.
Replaces a full-file `Read` when the agent only needs the public API surface.

**Implementation:** tree-sitter AST walk — extract `export_statement` nodes and
`export_clause` nodes. For each exported declaration, extract the declaration node
up to (not including) the body `{ ... }` block. Extract leading TSDoc/JSDoc comment.

---

### `mast_signature`

Declaration, TSDoc, and resolved parameter type context for a named symbol.

**Input:**
```json
{
  "symbol": "handleLogin",
  "file_path": "api/services/auth/src/handler.ts",
  "limit": 50
}
```

A constant and an enum are answered with their source as the `signature` (D367).

`file_path` is optional. When omitted, matching symbols across the codebase are returned.
If multiple matches are found and the caller only expects one, pass `file_path` to
disambiguate. There is no "first match" shortcut — an ambiguous query returns the match
set so the agent can choose, **up to `limit`** (default 50, max 500).

**This paragraph used to promise "the full match set", and that promise was the defect
(D043).** Uncapped, a common method name in a large monorepo returned 580 declarations and
331k tokens after 78 seconds — and over MCP it exceeded the client's timeout and returned
nothing at all, so the guarantee was not merely expensive, it was unkeepable. When the cap
is hit the response carries `results_truncated` with the real total, so a first page is
still distinguishable from a complete answer.

**Output:** `SignatureResult[]` — always an array, even for a single match.
```json
[
  {
    "symbol": "handleLogin",
    "file_path": "api/services/auth/src/handler.ts",
    "line": 42,
    "signature": "export async function handleLogin(req: LoginRequest, reply: FastifyReply): Promise<void>",
    "doc": "Validates credentials and issues a session token. Throws UnauthorizedError on failure.",
    "params": [
      { "name": "req", "type": "LoginRequest" },
      { "name": "reply", "type": "FastifyReply" }
    ],
    "return_type": "Promise<void>",
    "type_context": [
      {
        "name": "LoginRequest",
        "signature": "interface LoginRequest { email: string; password: string; }",
        "file_path": "api/services/auth/src/types.ts",
        "line": 3,
        "truncated": false
      }
    ]
  }
]
```

When `file_path` is omitted and multiple files define a symbol with the same name,
`type_context` is still resolved per entry using that entry's containing file as the
resolution root. Entries are ordered by `is_exported` descending (exported symbols
first), then by `file_path` ascending.

**Transitive export resolution:** when looking up a symbol by name, the `symbols`
table is queried first. If the symbol is not found directly but a `RE_EXPORTS` edge
or `re_export_files` row exists pointing from the queried file to another file, the
lookup recurses through that chain until the source declaration is found. This handles
barrel file patterns where `packages/shared/src/index.ts` re-exports everything from
internal modules three levels deep. The recursive CTE for this lookup mirrors the
callers pattern already in §6.3.

**`type_context` resolution rules:**
1. Extract all named types from `params` and `return_type`, off the syntax tree: every
   type reference, the first name of a dotted type (`Color` of `Color.Red`) and the
   first name after `typeof`. Built-in names are dropped. A word in a comment, a string
   or a property key is not a name, and a name need not begin with a capital (D149).
   Nor is a type parameter of the function, of its class, or of a function type
   inside the annotation, whatever type shares its name (D173).
2. For each type name, resolve the declaration using this priority order:
   a. **Same file first:** a `symbols` row of the containing file with that name that
      is not a re-export marker. This handles types defined alongside the function.
   b. **Imports:** the `imports` row of the containing file that binds the name. A
      specifier written `{ a as b }` binds `b` and not `a` (`imports.aliases`, schema
      1.4.0). `import b from` binds `b` to the name `default` in the same way
      (2026-10-09, D130). The declaration is then looked for from `resolved_path` under the
      exported name, through named re-exports and `export *` rows, by the walk the
      call resolver uses (§10.3.1). The entry carries the name the signature uses and
      the text of the declaration.
   c. **Bound and not reached:** when an import binds the name and no declaration is
      reached (a package, a module that matched no file, a file that does not export
      it), omit the type. No other file is tried (D114).
   d. **Not bound in the file:** any exported interface, type alias or class of that
      name in the project, first by path. This is a guess, kept for global types and
      for files mast did not get an import row from; omit when there is none.
3. If found in the monorepo: extract the declaration from `graph.db` `symbols` table —
   signature only, no body. Do not re-parse the file with tree-sitter.
4. Include as a `type_context` entry.
5. **One level deep only.** Do not recurse into the fields of resolved types.
6. **Monorepo types only.** Types from `node_modules` (external) are not resolved.
7. **Simple type references only.** Generic parameters (`Promise<T>`) are resolved
   for their type argument (`T`) if it is a named monorepo type. Union members
   (`string | LoginRequest`) are resolved individually.
8. **Line limit:** if a resolved type declaration exceeds 50 lines, truncate to the
   first 50 lines and set `truncated: true` on the entry. This prevents a large
   generated interface from bloating the response.

This saves the agent a predictable second tool call when it needs to understand a
function's contract in full.

**When used:** "What does this function accept and return, and what shape are those
types?" Replaces opening the file plus following imports to type definitions.

---

### `mast_callers`

Call sites of a named symbol, partitioned into **verified** and **potential** sets.
The split is fundamental to the tool's contract — see §10.3 for why.

**Input:**
```json
{
  "symbol": "handleLogin",
  "file_path": "api/services/auth/src/handler.ts",
  "transitive": false,
  "include_potential": true
}
```

- `transitive: true` returns callers of callers via recursive CTE on `POTENTIAL_CALL`
  edges (the verified set only — the recursion does not traverse `potential_matches`).
  Default is direct callers only.
- `include_potential: false` skips the `identifier_fts` query entirely. Useful when
  the agent wants only edges the resolver could statically link, accepting that the
  result is incomplete. Default is `true`.

**Output:** `CallersResponse`
```json
{
  "verified_callers": [
    {
      "file_path": "api/server/src/routes/auth.ts",
      "line": 28,
      "caller_symbol": "registerAuthRoutes",
      "context": "  return handleLogin(request, reply)",
      "resolution": "import"
    },
    {
      "file_path": "api/services/auth/src/middleware.ts",
      "line": 64,
      "caller_symbol": "AuthMiddleware.authenticate",
      "context": "    await this.handler.handleLogin(req, reply)",
      "resolution": "field_type"
    }
  ],
  "potential_matches": [
    {
      "file_path": "api/services/admin/src/audit-log.ts",
      "line": 142,
      "context": "  // TODO: emit event when handleLogin is called",
      "reason": "identifier_match_no_resolved_edge"
    }
  ],
  "summary": {
    "verified_count": 2,
    "potential_count": 1,
    "transitive": false,
    "checker_classified_non_call_site": 0,
    "checker_classified_different_declaration": 0
  }
}
```

`summary.potential_truncated` is omitted above because this query's `identifier_fts`
fetch came back under the 50-entry cap. When it doesn't — e.g. the `isUndefined`
query that motivated F10, which had 71 real matches — the fetch is capped at 50 and
`summary` instead carries:
```json
{
  "potential_count": 50,
  "potential_truncated": 71
}
```
`potential_count` (50, capped) and `potential_truncated` (71, real) diverging is the
signal: the potential set is known-incomplete, not merely large.

**The two sets have different meanings.** Tools and prompts must treat them
differently:

- **`verified_callers`** — a call site the graph statically linked to the queried
  symbol. The `resolution` field names how: nine values come from the local heuristic
  resolver (§10.3) — `import` (a call of a top-level named import), `same_file` (call
  site and definition in the same file), `field_type` (`this.x.m()` where `x` is a
  class field with a type annotation, or one set from `new Foo()`), `parameter_type` (a method call on a parameter
  property or annotated parameter), `new_expression` (a method call on a local bound
  by `const x = new Foo()`), `this_method` (`this.m()`, on the class or the class it
  extends), `super_method` (`super.m()`), `construction` (`new Foo()` itself) and
  `static_method` (`Foo.make()` on a class) — and one, `checker`, comes
  from the opt-in `mast index --checker` pass (§10.3.2): a call site the heuristic left
  as `potential` that `ts.TypeChecker.getSymbolAtLocation` resolved to the queried
  declaration. All ten are high confidence; safe to act on.

- **`potential_matches`** — `identifier_fts` matched the symbol name exactly inside a
  chunk, but neither the heuristic resolver nor (if it has run) the checker pass could
  statically link it. These are *candidates that require human or agent review* before
  any refactor proceeds. Common causes: factory patterns, DI container lookups,
  inferred types, dynamic dispatch, comments and string literals containing the
  identifier. The `reason` field is informational; v1 always returns
  `identifier_match_no_resolved_edge`. **A qualified `"Class.method"` query (§9's
  documented convention) now actually matches** (F5, schema 1.3.0): `identifier_fts`
  rows carry qualified compounds (see §6.3's DDL comment), so this set typically
  includes the declaration chunk itself plus any call site the resolver linked to a
  receiver type but whose edge was later dropped by file-scoped resolution (e.g. an
  unresolvable import) — before F5 this set was confidently empty for essentially
  every method query (58% of symbols in the eval corpus), independent of whether a
  real caller existed. **A chunk a direct verified caller is in is not listed** (D156):
  the chunk that starts on the caller's declaration line, and a later piece of the same
  symbol that holds the call line. For a file's
  top-level code it is the chunk that holds the call line (R-15). The chunk of a class is listed when the call is in
  one of its methods, and a transitive caller leaves nothing out.

**`summary.checker_classified_non_call_site` / `checker_classified_different_declaration`**
count candidates the checker pass classified away — not a real call site (comment,
string, type position) or a same-name collision resolving to a different declaration
— that would otherwise still be sitting in `potential_matches` as unresolved review
noise. Both are `0` when `mast index --checker` has never run against this index; a
nonzero value is direct evidence the pass ran and is doing its job (§10.3.2).

**`summary.potential_truncated`** (F10, Stage 3) carries the real, uncapped
`identifier_fts` match count — present only when that fetch (capped at 50 entries)
came back full and the true count exceeds it. It is a **raw fetch** signal, computed
BEFORE the verified-overlap exclusion and checker-verdict filtering that produce
`potential_matches`/`potential_count` — so `potential_matches` can still be smaller
than 50 even when `potential_truncated` is present; that's filtering (already visible
via `checker_classified_*` above), not truncation. See the Confidence signals (C1)
table (§9.0) for the full contract.

**Why partition rather than merge?** Mixing the two sets would force the agent to
treat every result as low-confidence, defeating the value of the verified set. Mixing
also means a single false-positive in the FTS hits can derail a refactor. The split
preserves "I know this is a caller" as a distinct, actionable category.

**Agent prompt guidance.** The implement-task prompt (§12) MUST instruct the agent:
"`verified_callers` are the impact set you can rely on. `potential_matches` are
mandatory review sites — open each one and confirm whether it is a real caller before
shipping a refactor."

**When used:** understanding impact before modifying a function. Sourced from
`graph.db` `edges` table (verified) + `identifier_fts` (potential). When
`transitive: true`, only the verified set recurses.

---

### `mast_dependencies`

Import graph for a file — what it imports and from where.

**Input:**
```json
{
  "file_path": "api/services/auth/src/handler.ts"
}
```

**Output:** `DependencyResult`
```json
{
  "file_path": "api/services/auth/src/handler.ts",
  "imports": [
    {
      "module": "@kluser-kinetic-01/shared",
      "symbols": ["UserId", "SessionToken"],
      "is_external": true
    },
    {
      "module": "../repository",
      "symbols": ["AuthRepository"],
      "is_external": false,
      "resolved_path": "api/services/auth/src/repository.ts"
    }
  ]
}
```

**When used:** understanding what a file pulls in before modifying it. Sourced from
`graph.db` `imports` table.

---

### `mast_implementors`

Concrete classes that implement a given interface.

**Input:**
```json
{
  "interface_name": "AuthRepository",
  "limit": 50
}
```

`limit` is optional (default 50, max 500). A widely-implemented interface exceeds it
easily — `INodeType` in n8n has 625 implementors — and the response then carries
`results_truncated` with the real total (D043).

**Output:** array of `ImplementorResult`
```json
[
  {
    "class_name": "PostgresAuthRepository",
    "file_path": "api/services/auth/src/postgres-repository.ts",
    "line": 8,
    "methods": ["findByEmail", "createSession", "invalidateSession"]
  }
]
```

**When used:** finding the concrete implementation to follow as a pattern or extend.
Sourced from `graph.db` `edges` where `edge_type = 'IMPLEMENTS'`.

---

### `mast_rename_impact`

Composed refactor checklist for renaming a symbol. One call packages what an
agent would otherwise stitch together from `mast_callers` + manual barrel-file
inspection: every section reuses an existing query capability — no new
resolution logic.

**Input:**
```json
{
  "symbol": "createPolicyGroup",
  "file_path": "api/services/policy/src/service.ts | null"
}
```

`file_path` disambiguates duplicate names, with the same semantics as
`mast_signature`. Methods are addressed by qualified name
(`ClassName.methodName`), exactly as `mast_callers` accepts them.

**Output:** `RenameImpactResponse`
```json
{
  "symbol": "createPolicyGroup",
  "declaration_sites": [
    { "file_path": "api/services/policy/src/service.ts", "line": 42, "kind": "function", "is_exported": true }
  ],
  "verified_callers": [
    { "file_path": "api/routes/policy.ts", "line": 18, "caller_symbol": "registerPolicyRoutes", "context": "const group = await createPolicyGroup(input);", "resolution": "import" }
  ],
  "potential_matches": [
    { "file_path": "api/services/policy/src/service.ts", "line": 42, "context": "createPolicyGroup", "reason": "identifier_match_no_resolved_edge" }
  ],
  "barrel_exports": [
    { "file_path": "api/services/policy/index.ts", "line": 1, "exported_as": "createPolicyGroup", "via": "named" },
    { "file_path": "api/index.ts", "line": null, "exported_as": "createPolicyGroup", "via": "star" }
  ],
  "summary": {
    "declaration_count": 1,
    "verified_count": 1,
    "potential_count": 1,
    "barrel_count": 2,
    "checklist": "1 verified call site(s) to update, 1 review-required identifier match(es), 2 barrel export(s) to update.",
    "checker_classified_non_call_site": 0,
    "checker_classified_different_declaration": 0
  }
}
```

`summary.potential_truncated` is omitted above for the same reason as in
`mast_callers` (this query's `identifier_fts` fetch came back under the cap) — see
§9 `mast_callers`' `potential_truncated` example for what it looks like when present.

Section sources and semantics:

- `declaration_sites` — the `symbols` table (multiple entries when the name is
  ambiguous and no `file_path` was given). Impact below is computed against the
  first match, same convention as `mast_callers`; the full list keeps an
  ambiguous rename visible, and `other_declarations` says how many callers each
  of the others has (§9.0).
- `verified_callers` — direct `POTENTIAL_CALL` edges, identical to
  `mast_callers`' verified set. **Direct callers only** — a rename edits call
  sites, and every call site is a direct caller; there is no `transitive`
  option (deliberate v1 scope).
- `potential_matches` — `identifier_fts` hits not covered by a verified edge,
  identical to `mast_callers`' potential set (shared implementation, including
  checker-verdict filtering when `mast index --checker` has run, §10.3.2). These
  are **mandatory review sites**: the graph could not prove them, so the agent
  must check each before declaring the rename complete. The declaration chunk
  itself typically appears here — correctly, since it must be edited.
  `summary.checker_classified_non_call_site`/`checker_classified_different_declaration`
  carry the same meaning as in `mast_callers`, as does `summary.potential_truncated`
  (F10) — the real, uncapped `identifier_fts` match count, present only when the
  capped fetch came back full; a raw-fetch signal, not a `potential_matches` size
  guarantee (§9 `mast_callers`'s `potential_truncated` paragraph has the full
  precision note).
- `barrel_exports` — files that re-export the symbol: `via: "named"` rows come
  from `RE_EXPORTS` edges (the export statement names the symbol —
  `exported_as` carries the alias — and must be edited); `via: "star"` rows
  come from a recursive walk of `re_export_files` (`export *` statements need
  no edit, but every downstream consumer reaches the symbol through them, so
  they are surfaced for awareness; `line` is null — star rows are file-level).

**When used:** before renaming any exported symbol — replaces the
callers-then-grep-then-barrel-hunt sequence with one call, and again after the
rename (the checklist should come back empty for the old name).

---

### `mast_outline`

The headings of a Markdown file, or the Markdown files of a directory, without
their text (M4, narrowed after spike s03 — `adr/proposals/doc-search-quality/`).

**Input:**
```json
{ "paths": ["docs/guide.md", "docs/tasks"], "limit": 50 }
```

**Output:** `{ outline, errors?, files_truncated?, _stats }`. `outline` is plain
text, not objects, because s03's saving depends on an outline staying small
(median 509 characters on grizzly's files):

```
docs/guide.md | 9 lines | 75 chars
fm: title=Guide status=active
1-9 75c # Guide
3-6 35c   ## Install
5-6 16c     ### macOS
```

- A file gives a header with its line and character counts, its front matter as
  flat `key=value` (a list as `[a,b]`, a value over 60 characters cut and marked
  `…`), and every ATX heading at every level as `<start>-<end> <chars>c`, where the
  range and size cover the heading's subsections.
- A directory gives one line per `.md` file under it, in path order:
  `<path> | <title> | status=… epic=… depends_on=…` (title from front matter, else
  the first `#` heading). The files are those `walkProject` returns, so a directory
  outline leaves out exactly what the index leaves out. `limit` caps the lines
  (default 50); `files_truncated` then carries the real count. A directory with no
  walked `.md` file under it, whether it holds none or the walk leaves it out, is
  reported in `errors` rather than as an empty outline (D241); its files are still
  outlined when named one by one.
- Headings are found by the scan the doc chunker uses (`scanMarkdown`, §10.1):
  fences, front matter, a byte-order mark and CRLF are handled identically.
- The file is read from disk on each call, so the answer is current whatever the
  index state; the tool does not consult the index and is not refused over another
  schema version. That holds for a server. Through the CLI, `mast query mast_outline`
  opens the state directory first and stops with `no index found` when there is none
  (D241).
- A path outside the project root (by `..` or through a symlink), a missing path,
  or a file that is not `.md` is reported in `errors` with the path it named; the
  other paths are still answered.

**When used:** before reading a Markdown file of about 6,000 characters or more
whole. Replaying grizzly's single whole-file reads (s03), outline + one section
was no larger in 66 of 73 reads of files that size, and larger in 10 of 16 reads
of files under 3,000 characters, which is why the description names the
threshold. The replay assumes one median section was needed after the outline;
which parts sessions actually used was not observable.

---

### `mast_section`

The text of parts of Markdown files, several per call.

**Input:**
```json
{ "sections": [
  { "file_path": "docs/guide.md", "heading": "Notes > macOS" },
  { "file_path": "docs/guide.md", "start_line": 3, "end_line": 4 }
] }
```

**Output:** `{ sections, errors?, _stats }`. Each part, in request order, is a
`<path>:<start>-<end> <chars>c  <file > ancestors > heading>` line followed by its
lines verbatim.

- `heading` names a heading by its own text, optionally preceded by its nearest
  ancestors (`>`-separated; leading `#`s ignored). The part is the heading with its
  subsections. When the name matches more than one heading the part is not
  returned: `errors` carries the candidates as `<start>-<end> <heading path>`.
- `start_line` and `end_line` return exactly those lines (an `end_line` past the
  file stops at its end), labelled with the section the first line is in. s03
  found that only 89 of 655 recorded range reads lined up with a section, so a
  heading-only tool would have returned 1.7x what sessions read (median).
- A part gives either `heading` or both line fields; anything else, a missing
  heading, `end_line` before `start_line`, or `start_line` past the end is
  reported in `errors` with the request echoed, and the other parts are returned.
- A heading whose own text contains `>` cannot be named, since `>` separates the
  path; ask for it by line range from the outline.
- Same path rules and the same read-from-disk behaviour as `mast_outline`.

---

### `mast_reindex`

Synchronous incremental reindex. Does not return until the index reflects the current
state of the filesystem.

**Input:**
```json
{
  "full": false
}
```

`full: true` forces a complete reindex regardless of mtimes.

**Output:** `ReindexResult`
```json
{
  "files_indexed": 3,
  "files_skipped": 139,
  "chunks_added": 24,
  "chunks_removed": 18,
  "parse_errors": 0,
  "write_errors": 0,
  "checker_edges_removed": 0,
  "checker_verdicts_removed": 0,
  "duration_ms": 380
}
```

`checker_edges_removed` and `checker_verdicts_removed` are what `mast index --checker` had
stored and this run removed: a run that writes or deletes any file removes all of them
(§10.3.2). Both are `0` when the pass never ran. A nonzero count beside fewer verified
callers means the pass's results are gone, not that the code stopped calling.

`chunk_count` is counted by a full index. An incremental run adds what it wrote to the stored
count and takes off what it removed, so two runs at once can leave the stored number slightly
off; `mast_status` and `mast status` count the table each time.

`parse_errors > 0` means one or more files were skipped due to tree-sitter parse failures. `write_errors > 0` means a file parsed successfully but its chunk/graph/FTS write failed — a distinct failure mode from a parse error (a chunk-store write failure must never be conflated with an unparseable file). The agent should call `mast_status` for details, or check the mast server log for the specific file paths.

**When used:** immediately after the agent writes or edits files, before querying for
symbols it just created. Called explicitly by the agent — not automatic.

---

### `mast_status`

Index health snapshot.

**Input:** none

**Output:** `StatusResult`
```json
{
  "state_dir": "/workspace/.kluster/.mast",
  "schema_version": "1.8.0",
  "last_indexed": "2026-05-13T14:22:00Z",
  "indexed_files": 142,
  "chunk_count": 1840,
  "stale_files": 0,
  "stale_breakdown": { "changed": 0, "unindexed": 0, "deleted": 0 },
  "stale_paths": { "changed": [], "unindexed": [], "deleted": [] },
  "parse_errors": 0,
  "write_errors": 0,
  "pending_edge_repairs": 0,
  "index_fresh": true,
  "freshness_cause": null,
  "seed_commit": "abc1234",
  "writer": null
}
```

`writer` names the server that writes the index in the background, from
`<state dir>/writer.json` (ADR 021): `pid`, `started_at`, `mast_version`,
`schema_version`, and `is_this_server`, which is true when the answering server is
that process. `runs_this_version` is reported beside it and answers a different
question: whether that holder runs the same `mast_version` as the answering server. A
writer that is another process is ordinary and expected; a writer that is another
*build* is the case worth acting on, and nothing on disk shows it — `schema_version`
is the same for both. Either field alone is ambiguous, which is why both are there. It is `null` when no server holds the writer lease, whatever
`writer.json` says: a writer that is killed leaves the file behind. Only one server per state
directory holds the writer lease; every other server answers reads and waits for it. A
server that does not watch (`--no-watch`, a worktree) holds it only for its startup reindex,
and after that neither holds it nor waits for it, so its own `writer` is usually `null`.
`writer` is absent from `mast status` (the CLI), which reports the index only.

`project_root` is the checkout the answer is about: the one `root` named, or the server's own.
`watch_mode` is `watch` while this server watches it, `lazy` where each question compares the files
first, and `null` for neither (another server may watch, or this is a one-shot `mast query`).

`watched_paths` is the number of OS watches this server's file watch holds — one for the
whole project on the current backend — or `null` when the server answering holds no watch: a
`--no-watch` server, a worktree, one whose watcher has stopped, or a one-shot `mast query`,
which never has one. It is `null` and never `0`: zero would read as a watch holding nothing.
The field exists for D158: on 2026-10-09 six servers of 0.4.0 held 94,528 of this machine's
122,880 file handles between them, one per watched path, and every process on the machine
stopped being able to open files; nothing readable would have shown it. The watch is one
subscription now (ADR 023), so the number is `1` while a watch exists and `0` once it has
closed — it says that this server is watching, not how large the project is, which is
`indexed_files`. On Linux the OS still holds one inotify watch per directory beneath the
subscription, which this cannot count without a walk. It is this process's watch, not the
machine's, so several servers on one repository each report their own.

`schema_version` is `CURRENT_SCHEMA_VERSION` **as compiled into the running
binary**, not the value stored in `index.json`. `index_schema_version` is the value
stored in `index.json`, or `null` when there is no stamp or it cannot be read.
After a normal startup the two are identical, because §7.4 Step 2 rebuilds an index
of an older version and refuses a newer one. They differ when another mast has
restamped the state directory a running server holds open: an older mast's
`mast index` or `mast_reindex`, or a newer one's. The startup step cannot catch
that, because it only runs at startup. Until 2026-10-08 only the binary's value was
reported, so the difference could not be seen from the response (D138). See
`adr/proposals/measurement-harness/PLAN-EXCERPT.md` § "D8 result" for the incident
that motivated the first field.

`index_mast_version` is the `mast_version` `index.json` says wrote the index, or
`null` when the stamp does not say: no stamp, an unreadable one, or one written
before the field existed. It is reported beside `index_schema_version` because
neither subsumes the other. Two builds of one schema are interchangeable as far as
the schema version is concerned, and one of them can be wrong: a server running old
code at the current schema wrote this index for three days in 2026-10-07, losing
`import` edges the whole time, while every version comparison in the tree agreed
with itself (D080, S-2 in `docs/defects/SHAPES.md`). `mast_status`'s `writer` object
answers the same question for a writer that is still running, and this field is what
remains after it exits; `writer.mast_version` is the holder's build, and
`runs_this_version` beside `is_this_server` says whether that build is the one
answering.

`parse_errors` is the count of files skipped during the last index run due to tree-sitter
parse failures; `write_errors` is the count skipped due to a chunk/graph/FTS write
failure after a successful parse (see `mast_reindex`, above — the two are never
conflated). Non-zero in either indicates files the agent should investigate.
`seed_commit` is present only when the state directory was bootstrapped from a
Docker-baked seed (§13.8) and reports the git revision the seed was built from.

**Freshness diagnostics.** `freshness_cause` names which of `stale_files`'
categories the count is actually made of, and `null` when the index is fully
fresh. `index_fresh` is `true` only when `stale_files === 0`,
`pending_edge_repairs === 0`, the index has been run at least once, and
`index.json` names this binary's schema version.

`pending_edge_repairs` counts indexed files whose edges are waiting to be
resolved again after another file changed (§10.3.1, "An incremental run
resolves importers again"). It is not part of `stale_files`: those files'
content is indexed and current, and only answers drawn from edges are affected.

| value | meaning |
|---|---|
| `"root_mismatch"` | The index disagrees with this tree in both directions more than it agrees in either: more files here are unknown to it than known (`unindexed > walked - unindexed`), **and** it lists more absent files than known ones (`deleted > walked - unindexed`). It was built for a different project root, so reindexing will not move the numbers — the path argument or `--state-dir` is wrong. Both halves are required: the first alone would flag a mass deletion, the second alone a never-indexed project. |
| `"phase1_stale"` | Indexed files whose content changed since — chunk line coordinates lag disk, corrected by JIT re-parse on read by the five re-parsing tools (§9.0), flagged `stale` by the other two, or fixed for all of them by `mast_reindex`. |
| `"unindexed_files"` | Files on disk this index has never seen. |
| `"deleted_files"` | Files the index still lists that are gone from disk. |
| `"edge_repair_pending"` | `stale_files` is 0 and `pending_edge_repairs` is not: a background run stopped at its time budget. `mast_reindex` or `mast index --incremental` finishes the work. |
| `"index_version"` | `index_schema_version` is not `schema_version`. Decided before the counts and whatever they say. The read tools refuse such an index (§9.0). `mast_reindex` or `mast index` rebuilds an older one; a newer one needs a newer mast. |
| `"stamp_unreadable"` | `index.json` is there and is not a stamp, so the version that built the index is not known. The read tools still answer. `mast_reindex` or `mast index` rebuilds it. |

The `"unindexed_files"` **cause** here and `mast_search`'s `unindexed_files`
**count** (§9.0) name the same population — files on disk this index has never
seen — and are deliberately spelled the same. They differ in shape and in
freshness: `mast_status` reports a cause label chosen from a measurement taken
during that call, while `mast_search` reports an integer from the serve
process's TTL-cached probe, which may be up to one TTL old. When the two
disagree, `mast_status` is the newer measurement.

`index_version` and `stamp_unreadable` are decided from the stamp, before any
count. Of the rest, `root_mismatch` is tested first and is the only compound condition; the other
three are ordered by what the caller should do about them, `phase1_stale` first
because it is the one JIT re-parse corrects silently on read. The exact split
always travels beside the cause in `stale_breakdown`, so a caller never has to
infer the composition from the chosen label.

Until 2026-09-01 this field was `"phase1_stale"` for **any** non-zero count,
including counts containing no changed file at all (`docs/defects/LEDGER.md`
D049); it is now decided from counted categories rather than from the total.

`stale_files` counts three things, not one: files whose content changed since they
were indexed (or whose row another schema version wrote, §7.4), files on disk that are **not in the index at all**, and files the index
still lists that are gone from disk. `stale_breakdown` reports that split as
`{changed, unindexed, deleted}` — the total alone was documented as a union here
and published as a scalar by both surfaces, so a caller who had read this
paragraph still could not act on the distinction it draws (D049). It is computed by `indexer/freshness.ts`
`measureFreshness`, which `mast status` and `mast_status` both call — one producer,
because they answer one question. It reads the manifest and the `files.mtime` stamps
and takes the union: only the manifest can see a file that was never indexed, and only
the stamps can see a manifest entry with no row, or an edit that landed mid-run (the
manifest is stamped from a finalise-time re-stat; the row carries the pre-parse stamp).

**A file that fails to parse or write is not recorded in the manifest**, so the next
run retries it, and an incremental run's work set includes any walked file with no
`files` row — otherwise a hole left by an older build would be reported stale forever
with no run willing to fix it.

`stale_paths` names the files behind each `stale_breakdown` count: project-relative
paths, sorted, at most 20 per category. A category whose count is larger than its list
was cut at that cap. Both surfaces publish it from the same measurement as the counts.

**An incremental run acts on every file these surfaces count as changed.** Its work set
is the manifest diff, plus any walked file with no `files` row, plus any walked file
whose `files` row is stamped older than the file on disk. And when the §7.1 stability
skip passes over a re-parsed file whose content is identical, it still advances that
row's stamp. Until 2026-10-06 neither held: the skip left the row at its old stamp while
the manifest took the new one, so status reported the file changed and no incremental
run would queue it (`docs/defects/LEDGER.md` D072).

**When used:** diagnostic — agent checks this when search returns unexpected
results, or before a long agentic workflow to confirm the index is current.

---

### `mast_efficiency`

Rolling per-session and global token-savings telemetry. Designed to be called by the
agent periodically so it can self-correct when its tool usage is inefficient (e.g.,
falling back to full-file `Read` instead of `mast_search`).

**Input:**
```json
{
  "scope": "session | global",
  "since_minutes": 60
}
```

- `scope: "session"` aggregates only this `mast serve` session's calls. `scope: "global"`
  aggregates the persistent metrics table on the shared volume (see §14).
- `since_minutes` bounds the window for either scope. Without it every recorded call counts and
  `window_started_at` is the time of the first (D394).

**Output:** `EfficiencyResult`
```json
{
  "scope": "session",
  "window_started_at": "2026-05-13T14:00:00Z",
  "tokens_returned": 18420,
  "tokens_full_file_upper_bound": 142880,
  "efficiency_ratio": 0.871,
  "calls_total": 47,
  "calls_by_tool": {
    "mast_search": 18,
    "mast_signature": 12,
    "mast_exports": 9,
    "mast_callers": 5,
    "mast_project_skeleton": 3
  },
  "tokenizer": "@anthropic-ai/tokenizer (claude-2 era, approximate for current models)",
  "counterfactual": "Saved vs. full file Read (upper bound — overstates savings against a smart agent that would have used Grep)"
}
```

The `tokenizer` field carries the honest label from §14.5 verbatim — token
counts are approximate for current models, and consumers should treat the
savings *ratio*, not the absolute counts, as the robust number.

`efficiency_ratio` is `1 - (tokens_returned / tokens_full_file_upper_bound)`. Higher
is better; 0.871 means 87.1% fewer tokens than the "naive `Read` every result file"
counterfactual.

**Honest framing.** The counterfactual is explicitly labelled as an upper bound. An
agent using `Grep -A 10 -B 10` instead of `Read` would have used fewer tokens than
the counterfactual but more than MAST — the real savings sit between zero and the
reported ratio. The label exists so this number can survive a "is MAST worth it?"
review without being challenged as cherry-picked. See §14 for the methodology and
the SQLite metrics table schema.

**When used:** the agent calls this once per task (typically near the end) to see
whether its tool usage was efficient. The implement-task prompt (§12) instructs:
"If `efficiency_ratio < 0.30`, you are reading more than you should — prefer
`mast_search` over `Read` for the next task." This gives the agent an in-loop
feedback signal without humans needing to inspect logs.

---

## 10. AST Extraction

mast uses **tree-sitter** with `tree-sitter-typescript` for all AST operations.
tree-sitter is chosen over the TypeScript Compiler API for speed (C library, no
tsc overhead) and extensibility to other languages via grammar plugins. Each parsed tree is
copied once into plain JavaScript objects, which is what the extractors read: a read of a
tree-sitter node is a call into the C library, and those were most of what extraction cost.

### 10.1 Chunking Strategy

Chunks are **declaration-first**: each chunk maps to exactly one top-level AST
declaration. Line-based splitting is a fallback, not the primary strategy.

| Node type | `chunk_type` | `symbol_name` | `parent_symbol` | `is_exported` |
|---|---|---|---|---|
| `function_declaration` | `function` | function name | `null` | has `export` modifier |
| `arrow_function` → `const` | `function` | variable name | `null` | has `export` modifier |
| `function_expression`, `generator_function` → `const` (D144) | `function` | variable name | `null` | has `export` modifier |
| `class_declaration` | `class_shell` (synthesized) | class name | `null` | has `export` modifier |
| `method_definition` (inside class) | `method` | `ClassName.methodName` | class name | inherits from class **and** non-`private` |
| `abstract_method_signature`, `method_signature` (inside class) | `method` | `ClassName.methodName` | class name | as above. A method with no body: `abstract m(): T;` or `m?(): T;`. An overload beside its implementation is not a symbol of its own (D107) |
| `interface_declaration` | `interface` | interface name | `null` | has `export` modifier |
| `method_signature` (inside a top-level interface) | `method` | `InterfaceName.methodName` | interface name | inherits from the interface. Overloads are one symbol, and so are a getter and a setter (`get size(): number;`). Not stored when a class of the interface's name in the file has a method of the name (static or not, a getter, a setter), or an earlier declaration of the interface has it. A property with a function type (`put: () => void`) is a field, not a method |
| `type_alias_declaration` | `type` | type name | `null` | has `export` modifier |
| `export_statement` wrapping any above | inherits inner | inherits inner | inherits inner | `true` |
| `ambient_declaration` wrapping any above (`declare class`, `declare interface`, `declare type`, `declare const`), with or without `export` | inherits inner | inherits inner | inherits inner | as the inner declaration would be without `declare` (D109) |
| `function_signature` under `ambient_declaration` (`declare function f(): T;`) | `function` | function name | `null` | has `export` modifier. The first signature of a name is the symbol; a later overload is a `block`. Without `declare`, a `function_signature` is an overload of a function with a body and is a `block` |
| `ambient_declaration` wrapping `declare module`, `declare global` or `declare namespace` | `block` | `null` | `null` | `false`. What the block declares gets no symbol |
| Everything else at top level | `block` | `null` | `null` | `false` |

**Class decomposition: shell + methods.** A `class_declaration` node does NOT
become one chunk. The chunker emits:

1. **One `class_shell` chunk** whose `content` is the synthesized class outline:
   the class declaration line, all member signatures (methods, properties, getters,
   setters, constructors) with their leading TSDoc, but **no method bodies**. This
   is the "outline" view used for orientation and for `mast_signature` calls that
   target the class itself rather than a specific member.

2. **N `method` chunks**, one per `method_definition` (and `constructor`, getter,
   setter) inside the class body. Each method chunk has:
   - `symbol_name` qualified as `ClassName.methodName` (e.g. `AuthService.validateSession`,
     `AuthService.constructor`).
   - `parent_symbol` set to the enclosing class name (unqualified).
   - `is_exported` = class's `is_exported` **AND** method is not `private`. (Methods
     marked `protected` or with no accessibility modifier are treated as exported when
     the class is exported. This mirrors how callers from outside the class can reach
     them; `private` members are intentionally hidden from `only_exported: true`
     queries.)
   - Its own `content`, the full method source (signature + body).
   - A `PARENT_OF` edge from the class's `symbols` row to the method's `symbols` row
     in `graph.db` (see §6.3).

3. **A `body_hash` for the class_shell** computed over the sorted concatenation of
   member signatures + member TSDoc (see §7.1 stability hash rule). This ensures
   the shell content is rewritten when methods are renamed, added, or removed — but
   **not** when method bodies change.

**Why this matters.** A 400-line service class becomes one ~30-line outline chunk
plus ~12 small method chunks (~30 lines each). `mast_search "validate session"`
returns the matching `method` chunk (~30 lines) instead of the whole class (400
lines). For class-heavy codebases the token savings move from "marginal" to
"material." Chunk count for a class-heavy 5K-file repo grows from ~6K to ~20–30K;
SQLite (chunks table + FTS5) handles this fine at sub-100MB index size.

**An interface stays one chunk, and each of its methods is a chunk as well.** The
`interface` chunk holds the whole declaration, as before. Each `method_signature` of
a top-level interface is also a `method` chunk of that one member, named
`InterfaceName.methodName`, so that a call on a receiver typed as the interface has a
row to point at (§10.3.1). The interface is the parent of its methods (`PARENT_OF`),
and the row of each declaration of it lists that declaration's properties in
`symbols.fields`, as a class's row does. A method's chunk is the member and the
comment above it, with no `context_lines` around it: the lines around a member are
other members. In `mast_search`, a method that ranks below its interface is folded
into the interface's hit (`methods_matched`), as a class's method is into the
shell's. The interface is never dropped for a method that ranks above it, as a
shell is: its chunk is the only one with its properties. An interface nested in a
namespace or a function has no chunk of its own, and its methods have none either.
**Type aliases are NOT decomposed**: `type T = { m(): void }` is one chunk and `m`
has no row.

**Anonymous default exports** (`export default function () {}`, `export default {}`,
`export default defineConfig({})`, `export = {}`; D360): `symbol_name` is the
filename without extension (`handler` for `handler.ts`), or `default` when that
holds a dot or is a name the file already declares or imports. A function or a
class has a row in `symbols` too, flagged `is_default_export`, so callers that
import it link to it, and a class's methods are `handler.run`. Any other value is
a `block` chunk with no row; the calls inside it have its name as their caller.

**Several names in one statement** (D361). In `export const a = 1, b = 2` the
statement's chunk carries `a`. `b` has a chunk of its own when it is exported or is
a function, and so does each name a destructuring pattern binds.

**Named default exports** (2026-10-09, D148). `export default function main`,
`export default class K` and `export default name;` flag the row of the
declaration (`symbols.is_default_export`); `is_exported` is unchanged by the
last form. The name `default`, in `export { default as x } from` and
`import { default as x }`, is looked up by that flag and not by name. An
`export *` does not pass a default export on. A default export that is an
expression other than a function or a class has no flagged row and gets no edge. `import x from` is stored as
`import { default as x }` and placed the same way (D130).

**Re-export aliases** (`export { foo as bar } from './x'`): the extractor
records `bar` as an exported **marker symbol** (kind `export`, no hashes) in
the barrel's `symbols` rows plus a `RE_EXPORTS` edge from the marker to `foo`'s
declaration; `export * from './x'` becomes a `re_export_files` row instead
(file-level — stars name no symbols). `export * as ns from './x'` becomes
nothing: it exports the one name `ns`, a namespace, and no name behind it
(D096), so a call written `ns.fn()` gets no edge. Marker rows exist to anchor the edge for
`mast_rename_impact`'s barrel checklist and are **excluded from symbol lookups**
(`querySymbolByName` filters kind `export`, and `module` below), so `mast_signature`/`mast_callers`
keep resolving to the real declaration rather than the barrel. Import
specifiers are resolved with the same §13.7 resolver used for `import`
statements.

**Top-level rows (R-15).** A call written outside every declaration that has a row (a
statement, the value of a constant that holds no function, a namespace block, a default
export that is an expression) runs as the file loads. When a file has such a call that may
be linked, the file gets one `symbols` row of kind `module`, named `<top level>`, on line 0,
and those calls are stored from it. The row is a caller and nothing else: it is not
exported, has no chunk, and is excluded from symbol lookups. `mast_callers` and
`mast_rename_impact` show it as `caller_symbol: "<top level>"` with the file and the line of
the call. An edge is one per caller and callee, so a file that calls one function many times
at its top level has one verified caller, at the first of the calls, and the chunks of the
others stay in `potential_matches`. A file gets no such row when a parse error may have left the body
of a function at the top level: an error at the top level itself, a missing brace, or an error that holds
a brace without its partner. An error that stays inside one body does not count (D340): the grammar
reads some valid code as one, such as an object type before a template.

**A named import that is then exported (2026-10-07, D108).**
`import { Foo as F } from './x'; export { F as Bar };` is recorded as
`export { Foo as Bar } from './x'` is: a marker `Bar` and a `RE_EXPORTS` edge to
`Foo`'s declaration, placed by the import's module. A default or namespace
import that is then exported is not followed.

**Implementation note — local aliases.** For a *local* alias
(`export { foo as bar }`, no `from`), the chunker does not use the
`RE_EXPORTS`-edge path above. It instead emits an extra chunk for `bar` that
mirrors `foo`'s declaration (own `chunk_id`, marked exported), and
`extractSignatures` emits a matching `bar` signature entry. This makes `bar`
discoverable (`mast_exports`/`mast_search`) and resolvable (`mast_signature`)
without a chain walk — same observable result, simpler mechanism. The aliased
local name (`foo`) is NOT itself marked exported, since the export name is `bar`.

The row `bar` is a name and not a second declaration (2026-10-09, D124). The
alias is recorded in `reexport_aliases`, and an import of `bar` is placed on
`foo`: the lookup of an imported name goes from the row `bar` to the row of the
recorded name on the same line (`declarationBehindLocalAlias`), whether `bar`
was found in the file itself, behind a marker or behind an `export *`. No edge
is stored to or from the row `bar`. `mast_callers bar` answers with `foo`'s
callers.

**Two-pass walk for `is_exported`:**

TypeScript allows declarations to be exported separately from their definition:

```typescript
function internalHandle() { ... }
export { internalHandle as handleLogin };
export * from './other-module';
```

A single-pass walk that only checks for the `export` modifier on declarations would
mark `internalHandle` as not exported, which is wrong. The chunker uses a two-pass
walk:

- **Pass 1:** map all top-level symbol names to their declaration nodes and initial
  `is_exported` state (based on `export` modifier presence).
- **Pass 2:** walk all `export_clause` nodes (`export { ... }`) and
  `export_all_clause` nodes (`export * from ...`). For each named re-export, find
  the symbol in the Pass 1 map and set `is_exported = true`. For `export *`, mark the
  source module path for resolution — the graph populator will follow the edge.

**Split rule:** if a declaration spans more than `chunk_split_threshold` lines
(default: 100), split into overlapping sub-chunks with 10-line overlap. The first
sub-chunk always includes the full declaration header so signature extraction is
always possible from sub-chunk 0.

Most functions will not trigger this split — the default of 100 lines comfortably
covers ordinary function and method bodies. The threshold exists for edge cases
(large generated files, data-heavy switch statements) where a single chunk would
otherwise be too large to be a useful, self-contained search result.

**Markdown documents (`chunk_type: "doc"`).** `.md` files are chunked by ATX
heading, not by AST — one chunk per heading of level ≤ `markdown_heading_depth`
(default 2: one chunk per `##` section). Doc chunks get
`chunk_fts` rows like any other chunk, but **no graph presence**: no `symbols`
rows, no `imports`, no `edges`, and no `identifier_fts` rows (that index feeds
`mast_callers` potential_matches, where a doc that merely *mentions* a symbol
name is noise, not a call site).

Rules:

- `symbol_name` is the heading path — the file name, every ancestor heading,
  and the section's own heading joined with `" > "`, e.g.
  `MAST_SPEC.md > Technical Specification > 7. Index Lifecycle`. Skipped
  heading levels are omitted from the path.
- Headings deeper than `markdown_heading_depth` fold into their enclosing
  section's content.
- Content before the first boundary heading becomes a preamble chunk whose
  `symbol_name` is the file name alone. A file with no headings is one
  preamble chunk.
- A heading line is CommonMark's ATX heading: at most three spaces of indent, one
  to six `#`, then a space, a tab or the end of the line (D230). So a heading may
  be indented — `  ## Required Changes` starts a section — a bare `##` is a
  heading with no text, and a `#` followed by anything else, a no-break space
  included, is not a heading. Four spaces make indented code. Of the four, only
  the indent occurs: 26 lines in 16 files of 5,505 across nine corpora, all of
  them backstage changelogs, measured 2026-10-15. A `#` line inside an HTML
  comment is read as a heading: no HTML block is modelled, and none of the 5,505
  files had one. The check's reading of a file states the same departure as its
  own, and reads it the CommonMark way under `--strict`.
- `#` lines inside fenced code blocks (``` or ~~~) are not headings. Setext
  headings (`===`/`---` underlines) are not recognised. Spike s55 of
  `adr/proposals/checker-widening/` counted 11 underlines in 4 of 4,488 files
  across six roots, 2 of them not meant as headings, so supporting them would
  trade 9 headings for 2 wrong ones.
- A fence is 3+ backticks or tildes after at most three spaces; a backtick
  fence whose info string holds a backtick is not one (` ```inline``` ` is code
  text). It closes as CommonMark has it: on a fence of the same character, at
  least as long as the opener, with nothing after it (D216). One departure:
  an opener with no such closer anywhere below it is read as plain text, where
  CommonMark runs it to the end of the document and every later heading is
  lost. The departure is narrow — a single bare closer further down still
  closes it, as in CommonMark.
- A fence may open on the line of a list item, after its markers (`- ```sh`,
  D380). It closes on a fence indented at most three spaces past the item's text,
  or where a line indented less than that text ends the item.
- Leading front matter — `---` on line 1 through the next `---` — holds no
  headings (D215). It stays in the preamble chunk's content. With no closing
  `---`, line 1 is an ordinary line. A document that opens with a `---` rule
  and has another later loses the headings between them, as Jekyll reads it
  too; no such document was found among 1,469 that open with `---` (spike s51
  of `adr/proposals/checker-widening/`). `...` does not close front matter,
  and `+++` TOML front matter is not recognised; s55 found neither in 4,488
  files.
- A leading byte-order mark is dropped (D217), and CRLF line endings read the
  same as LF.
- `is_exported` is always `false` — `only_exported: true` searches exclude
  docs by construction. `parent_symbol` is always `null`; `language` is
  `markdown`.
- The split rule above applies to oversized sections (same window, overlap,
  and sub-chunk ID scheme as declarations).
- No `context_lines` expansion: sections are self-delimiting, and expansion
  would duplicate neighbouring sections' text into every chunk.
- Doc chunks carry no stability hashes, so the incremental "unchanged file"
  fast path conservatively rewrites a markdown file whose mtime changed
  (same treatment as files containing `block` chunks).

### 10.2 Signature Extraction

For `mast_signature` and the signature field in `mast_exports`:

1. Locate the declaration node by symbol name via tree-sitter query.
2. Extract node text up to (not including) the `statement_block` child (`{ ... }` body).
3. For interfaces and type aliases: the full declaration is the signature — no body
   exists to strip. For a method of an interface (`Store.get`): the member without its
   closing `;` or `,`; of overloads, the first.
4. Walk backwards from the declaration's start byte to find the immediately preceding
   `comment` node. Accept `/** ... */` (TSDoc) or `// ...` (line comment). Include
   as `doc`.

### 10.3 Knowledge Graph Population

After Phase 1 chunking, mast populates `graph.db` for each indexed file:

- **`imports`**: parse each `import_statement`. Extract module specifier and named
  imports. Resolve relative paths against `project_root` for local modules. The
  resolved imports double as the input to the **local type environment** (see
  §10.3.1) used by the `POTENTIAL_CALL` resolver.
- **`symbols` rows**: insert a row for each top-level declaration AND each
  `method_definition` inside a class. Method symbols carry qualified names
  (`ClassName.methodName`) and a `PARENT_OF` edge from the class symbol — see §10.1
  class decomposition.
- **`POTENTIAL_CALL` edges**: within function and method bodies, find `call_expression`
  nodes. Run the local heuristic resolver (§10.3.1) against the receiver to identify
  the callee symbol. Only insert an edge when the resolver returns a single known
  indexed symbol; skip external library calls and unresolved receivers (those are
  surfaced as `potential_matches` in `mast_callers` via `identifier_fts`, not as
  edges).
- **`IMPLEMENTS` / `EXTENDS` edges**: from `class_declaration` nodes with
  `implements_clause` or `extends_clause`, resolve the named type and insert the edge.
  An interface gets one `EXTENDS` edge for each interface it extends, in the order written.
- **`MADE_OF` edges**: from a `type_alias_declaration`, one for each type it names, in the
  order written (see "A receiver typed as a type alias" in §10.3.1).
- **`identifier_fts` rows**: extract every identifier token in the chunk (function
  names, method names, type names, variable references) via tree-sitter `identifier`
  node enumeration. Deduplicate per chunk. Insert one row per chunk with
  whitespace-joined identifiers — this is what `mast_callers`'s `potential_matches`
  query hits. **F5 (schema 1.3.0):** after the bare-token bag, append QUALIFIED
  compound strings (`"Class.method"`) — a method chunk's own qualified name, plus
  the resolved `Type.method` string for every call site the local type environment
  (§10.3.1) linked to a receiver type, appended to the CALLING chunk's row. This is
  what makes the phrase-quoted `"Class.method"` query `mast_callers`/
  `mast_rename_impact` issue (§9) actually hit a row: identifier_fts' `unicode61`
  tokenizer treats `.` as a separator, so the literal compound string tokenizes into
  two ADJACENT tokens, matching the phrase directly. The bare bag alone essentially
  never has that adjacency for a method name. A receiver the resolver could not
  statically link (§10.3.1's "does NOT catch" list) contributes no compound.

All inserts for a file are wrapped in a single transaction. On incremental reindex,
existing rows for the file are deleted before reinsertion (delete-and-replace, not
upsert), which keeps the graph consistent with renames and deletions.

### 10.3.1 Local Type Environment (POTENTIAL_CALL Resolver)

The `POTENTIAL_CALL` edge type is named for what it actually is: a name-resolved
reference whose receiver was statically linkable to a known symbol. There is no full
TypeScript type-checker in mast; the resolver is a deliberately scoped set of
heuristics that catches the high-frequency cases without bringing `tsserver` into
the indexer.

**What the resolver catches (will produce a `POTENTIAL_CALL` edge):**

1. **Top-level named imports.** `import { handleLogin } from './handler'; handleLogin(req, reply)`
   → resolves `handleLogin` via the `imports` table to a known symbol.
2. **Class field types** (annotated). `private userRepo: UserRepository` followed
   somewhere in the class body by `this.userRepo.findByEmail(email)` → resolves
   `findByEmail` to `UserRepository.findByEmail`. The field's type annotation must
   be a named type the resolver can find via `imports` or same-file `symbols`.
3. **Constructor parameter properties.** `constructor(private readonly users: UserRepository)`
   creates an implicit field; `this.users.create(input)` resolves the same way as (2).
4. **Annotated parameters in any function/method.** `function foo(repo: UserRepository) { repo.findById(id) }`
   → resolves `findById` to `UserRepository.findById`.
5. **`new` expressions.** `const repo = new UserRepository(); repo.findById(id)` →
   the resolver tracks `repo`'s inferred type as `UserRepository` for the rest of the
   block (or until shadowed) and resolves the chained call.
6. **Same-file function calls.** A function calling another function in the same file
   resolves directly via the local `symbols` table.
7. **`this.m()`.** To `m` on the enclosing class, and, when the class does not declare
   `m`, to `m` on the nearest class above it that does, however many `extends` steps up
   (see "A member the receiver's class does not declare" below for where the walk stops).
8. **`super.m()`.** To `m` on the class named in the `extends` clause, or the nearest
   class above that one that declares it.
9. **Construction.** `new UserRepository()` → the class's `constructor` when it declares
   one, the class otherwise.
10. **Static calls.** `UserRepository.create()` where `UserRepository` is a name the file
    imports or declares → the symbol `UserRepository.create`, if the declaring file has it.
11. **Calls through a namespace import.** `import * as dom from './dom'; dom.append()` →
    `append` as `./dom` exports it, as `import { append } from './dom'; append()` is
    (stored with `resolution` `import`), and `new dom.Widget()` as `new Widget()` is
    (`construction`). A member read after the name is a name the module exports, and the
    call is on it (R-24): `dom.Widget.create()` is `Widget.create` of that module (a
    static method), `new dom.Widget().build()` and `const w = new dom.Widget();
    w.build()` are `Widget.build`, and `dom.holder.tool.run()` is the chain from the
    constant `holder` the module exports (`resolution` `static_method`, placed by the
    namespace's module). A first member that is called or awaited is the module's
    function, and a chain from what it returns is not read. A local or a parameter
    called `dom` is not the namespace, and there is then no edge by this rule.
12. **Calls through a namespace another file exports.** `import { dom } from './index';
    dom.append()`, where `index` has `export * as dom from './dom'` or `import * as dom
    from './dom'; export { dom }` (under that name or another) → `append` as `./dom`
    exports it. Read from the import row of `index` that records the export
    (`imports.exported_as`) and from nothing else, and only when the import names the
    file that holds that row. Stored with `resolution` `static_method`: the calling file
    reads the same as a call of a static method on an imported class.


In every case the callee's file is found from the calling file's own evidence: a named or
namespace import, followed through re-exporting index files to the declaration, or a
declaration in the same file. A call is read wherever it sits in the declaration: nested functions,
object-literal methods, parameter defaults and class field initializers included.

A decorator written as a call is a call. `@Service()` on a class is a call from the class
to `Service`, placed by the rules above like any bare call, and so is `@Column()` on a
field, which has no symbol of its own. On a method or an accessor, or on one of its
parameters, it is a call from that member: `@Get('/users') list()` is `Users.list >
Get`, and `constructor(@Inject(TOKEN) db)` is `Users.constructor > Inject`. A call in the
decorator's arguments has the same caller. `this` there is not the instance, so
`@Check(() => this.m())` gives no edge to the class's `m`. Only top-level classes are
read, as for every other call.

A class declared inside a body (`function f() { class Impl { m() { helper(); } } }`), or a
class expression there, has no symbol of its own: a call in it is a call from the declaration
around it, as one in a nested function is, and the compiler gives it that caller. Inside it
`this` and `super` are the class's own, so a call on either gives no edge, nor does one on a
constant set from them. Two such classes of one name in a file do not meet: neither is stored,
and a name the class declares hides the import or symbol of that name (`mast_search` and
`mast_exports` list neither the class nor its members).

A name declared inside the declaration is that declaration and not the import or
top-level symbol of the same name: a parameter, a `const`, `let` or `var` (destructured or
not), a loop variable, a caught value, a function or class declared inside (D101, D104).
A call of it, a `new` of it, or a static-looking call on it stores no edge, unless the
scope gives it a type the rules above read (`const r = new Repo()`, `r: Repo`).

Which declaration a receiver is read by is decided per block, as the language decides it:
`r.find()` is read by the declaration of `r` in the smallest block, loop, `catch` or
nested function around the call (a `var` counts for the whole function that declares it).
When that is `const r = new Repo()` the call is `Repo.find`; when it is anything else,
there is no edge, whatever a parameter or another block of the function calls `r` (D116).
A bare name is read the same way (D117): `run()` is the import or top-level symbol `run`
unless a declaration of `run` is in sight of the call, so a call written outside the block
that declares the name keeps its edge. The class in `const r = new Repo()` is `Repo` as
that `new` reads it: when a local or a parameter in sight has the name, `r` has no class
(D123). The order of statements inside one block is not looked at.

**What the resolver does NOT catch (will NOT produce a `POTENTIAL_CALL` edge — but
the identifier match still lands in `identifier_fts` and surfaces as
`potential_matches`):**

- **A decorator with no parentheses.** `@Injectable` is applied but is not written as a
  call, and no edge is stored for it. The class it is on, or in, is a potential match: the
  names of its decorators are among the class's identifiers (D395). Nor is one stored for a decorator that is a constant
  holding a function (`export const Get = RouteFactory('get')`): a top-level constant
  that is not a function has no symbol. When a type of the same name is declared beside
  the constant, the edge goes to the type's row, as for any call of such a name (see
  "A lookup by name" below). `@(expr)` is not read either. `@orm.Entity()` through
  `import * as orm` is read, by rule 11.
- **Through a namespace, anything but a call or `new` of one of its names.**
  `dom.Widget.create()` (a member of something the namespace holds), a parameter
  annotated `w: dom.Widget` followed by `w.render()`, and `new dom.Widget()` when
  `dom` is a namespace another file exports. Such a namespace is read by rule 12 only
  where the import names the file that exports it: one that reaches the importer through
  a further `export *` or `export { dom } from` is not followed, and nor is one exported
  as `export default`, `export =` or `export import`. Nor is an `export * as ns from`
  followed by import attributes (`with { ... }`), which the grammar does not parse, or
  `export { type as ns }` where the namespace import is itself called `type`
  (adr/proposals/checker-widening, "A namespace another file exports").
- **Factory return types without annotation.** `const repo = makeRepository(); repo.findById(id)`
  where `makeRepository` declares no return type — `repo`'s type is inferred and the
  resolver does not run inference. A constant set from a chain of members that each
  declare a type, or from a call of a function that declares what it returns, is caught
  (see "A call on a local constant" and "A call on what a function returns" below).
- **DI container lookups.** `container.get(UserRepository).findById(id)` — the
  generic erases at the resolver level.
- **Chained calls on a function with no declared return type.**
  `getUserService().findById(id)` where `getUserService` does not say what it returns.
- **A call of a property or a parameter whose annotation is a function type.**
  `this.toUri(x).toString()` with `toUri: (x: string) => URI`, as a field, a constructor
  parameter property or a property of an interface. The same call through a method declared
  `toUri(x: string): URI` is caught. On vscode this shape covers 11 of the 663 lacking
  `URI.toString` / `URI.with` pairs (s67).
- **Dynamic dispatch.** `repos[name].findById(id)`.
- **Re-exported types not yet resolved through the `re_export_files` chain at edge
  time.** Resolution can be deferred: edges are inserted on a second pass after all
  symbols are populated (see "Two-pass edge insertion" below).
- **Generic type parameters.** `class Repo<T> { find(id: ID): T }` — the resolver
  treats `T` as opaque.
- **An inherited member whose chain of classes is not all stored.** A call of a member
  the receiver's class inherits is caught by following stored `EXTENDS` edges (see "A
  member the receiver's class does not declare" below). It is not caught when a class on
  the way extends one outside the index, one named by a namespace import, or an
  expression (`extends mixin(Base)`). `new Sub()`
  where `Sub` inherits its constructor goes to `Sub`, not to the constructor inherited.
- **A receiver annotated with a union whose members declare the method each for
  itself, tested before the call.** `function f(repo: UserRepository | AdminRepository)
  { if (repo.kind === 'admin') return; repo.find() }` where each class has its own `find`:
  the compiler may know which one runs, and nothing here does. With no test before the
  call there is an edge to each, marked as one of that many, and a union whose members
  inherit the method from one declaration has an edge like any other (see "A receiver
  declared with a union" below). `UserRepository | undefined` is read as `UserRepository`.
- **A member of a type alias that a part with no row declares, or that comes after a part
  that was not read.** `type Ctx = { log(): void } & Base` has no row for `log`, and
  `type Ctx = Pick<A, 'x'> & Base` is not looked through (see "A receiver typed as a type
  alias" below).
- **An element of a typed value, and a chain with an untyped member in it.**
  `repos[0].find()`, and `this.makeRepo().find()` where `makeRepo` declares no return
  type. A chain of fields and calls each declared with one type is caught (see "A call
  through a chain of members" below).
- **Namespace imports.** `import * as lib from './lib'; lib.Repo.create()`. A default
  import is tracked since 2026-10-09 (D130): `import Repo from './repo'` is stored as an
  import of `default` under the name `Repo`, and is placed on the declaration `./repo`
  exports as its default when that is a named function, class or interface. A default
  export that is an expression, an unnamed function or class, or itself an import, gives
  no edge.
  A type written `ns.T`, with `ns` from `import * as ns`, is read since 0.5.0 (L2, s59) in
  the annotation of a parameter, a field or a variable, and in `extends` and `implements`:
  it is placed as `T` imported from the namespace's module, through re-exports as a name
  imported by name is. Not read: `ns` from `export * as ns`, a namespace whose module is not
  indexed or is shadowed, and a local `const e: ns.T`. A call reached only through a parent
  placed this way stores no edge when its receiver is tested (`x.hasModel()`) or queried
  before the call, because the compiler may have narrowed it; the same receiver reached
  through a parent imported by name keeps its edge, which is the known narrowing class.
- **A dynamic import that is not destructured where it is awaited.** `const { Agent } =
  await import('./agents'); new Agent()` is caught: in sight of that declaration `Agent` is the
  name `./agents` exports, whatever the file imports statically under the same name, and
  the file has an import row for `./agents`. Not caught: `const lib = await
  import('./agents'); new lib.Agent()`, `import('./agents').then(...)`, a specifier that
  is not a string literal. The destructured name is a declaration of its block like any
  other, so it is read from a nested function and beside another block that declares the
  name (D117). n8n `packages/cli` had lost 19 right edges to such locals (7 when locals
  began to hide, 12 with D106); binding them per function stored 61 edges there, and
  reading them per block 17 more, all agreeing with the compiler.

The union, element and default-or-namespace cases were each run on a scratch
project on 2026-10-07 and stored no edge. What
the list covers, and what it misses, is measured against the TypeScript checker in
`adr/proposals/graph-reference/spikes/RESULTS.md`.

**F5 honesty note on "still lands in `identifier_fts`" above.** That claim was
historically true only for BARE identifier tokens (e.g. `findById`), which
`mast_callers`/`mast_rename_impact` never actually query — they query the
QUALIFIED `"Class.method"` form (§9), which (pre-F5) essentially never phrase-
matched anything, silently emptying `potential_matches` for methods regardless
of this list. Post-F5, the distinction that matters is whether
`LocalTypeEnvironment.resolveCall` (the SAME resolution `POTENTIAL_CALL`
edges use) succeeded, not whether the edge survived to `graph.db`:
  - **Re-exported types not yet resolved through the `re_export_files` chain**
    — extraction still resolves the receiver's type name and emits the
    qualified compound; only the DB-layer edge is dropped. This case IS now
    healed: the mention surfaces in `potential_matches`.
  - **Factory return types, DI container lookups, chained calls without
    intermediate binding, dynamic dispatch, generic type parameters** — the
    receiver is unresolvable at EXTRACTION time (`resolveCall` itself returns
    null), so no qualified compound is ever produced. These remain a genuine
    coverage gap for qualified queries specifically — closing it (if ever) is
    the opt-in `mast index --checker` pass's (§10.3.2) territory, not this
    fix's; F5 deliberately does not attempt to guess a qualified name for an
    unresolvable receiver. Since D397 the answer says how many such calls there are,
    in `unlinked_calls`, and still attributes none of them.

**Coverage characterisation.** Measured against the TypeScript checker on 2026-10-07,
counting pairs of caller and callee where both are declarations mast indexes: 751 of 769
on this repository and 907 of 1,057 on n8n `packages/core`, with no edge on a
declaration other than the checker's in either (`RESULTS.md`, as above). Two corpora;
a codebase built on a DI container or on factories without annotations will be lower,
and by how much is not measured. The
intentional design choice is: when in doubt, do NOT produce a `POTENTIAL_CALL` edge,
and rely on `identifier_fts` + the `mast_callers` `potential_matches` set to catch
the rest. False negatives in the verified set are acceptable; false positives would
poison the contract.

**Two-pass edge insertion.** Because cross-file references depend on all symbols
being in the table first, edge insertion runs as a second pass after Phase 1's
symbol-population pass completes for the entire indexed file set. This means a full
reindex has the ordering: walk all files → insert all chunks + symbols → re-walk
all files → insert all edges. On incremental reindex, only the affected files are
re-walked in pass two, but all of `graph.db`'s `symbols` table is queryable so cross-
file references resolve correctly.

**Method calls on `super` and `this` without receiver.** `this.foo()` resolves to
the enclosing class's `foo` method via the qualified `symbols` row. `super.foo()`
resolves to `foo` on the class named in the `extends` clause, found through the
file's imports or declarations as any receiver type is. Implemented as ordinary
receiver bindings (F4, Stage 3): `emitClassEdges` seeds `this` → the enclosing
class name and, only when an `extends` clause names a parent, `super` → that
parent's name, riding the same `LocalTypeEnvironment` receiver-binding path
`field_type` etc. use — no parallel resolution mechanism. The resulting
`resolution` values are `this_method` and `super_method` respectively (see the
`edges` table comment above and §9.0's confidence-signals table); a class with
no `extends` clause never produces a `super_method` edge — an unresolvable
`super.foo()` call falls through to the `identifier_fts` potential set instead
of guessing. `this.foo()` inside a nested non-arrow function/method/generator
body is NOT the class instance and is excluded before it ever reaches the
resolver — arrow functions inherit the enclosing `this` and are not excluded. A
`this` a constant captured at the declaration is read there, so
`const that = this` keeps reaching the class across such a function; see "A call
on a local constant" (R-20).

**A member the receiver's class does not declare.** When a call is written on a
class (`this.foo()`, `super.foo()`, `repo.foo()` with `repo` typed by a field,
a parameter or `new`, and the static `X.foo()`) and that class has no `foo`,
the stored `EXTENDS` edges are followed upward from it and the edge goes to
`foo` on the nearest class that declares it. The `resolution` is the one the
call would have had (`this_method`, `parameter_type`, and so on). The walk
ends with no edge at a class that has no stored `EXTENDS` edge and at a class
it has already passed. Where a row has several parents they are taken in the
order they are written, each with everything above it before the next, and the
first that declares the member has the edge. A parent with no row ends the
walk for good, wherever above the receiver it is: a class that extends one
from a package, one named by a namespace import or an expression
(`extends mixin(Base)`), since the member may be declared there. Such a parent
is stored as an `UNPLACED_PARENT` edge from the row to itself, in the parent's
place among the row's parent edges. `EXTENDS` edges are therefore written before
any call is resolved (`insertGraphEdges`), so the result does not depend on
the order files were walked in.

**A receiver typed as an interface.** The same rules apply, with the interface in
the class's place. `store.get()` with `store: Store` goes to `Store.get`, the method
of the interface, because that is what the call is written against; which class
runs is not known from the call, and `mast_implementors Store` lists the candidates.
A call on a receiver typed as the class goes to the class's method, as before, so
`mast_callers MemoryStore.get` does not list the calls made through `Store`: ask for
`Store.get` as well. When the interface does not declare the method, its `EXTENDS`
edges are followed as a class's is. An interface that extends two
(`interface File extends Readable, Closable`) is read parent by parent in the order
written, which is the declaration the compiler names when both declare the member.
The walk stops with no edge at an interface that declares the name as a property, in
any of its declarations in the file (D168), and at a parent written after one that
has no row: `interface File extends Outside, Closable` with `Outside` from a package
gets no edge for `file.close()`, since `Outside` may declare `close` first. Before
2026-10-10 the walk went on to `Closable` as if `Outside` were not written (D174).

**A receiver typed as a type alias.** `type Ctx = Base & Extra` stores a `MADE_OF`
edge from `Ctx` to `Base` and to `Extra`, in that order, and the walk above follows
them as it follows `EXTENDS`: `this.shared()` with `this: Ctx` goes to `Base.shared`
when `Base` declares it and to `Extra.shared` when only `Extra` does. For an
intersection the compiler has the call at every part that declares the member, so
where two do, the second pair is lacking. An alias is read only for a receiver
declared with it (a field, a parameter, a `this` parameter) or reached from an
interface or another alias. `X.m()`, `super.m()` and a class's `extends X` name the
value `X`, which a file may declare beside `type X`, so none of them is read through
an alias. The parts of an alias are read like this:

- a type name is a part; an alias of an alias is followed row by row;
- an intersection is its members in order, and parentheses are read through;
- `Readonly<X>`, `Required<X>`, `Partial<X>` and the other wrappers that keep a
  type's members are read as `X`;
- an object type (`{ log(): void }`) declares the names of its property and method
  signatures. They are kept on the alias's row as its fields, so a call of one gets
  no edge and is not looked for in a later part; an index signature declares nothing.
  What a property signature says the member is, is stored on the alias's row as an
  interface's is (`type Ctx = Base & { helpers: A & B }`: `ctx.helpers.m()` is read
  through `Ctx.helpers`), for an object type that is the alias, or a part of its
  intersection, in parentheses or not. The alias is asked before its parts, so a
  property it writes out is read as written there when a part declares it too; the
  compiler has the property as both types, and resolves a method both declare to the
  part written first, so the edge is to a declaration the compiler lists and not
  always to the one it resolves. A name two object types of the alias declare stores
  nothing. What a method signature returns is not stored: a part written before may
  declare the method too, and a call is then that part's. An object type inside a
  union stores nothing, and neither does one reached through `ns.T`;
- the library's `Record<K, V>` declares nothing;
- `ns.T` is read when `ns` is a namespace declared in the same file and `T` is an
  object type there.

Anything else is a part that was not read: a union inside an intersection, a mapped type, a
conditional type, `Pick` and `Omit` (which leave members out), a type parameter of
the alias, a function type, and a name with no row. The parts written before it are
kept, and a member none of them declares gets no edge: the alias's row lists `*`
among its fields to say a part is unread, and a part with no row is an
`UNPLACED_PARENT` edge as above. A local alias in a function body is not read (the name is not the
file's).

**A receiver declared with a union.** `this: Exec | Load`, a parameter or a field
annotated so, and `type Ctx = Exec | Load` behind any of them. A value of the union is
any one of its members, so the call has an edge like any other only when every member
leads to the same declaration of the method: `this.getNode()` goes to `Base.getNode` when
`Exec` and `Load` both inherit it from `Base`. When one of them has no such method, or
cannot be placed (a type from a package, an object type, a type parameter), there is no
edge. On n8n 791 of the 805 union receivers whose members all declare the method are of
the first kind; on vscode 65 of 423 (adr/proposals/checker-widening, s23), so this rule is
most of the answer on one and little of it on the other.

**Several declarations.** When the members lead to N > 1 declarations (two that declare
the method each for itself), the call runs one of them and which is not known. It has an
edge to each, and each of those rows has `one_of = N`. Such an edge is not a verified
caller: `mast_callers` and `mast_rename_impact` leave it out of `verified_callers`, do
not walk through it for `transitive`, and list the call in `potential_matches` with
`reason: "one_of_several_targets"` and `one_of`. When the same function also calls the
same declaration by a rule that names it alone, the row is that call's and `one_of` is
null, in whichever order the two are written; of two calls that each run one of several,
the row carries the smaller count. The checker pass does not change a row that has
`one_of`, and the tools go on listing the call as one of several after it (D197).

There is no edge at all when the receiver is tested or assigned to before the call,
because the compiler may then know it to be fewer of the members, and an edge to one it
has ruled out would be wrong. What counts is read from the syntax, and only in what is
written before the call: in the function the call is written in, in each function
around that one, and in the file outside any function. A test in a function written
beside the call's, or inside one that the call is not in, is not read. With `R` the
receiver as written (`x`, `this`, `this.f`, `x.f`):

- `R instanceof …`, `typeof R`, `… in R`, each also for something read from `R`
  (`R.p`, `R[0]`, `R!`, `R.p()`);
- `R`, something read from it, or a call that is given either, in the condition of an
  `if`, `while`, `do`, `for`, `switch`, `case` or `?:`, or on the left of `&&`, `||`
  or `??`;
- `R` or something read from it on either side of `===`, `!==`, `==` or `!=`, wherever
  the comparison is written (`const isExec = R.kind === 'exec'`);
- a constant set to something read from `R` (`const k = R.kind`), or taken out of `R`
  by a pattern (`const { kind } = R`);
- a call that is given `R` itself (`assertExec(R)`, `const ok = isExec(R)`): the
  function may assert the type, and the extractor does not read its declaration;
- an assignment to `R`, compound ones included.

A test that only asks whether `R` is there is not one: `if (R)`, `!R`, `R && …`,
`R === undefined`, `R == null`. That cannot tell one object member of a union from
another. Neither is calling a method of `R` as a statement, setting a constant to what
a method of `R` returns, or giving a property of `R` to a call.

The rule errs towards calling a receiver tested: it does not ask whether the call is
inside the branch the test guards. It began as rule C2 of
adr/proposals/checker-widening s23, which caught each of the 59 call sites on vscode
where the compiler names fewer declarations than the union gives, and was widened after
a review of the first build stored eleven wrong edges with forms C2 does not read (D198).
A method of `R` that asserts `this is X`, called as a statement (`R.assertExec();
R.own()`), is not read as a test, and the compiler does not narrow a union receiver by
it either (run on TypeScript 5.9.3). No form is known that the rule misses; it is a list
of forms and not a proof. The measured results are in
`adr/proposals/checker-widening/PROPOSAL.md`, "Step 2, several edges for one call: built".

A union behind a name is opened only for a call written on the receiver: the alias's
members are each walked as below, one that is itself such a union is opened in turn, and
an alias of one name (`type Mine = Ctx`, `type C = Ctx & { extra(): void }` for a method
the object type does not name) is read through to it. A union reached in the middle of a
chain (`a.b.m()` where `b` is declared with one), a union of class sides
(`typeof A | typeof B`) and an alias of an intersection of two names still end with no
edge unless every member leads to one declaration.

For a union written in the annotation the extractor writes one call record for each
name, each carrying the union in `oneOf`, and the writer stores the edge when all of
them are placed on one row. A union behind an alias is stored as `ONE_OF` edges from
the alias to each member, when every member is one name; `null` and `undefined` are
left out, and `type M = X | undefined` is made of `X`. The walk for a member takes the
members of a `ONE_OF` row together and ends with no edge unless all agree (the rule
above for several declarations is the writer's, applied after this walk has found
nothing). Where every member leads to one declaration, a guard
that narrows the receiver to some of the members does not change the answer. A guard that narrows it to a subclass which is not
in the union and declares the method again does (`if (x instanceof Sub) x.m()`), and the
edge is then to the declared type's method, as it is for a receiver declared with one
class. In an annotation that is an intersection, a union among the members is passed
over like a member that names no class: `(Exec | Load) & Extra` is read as `Extra`.

**A call through a chain of members.** `a.b.m()`, `this.ctx.repo.find()`,
`new Holder().tool.run()`, `Registry.shared.get()`, `this.makeRepo().find()`,
`(await this.connect()).query()`. What the chain starts at (a name,
`this`, a `new X()`) is placed by the rule that reads it with no chain. Each member
after it is read by what its declaration says it is, which is stored when the
declaring file is indexed (`member_types`): a field or an interface's property
annotated with one type, a field with no annotation set from `new X()`, a constructor
parameter property, a getter by its return type, and a method by its return type,
stored as what calling it gives and apart from what reading it gives. `X | undefined`
is `X`, as for a receiver. A type written inside the library's `Promise<…>` is stored
as that type and marked: it is what the member gives once awaited. A type written
`this` is stored as such, and is the type the member was read on, which may be below
the one that declares it; a static member stores none. A method declared more than
once (overloads, in a class or an interface) is read by its signatures and stores a
type only when all of them say the same one; `m`, `'m'` and `['m']` are one method.
No method of a body stores a return type when the file declares another class or
interface of the owner's name, which may declare the method again, or when the body
has a method under a computed name that is not a string written out. An intersection
is read for a member's type only when its first part names a class: `T & X` and
`this & X` store nothing (D184). Each part after the first that is one type with a row
is stored too, in the order written (`helpers: A & B & C` stores three rows), up to the
first part that is not: an object type, a union, a type parameter, a name with no row,
and the library's `Pick<…>` and `Omit<…>`, which leave members out. An intersection in
parentheses is its parts (`A & (B & C)` is three). One whose first part is `Pick<…>` or
`Omit<…>` stores nothing: a member it leaves out is another part's (D204).
A value read from such a member is every part stored: the next member of the chain, or
the method called, is the first part's that declares it, each part asked with the rows
above it before the next, and a part that declares it as a field ends the walk with no
edge. The compiler has the call at every part that declares the method, so where two
do, the pair of the later one is lacking. A method only a part that was not stored
declares gets no edge. An awaited value of several parts is asked for a `then` on
every part stored (D205). The parts of a type inside `Promise<…>` are not stored: it is
read by its first part, as before 2026-10-12. A member whose type is a union of two,
an array, a type parameter (its constraint is what it is inside the declaration, not
outside it), a type predicate, or a name with no row stores nothing. A class in a JavaScript file stores nothing either: what a
member is there can be said by an assignment to `this.a` or by a JSDoc tag, and
neither is read (D181). `this.f.m()` where the class has no annotation of its own
for `f` is read the same way: `f` is a member of what `this` is, inherited or declared
by the type a `this` parameter names.

The writer starts at the row of the receiver's type and, for each member in turn,
takes the type stored for it on that row, or on the nearest row above that declares
it, by the walk an inherited method is found by. A row that declares the member with
no stored type ends the walk with no edge: it is the nearest declaration, and a type
stored further up is not what the member is. A row declares a member under a quoted
name (`'a'`) as under a plain one (D179). A field with a computed name, and a
namespace of a class's name for its static side (D180), are members nobody can name:
a row that has one ends every walk that reaches it, a walk for a method included. A
method under a quoted or a computed name is listed with the fields in the same way,
its row being named as it is written and not found by the name (D183). In
a JavaScript file a name assigned as `this.a = …` in a class body is a field of the
class. The method is then looked for on the last
row as on any receiver's type. `a?.b`, `a!.b` and `(a.b)` are read as `a.b`.

A step that is a call (`a.b().m()`) takes the type stored for calling the member, and
a step that is not takes the type stored for reading it: a field that is called and a
method that is read end the walk. A type marked as inside a promise is taken only
when the step is awaited (`(await a.b()).m()`, `(await a.ready).m()`); `a.b().m()` on
such a member has no edge. An awaited step whose type is not inside a promise is
read as if it were not awaited, unless the type or a type above it declares a `then`
or has a parent with no row: awaiting such a value gives what its `then` says, and
the walk ends. `await a.b<T>().m()`, which the grammar reads as `(await a.b)<T>().m()`
(D103), is an `await` of the whole expression and of no step; in
`(await a.b<T>().c()).m()` it is on a step the grammar does not say, and the chain is
not read. A computed member (`a[k]`) whose array writes no element type (below), a
call of anything but a member or a function named where it is called
(`a.b()().m()`, `(x ? f : g)().m()`), an `await` of what the chain starts at, a
chain that starts at a namespace import whose first member is called or awaited,
and a receiver declared with a union are not read.

**An element of an array.** `a[i].m()` and `for (const x of xs) x.m()` are calls on
the element an annotation writes for the array: `xs: Foo[]`, `readonly Foo[]`,
`Array<Foo>` and `ReadonlyArray<Foo>` are each an element of `Foo`, on a parameter,
a field, a constructor parameter property, or the array a loop runs over. The
element of a written array is what the compiler names, whatever the index is, and
`noUncheckedIndexedAccess` adds `undefined` to it without changing the call's
target. A union or a nested array element, a primitive, an array whose annotation is
not written (`const xs = this.items; xs[0].m()`), a `for…in` key, and a `var` loop
variable store no edge; the chain may go on from the element as from any receiver
(`holders[0].tool.run()`) (R-27).

Every row the walk read is recorded for the calling file (`chain_reads`), edge or no
edge. An incremental run resolves the file again when the file of one of those rows is
written or deleted, when the member types an owner stores change because its own file
was resolved again, and when a row's parents change. As with a receiver declared with
one class, the edge is to the method of the declared type: a field declared `Base`
that holds a `Sub` at the call has the edge to `Base`'s method.

**A call on a local constant.** `const repo = this.ctx.repo; repo.find()` and
`const { repo } = this.ctx; repo.find()`. A `const` of a function body with no
annotation is what it was set from wherever it is read, so a call on it is read as a
call on that expression, by the rules above: `const t = m.make(); t.run()` as
`m.make().run()`, `const t = await m.later(); t.run()` as `(await m.later()).run()`.
A name an object pattern takes out is the member of that name, read as a field:
`const { a: { b } } = x; b.m()` as `x.a.b.m()`. The expression may be a name, `this`,
a chain as above, `(x)` and `x!`, or another such constant,
four deep at most. A name destructured in the parameter list of the function itself,
from a parameter annotated with one type (`function f({ repo }: Ctx)`), is read the
same way from that type. The extractor writes the call out with the chain it stands
for; nothing more is stored, and the walk is the one above.

A constant set from a cast is the type the cast names: `const x = e as C; x.m()`
stores `C.m`, placed by the same file evidence a written annotation gets
(resolution `cast_type`). The cast is the evidence — the compiler names `C`'s member
whatever `e` was declared as. A cast to a union, to `any` or `unknown`, to a
primitive, or to a name with no declaration stores no edge (R-21).

A `this` written in a constant's expression is the one at the declaration, not the
one at the call: `const that = this; function f() { that.m() }` in a method is the
method's class, whatever `this` is in `f`, and `this.m()` written there is not read
at all. That is what makes `const that = this` work across a function of its own
`this` — an object-literal method or getter, a function expression, a nested
function. A constant declared inside such a function takes that function's `this`,
which says nothing, and stores no edge (R-20).

No edge is stored through a `let` or a `var`, which may hold something else at the
call; through a constant that is annotated, which has the type the annotation says
(`const q: Base = this.sub()`), or that has a JSDoc `@type` before its declaration
or before its value (D188); through a name with a default, a rest, an element of an
array pattern, or a name under a computed or a quoted key; through a value of another
form (a conditional, `a ?? b`, a call of a function); through a destructured
parameter annotated with an intersection (D187); or for `(await t).m()` on such a
name (D185). The name the expression starts at has to be the same declaration where
the call is as where the constant is; `this` is the exception, read where the
declaration is. A block or a callback between the two that declares the name again
ends it with no edge, though the constant holds what it held. A constant narrowed before the call
(`if (t instanceof Sub) t.m()`, `if (editor.hasModel()) editor.getModel()`) has the
edge to the declared type's method, as a parameter does. A constant at the top level
of a file, and one imported, are not read this way.

**A call on what a function returns, and on a constant another file exports.**
`makeRepo().find()`, `(await connect()).query()`, `const repo = makeRepo();
repo.find()`, and `Container.get(X)` where another file has `export const Container =
new ContainerClass()`.

A function at the top level of a file stores the one type its return type names, as a
method does and by the same reading (`member_types`, on the function's row, under the
empty member name): a declaration, a `declare function`, and a constant set to an
arrow function or a function expression when the constant has no annotation of its
own. A function with overloads is read by its signatures and stores a type only when
all say the same one. A call of a function the file imports or declares, written
where a chain starts, is then the first step of the chain (resolution `return_type`):
the name is read as a bare call of it is, so a local, a parameter and a nested
function of that name are not the function. A return type inside `Promise<…>` is
taken only when the call is awaited. Nothing is stored for a function in a JavaScript
file, for a function with no return type written, or for one whose return type is a
union of two, an array, a type parameter, a type predicate or `this`.

An exported `const` stores the one type it is declared with, in `constant_types`
under its file and name, since a constant has no row: the type its annotation names,
or the class of the `new X()` it is set to when it has no annotation. The names
of every file's constants are stored before any type is placed, since a constant a
barrel exports hides a class of the name behind its `export *`, whichever of the
files is stored first (D207). No type is
stored for a `let` or a `var`, for a constant set to anything else (a call, a cast,
an object), for one annotated with a union of two, an array or a promise, for one
exported in a list (`export { x }`), or in a JavaScript file. Each of those is
stored with no type, as is every other name a file exports that has no row (a
destructured name, a namespace, `export * as name`, `export import`): the file
exports the name, and an `export *` does not supply a name the file exports itself.
So no lookup of a name, for a call, an import or a type, goes behind the stars of a
file that has the name here, and none finds it behind stars that reach such a file.
A name the file also exports a declaration under (`export const X` beside `export
type X`) is not stored: the declaration's row is what an importer finds, and a call
on the constant gets no edge. A call written `X.m()`
or `X.a.m()`, where `X` is a name the file imports and the module has no class or
function of that name, is read as a call on the constant: on the instance side of
its type, and from there as any chain. The constant is the one the module's own file
exports; when that file exports nothing of the name, the one behind its `export *`
rows, and only when a single file behind them exports anything of the name. A file
that passes the name on with `export { X } from` is not followed. A constant of the
calling file itself is read where it is declared, by the rules for a local.

**A call that returns what the class it is given constructs.** `Container.get(Repo).find()`
and `const repo = Container.get(Repo); repo.find()`, where the method is declared
`get<T>(type: Constructable<T>): T`.

A method or a top-level function stores the position of one parameter in place of a
type (`member_types.argument`) when all of this is written in its own file: its
return type is one of its own type parameters `T`; that parameter's annotation is a
constructor of `T` and of nothing else, which is `new (…) => T`, the same with
`abstract`, a union of those, or a type alias declared at the top level of the same
file, with one type parameter, that is one of those, applied to `T` (aliases are
read four deep); and `T` is written nowhere else in the parameter list, which is
another parameter's annotation or default value, a `this` parameter, and what the
constructor takes. It is declared one way: a method or function with two signatures
stores no position, and is read by its return type as any other (one form, below, is
read beside other signatures). A `this` parameter
takes no position. No position is stored where the return type is `T[]` or
`Promise<T>`, where `T` is the class's parameter and not the method's, or where the
alias is imported.

A call in a chain carries the bare names written as its arguments, by position:
a name the file imports, by its import (one a function takes from `await import()`
among them), and any other name that is no local and no parameter where it is
written, as one the file may declare. A call that writes
its type arguments (`get<Base>(Repo)`) carries none, since they say what it
returns, and neither does one with a spread among its arguments. When the walk
reaches a member stored with a position, it places the name at that position as a
value in the calling file, and goes on from the instance side of that row when it
is a class. A function, an interface, and a constant, which has no row, give no
edge. The class is kept in `chain_reads` like any other row the walk
passes.

The same position is stored for one more declared form, the one vscode's
`createInstance` has: `f<C extends new (…) => unknown, R extends InstanceType<C>>(ctor:
C, …): R`. The return type is a type parameter `R` that no parameter names and that has
no default; its constraint is `InstanceType<C>`, with `InstanceType` not a name the
file declares or imports; `C` is another type parameter whose constraint is a
constructor type (`abstract` or not); exactly one parameter is annotated `C` and
nothing else, and `C` is written in no other parameter except inside the library's
`ConstructorParameters<…>`, which says what the rest of the call is given.

This form alone is read where the method or function is declared several ways. Every
signature that has the form takes the class at the same position. Every other
signature, before or after, has no parameter at that position and no rest parameter;
or, one of them at most, has a parameter there annotated with one named type, written
bare or with type arguments (`Desc<T>`), or through a namespace the file imports
(`descriptors.SyncDescriptor0<T>`, as vscode's `createInstance` has it). A type written
around the name (`Omit<Desc, 'a'>`, `Partial<Desc>`, `Desc | undefined`, `Desc & X`),
a type parameter, and anything else stores no position (D209, D211).

The named type is then asked, in its own file, whether a class can be given as it. The
record names that type in place of the owner (`TypedMember.unlessGiven`), it is placed
as any type the file names, and the position is stored only when the row is a class or
an interface with a field that a value of it must have and a class does not have of
itself: one not declared with `?`, and not `name`, `length`, `prototype` or another
member of every function. An interface declared more than once in its file needs what
any of the declarations does. An alias is not asked, nor a type with no row, and
methods are not counted. Which instance fields are optional is kept with the field
names (`symbols.fields.optional`) and is part of what a file exports, so the members
of the files that import the type are stored again when a field comes to be optional.

One case is knowingly read wrong: a class that has, or inherits, a static member of
the needed field's name fits the other signature, and the call is still followed to
the class (s44: 0 of 2,987 calls in vscode).

**A call that returns the value it is given.** `this.register(new Emitter()).fire()`
and `const e = this.register(new Emitter()); e.fire()`, where the method is declared
`register<T>(o: T): T`.

A method or a top-level function stores the position of one parameter, marked as
returned as it is (`member_types.argument` with `is_self`), under the conditions of a
parameter that takes a constructor, with the parameter's annotation being `T` and
nothing else: not `T | undefined`, not `T[]`, not a constraint's name. `T` is written
in no other parameter and in no `this` parameter, and the function is declared one
way.

A call in a chain carries, beside the bare names, each argument written `new X(…)`
with `X` a bare name, as the name `X` marked as constructed, read where it is
written as a bare name is. `new ns.X()` is carried as nothing. When the walk reaches
a member stored this way, it places the name at that position as a value in the
calling file and goes on from the instance side of that row when it is a class and
the argument is marked as constructed. A bare name there gives no edge: nothing the
caller's file writes says what the value is. The two kinds of argument are kept
apart both ways: `new X()` given to a parameter that takes a constructor, or one
that takes a constant made for a type, gives no edge either.

An argument written as a call (`this.register(this.inst.createInstance(Tool)).run()`,
`s.add(m.make()).run()`) is carried as the chain a method called on it would be placed
through: the class its receiver is placed at by the file's own rules, the members read
from there, and the call itself as the last of them, with its own arguments read the
same way. When the walk reaches a member that returns that position as it is, it walks
the argument's chain and goes on from the value that leads to; where that chain has a
member with no stored type, there is no edge. The rows read on the way are read by the
calling file, so a change of what the inner call returns places the outer call again.
Every name in it is held to the place the chain is read from, as a constant's are:
it is carried as nothing when a name it reaches is another declaration's there than
where it is written (a constant read from a nested function with a parameter of the
name, D213), when it is awaited, parenthesized or cast, and when it stands in a
field's initializer and starts at anything but `this` (the initializer is in the
class's scope and the call that reads the field is in a method's). A call site reads
at most 64 calls given as arguments, one inside or set from another included; past
that an argument is carried as nothing (D214). A call given where a class or a
constant made for a type is read gives no edge.

**A call that returns what the constant it is given was made for.**
`accessor.get(IStore).read()` and `const store = accessor.get(IStore); store.read()`,
where the method is declared `get<T>(id: ServiceIdentifier<T>): T` and the constant
`const IStore = createDecorator<IStore>('store')`, with
`createDecorator<T>(id: string): ServiceIdentifier<T>`. Three things are stored, each
by the file that writes it, and the walk puts them together.

- *The function that makes the value.* A top-level function with one type parameter
  `T` whose return type is a generic type written with `T` as one whole type argument,
  and with `T` nowhere else in them (`Ref<T>`, `Pair<string, T>`; not `Ref<T[]>`, not
  `Pair<T, T>`), stores the place of that type argument beside its return type
  (`member_types.type_argument`). It is declared one way: with two signatures it stores
  the return type alone.
- *The constant.* A `const` at the top level set to a call of a function by its bare
  name, with one type argument written that is one named type, and with no annotation,
  stores the function's row and the type's (`made_constants`), each placed by the
  constant's own file. A constant with an annotation is what the annotation says and is
  not stored; neither is one set to `ns.make<X>()`, to `await …`, or declared with `let`.
- *The function the value is given to.* A method or a top-level function stores the
  position of one parameter, the generic type it is annotated with and the place of
  `T` among that type's arguments, under the conditions of a parameter that takes a
  constructor: the return type is one of its own type parameters `T`, `T` is written
  in no other parameter, and it is declared one way.

When the walk reaches a member stored this way, it reads the bare name at that
position of the call as a constant: one of the calling file when the file does not
import the name, and otherwise the one the module's file exports, or the one of the
single file behind its `export *` rows that exports anything of the name. A module
whose file exports something else under the name (a value with a row, a re-export by
name, a constant not made this way) gives none, and neither do two files behind the
stars. An interface of the constant's own name in its file is not something else:
the name is then both, and a call is given the value. The walk goes on from the type
the constant was made for when the function that made it is stored as returning the
same generic type, by its row, with its type argument at the same place, and that
type is an interface or a class. Through those the compiler infers `T` from the type
argument whatever the type holds, and whether or not `T` has a default or a
constraint. Through an alias it infers from what the alias stands for, and no alias
is read: `type Token<T> = string | symbol` gives it nothing, so the call returns the
default of `T`, its constraint, or `unknown`; `type Keys<T> = keyof T` gives a type
no row has; and `type Tag<T> = { readonly tag: string }`, through which it does infer
the type argument, is given up with them (D195).

Not read: a constant re-exported by name (`export { ref } from`), or exported in a
list after it is declared; a constant made by a function with two type parameters;
a value given as anything but a bare name; and a parameter that takes the value in
a callback with no annotation (`run((accessor) => accessor.get(IStore).read())`),
whose type is the caller's to say.

An incremental run finds the files to resolve again as for any stored type. The
constant's file is one that holds a reference into the function's file and the
type's (`findFilesWithEdgesInto`); the function's row is among those the walk read
(`chain_reads`); and a constant whose stored function or type changes, appears or
goes has its importers resolved again by its name, as a constant with a stored type
has.

**A call of a constant bound to a method.** `export const isEqual =
extUri.isEqual.bind(extUri)`, called as `isEqual(a, b)` or, through a namespace
import, `resources.isEqual(a, b)`.

A `const` at the top level of a TypeScript file, with no annotation, set to
`X.m.bind(X)` stores the type of `X` and the name `m` (`bound_constants`), exported
or not. `X` is one `const` at the top level of the same file that says the one
type it is as an exported constant does: by its annotation, or by `new C()` with
`C` a bare name when it has none. The type is placed by the constant's own file and
has to be a class, an interface or a type alias when an annotation names it, and a
class when `new C()` does: an interface of the name says nothing of what a value
`C` constructs, which may be a constant set to another class (D206).

A call of a bare name that no function, class or other row answers is then read as
a call of the constant: the file's own when the file does not import the name, and
otherwise the one the module's file exports, or the one of the single file behind
its `export *` rows that exports anything of the name, as a made constant is found.
The edge goes to the method `m` of the stored type or of the nearest type above it
that declares it, as for a call on any value of the type, and a field of the name
on the way gives none. The type's row and each row asked above it are kept in
`chain_reads`.

Not read: `.bind(X, 1)`, which is another function; `.bind(Y)` and `.bind()`;
`X` declared with `let`, imported, a parameter, annotated with a union of two
types (`C | undefined` and `C | null` are read as `C`) or with an intersection,
whatever its parts, or set from `new ns.C()`; `X.a.m.bind(X.a)`; `C.m.bind(C)` on
a class;
`X?.m`, `X['m']`; a constant with an annotation, declared with `let`, set to
`await …`, or exported in a list after it is declared; a name taken out of the
call (`const f = run; f()`); and a JavaScript file. An accessor has a method's row
and is not told apart: `const got = tool.got.bind(tool)` where `got` is a getter
stores an edge from a caller of `got()` to the getter, which ran where the constant
was bound and not at the call. A method declared with a `this` parameter gets its
edge too; the compiler gives the bound constant a signature with no declaration
there, and the scorecard leaves the pair unjudged.

An incremental run finds the files to resolve again as for a made constant: the
constant's file holds a reference into the type's file, the type's row is among
those the caller's walk read, and a constant whose stored type or method changes,
appears or goes has its importers resolved again by its name.

An incremental run resolves the importers of a constant's name again when the type
stored for it changes, appears or goes, whether its file was written or only resolved
again. The names stored here are part of what a file exports, for the repair of an
incremental index, as its declarations are, so their importers are also found when a name appears or
goes, and when a barrel's `export *` rows change which file a name comes from.

Some edges this writes differ from the compiler's. One kind is kept. When the receiver is narrowed to
a subtype that declares the method again (`if (editor.hasModel()) editor.getModel()`
with `hasModel(): this is ActiveEditor`), the compiler's target is the subtype's
method and the edge goes to the method of the declared type. The declared type's
method is the one the subtype's overrides, and the edge is kept
(adr/proposals/checker-widening, "A row for each method of an interface, built").
The others are defects, open. A member that a module augmentation in another file
declares (`declare module './x' { interface X { make(): Other } }`) is not seen, so a
call of it and a chain through it are read by the declarations in `X`'s own file
(D186). `(await x).m()` with no chain is read as `x.m()` even where the type of
`x` has a `then` (D185). And an interface that shares its name with a constant holding a class expression
(`interface E { on(): void }` beside `const E = class { on() {} }`) takes the calls
on an instance of that class, which are the class expression's to the compiler; the
two differ only when the class's instances are not of the interface's type.

**A `this` parameter.** A function may say what its `this` is:
`function run(this: Context)`, or `execute(this: Context)` as a method. `this.m()` in
it, and in an arrow inside it, is then a call on a receiver of that type, with the
`resolution` of any other annotated parameter (`parameter_type`). A parameter that is
only defaulted to `this` (`self = this`) is not one. A member of a member of the
parameter's type (`this.helpers.request()`) is not read.

What the type is, is read from its shape and not from its words (D171). `X` and
`X<…>` are an instance of `X`; `Readonly<X>`, `Required<X>`, `Partial<X>`,
`NonNullable<X>`, `Pick<X, …>` and `Omit<X, …>` are what `X` is; `typeof X` is the
class `X` itself, and a call on it is stored as one written on the class
(`static_method`); `InstanceType<typeof X>` is an instance again; a type parameter is
what it is constrained to, and nothing when it has no constraint; the `this` type is
the class the method is written in; `X | undefined` and `X | null` are `X`; an
intersection is read by its first member that names a class, which is where the
compiler reads a method two members declare (`Record<…>` names none). A method only
a later member declares then has no edge. An object type that names a member, written
before that class (`{ run(): void } & X`), is where the compiler reads it, and has no
row: the intersection is then no class (D182). `{ new (): T } & typeof X` names no
member and is read as `typeof X`. A union of two types, an object type, a
constructor type and `typeof a.B` are no one class, and `this.m()` then has no edge.
The names are read where they are written: a wrapper is the file's and not the
library's when the file imports the name or declares a type of it at top level, and the name after
`typeof` is not the class when a parameter of the function has the name.

In a method, `this` is left as it is in any other method of the class only when the
type names that class on the method's own side: an instance in an instance method
(`this: Foo`, `Readonly<this>`, `Foo & { x: number }`), the class in a static one
(`{ new (): T } & typeof BaseEntity`, `<T extends typeof Foo>(this: T)`). Any other
type takes the class's place (D170): `execute(this: Context)` calls `Context`'s
methods, `static of(this: Model)` the instance methods of `Model`,
`run(this: typeof Model)` its statics, `static wrapped(this: Holder<typeof Model>)`
the methods of `Holder`, and `mixed(this: Mixin & Model)` those of `Mixin`.

A field (`this.field.m()`) is read while `this` is the class the method is written
in, and on the side `this` is: a static field in a static method, in a static
field's initializer or under `this: typeof C`, an instance field otherwise (D172). A
constructor's parameter property is an instance field.

**What a field or a parameter holds.** The annotation of a field, a parameter
property, a parameter or a nested function's parameter is read as the type of a
`this` parameter is, above, and binds the name when it is an instance of one class:
`X`, `X | null`, `X | undefined`, `(X)`, `Readonly<X>`, a type parameter constrained
to `X`. A union of two types, an object type and `typeof X` bind nothing (a binding
has no side to say "the class itself"). A field with no annotation that is set from
`new X()` is an `X`; one set from anything else binds nothing, and an annotation
is read in place of the initializer when a field has both. A constructor parameter
is a field when it is marked with an accessibility modifier, `readonly` or
`override`, and is also a parameter of the constructor under its bare name.

**A member of an object type written in the annotation** (L4). A parameter, a field or
a parameter property annotated with an object type (`o: { a: Uri }`) binds no name, as
above, but a chain on it is read from the type: `o.a.m()` is a call on a `Uri`, as the
call on a parameter annotated `Uri` is (`parameter_type`; `field_type` for
`this.state.a.m()`), and `o.a.b.m()` through `{ a: { b: Uri } }` is read the same way.
A member is read when its annotation is read as above (`a: Uri`, `a?: Uri`,
`readonly a: Uri`, `a: Uri | undefined`, `a: Box<Uri>` as the rules read it) or is
another object type written out. The literal is read where it is written: a parameter
of the declaration, a field or a parameter property of the class around the call (the
side `this` is), and not a local, a nested function's parameter, a destructured name,
or a literal reached through a declared type's member (`interface H { ctx: { a: Uri } }`).
A name the type or the class body declares twice, a method signature, an index
signature, a union or an intersection of literals (`{ a: Uri } | undefined`), a member
typed by a union of two, an array, a type parameter or `Promise<…>`, and a step that
is called or awaited have no edge. A member typed by a union alias is read as a
parameter of that alias is, with the same exception for a receiver tested before the
call. A literal in a type alias (`type T = { a: Uri }`) is read, as before, by the
alias's members.

A field with no annotation that is set from a call written on `this`
(`private readonly onDone = this.register(new Emitter())`) is read, at
`this.onDone.fire()`, as that call with the method after it: the chain
`this.register(new Emitter()).fire()`, placed by the rules for a chain. This is done
in the class that declares the field, on the side the field is on, and while `this`
is the class: not in a subclass, where the field is a member of what `this` is and
has no stored type; not under a `this` parameter that names another type; not in
JavaScript; and not for an initializer that starts at any other name
(`make(new X())`, `other.make(new X())`), which is read in the class's scope and not
in the scope of the method the call is in. The one other start that is read is a call
of a function by its bare name with no name written in its arguments
(`private readonly count = obs(1)`): `this.count.get()` is then
`obs(1).get()`, a method of what the function declares it returns, placed by the rules
for a call of a function. A method that has a local or a parameter of the name, a
nested function with a `this` of its own, and `(await this.count).get()` get no edge
from it. The names written as the initializer's
arguments are read with the parameters of the method the call is in: a method with a
parameter named `Emitter` gets no edge from `this.onDone.fire()`, where the compiler
reads the class. When the initializer is no chain the rules can read, the field is
read as a member of what `this` is, as before.

**A type name is read where it is written.** The type a parameter or a field is
annotated with is not the file's declaration of that name when the name is a
type parameter of a function, a method or a class around the annotation (it is then
what the type parameter is constrained to, or nothing), or a
class, an interface, a type alias or an enum declared in a block of a function
around it, which names nothing and leaves the call with no edge (D169). A decorator is outside what it is on: the type parameters of a
class are not in reach of the class's own decorators, nor those of a method in reach
of its parameters' decorators, while a member's decorator is inside the class.

The walk also stops with no edge at a class that has a field of the name, the
receiver's own class included: `handle = () => {}`, `declare handle: …` and
`constructor(public handle: …)` each declare `handle`, and the call runs what
the field holds, not the method of a class above (D115). A field has no symbol
row, so the class's row lists its field names (`symbols.fields`), static and
instance apart: `X.m()` is stopped by a static field, every other call by an
instance one.

A file can declare one name more than once: a static and an instance method,
a getter and a setter, an interface merged with a class or with another
interface, a type beside a function. Each is a row of its own, and a row is
told from another of its name by its line (D121). An edge starts at the row of
the declaration its source line is in, and `PARENT_OF` reaches each member's
own row. A lookup by name takes the row the use means first: a value (a class,
a function, a method) for a call, `new` and a class's `extends`; a type (an
interface, a type alias) for `implements`, an interface's `extends` and a
parameter's type. It takes the other when the one meant has no row, as for a
type beside a constant that is not a function. `mast_callers` and
`mast_rename_impact` answer for every row of the name in the file of the first.

A static and an instance member of one name are two members (D118). A call
written on the class (`X.m()`), and `this.m()` or `super.m()` written in a
static method, reach static methods only; every other call reaches instance
methods only. A method of the other side neither takes the call nor ends the
walk, so `k.save()` passes a `static save()` on `K` and goes to `save()` on
the class above. The symbol row of a method says which it is
(`symbols.is_static`). Measured against the TypeScript compiler on n8n
`9d9e9bf9` (2026-10-08): 941 more call edges in `packages/cli` and 9 in
`packages/core`, every one agreeing with the compiler and none wrong; 1,069
more over the whole monorepo and none lost
(`adr/proposals/inherited-call-edges/spikes/RESULTS.md`).

**Construction.** `new X()` is a call of X's constructor and is stored with
`resolution` `construction`. X is placed by the same file evidence as a bare
call: a named import of this file, or a declaration in it. The edge's target is
X's `constructor` symbol when the class declares one, and the class symbol
otherwise; which exists is known only once X's file is indexed, so the choice is
made when the edge is written (`resolveCallTarget`). `new a.B()` and any other
non-identifier callee get no edge. This is separate from `new_expression`, which
is a method call on a value made by `new X()`: a local `const x = new X()`, the
expression itself, or a field with no annotation set from it.

**What `new X()` makes is a class.** Wherever a value is typed by the `new X()` it
is set to (a local, a field, an exported constant, the value a constant is bound
from), `X` is placed as a value and has to be a class row. An interface or a type
alias of the name gives no edge and stores no type: the value `X` is then
something with no row, a constant set to another class or a declared variable,
and the interface does not say what it constructs (D206). Measured with the
compiler on vscode, nest, two packages of n8n and mast: no `new X()` of a name
with an interface and no class makes that interface, and 3 make another type
(`adr/proposals/checker-widening/spikes/s46-new-of-an-interface-name/`). A local
is read by the `new` it is set to even when it is annotated, so
`const d: I = new I()` with `I` such a name gets no edge either; an annotated
field or constant is read by its annotation.

**Static calls.** `X.make()`, where `X` is not a value bound in scope and is a
name the file imports or declares, is stored with `resolution` `static_method`
to the symbol `X.make` in the file that declares `X`. The extractor does not
know that `X` is a class; an object, an enum or a function of that name has no
symbol `X.make`, and there is then no edge. Nor is there one when `X.make` is
an instance method. A static method the class inherits is found on the class
that declares it, as above.

`mast_callers` and `mast_rename_impact` asked about a class return the callers
of its constructor with the callers of the class (`queryVerifiedCallers`
follows the class's PARENT_OF edge to `X.constructor`). The callers of its
other methods are not included; they are asked for by `X.method`.

(Non-normative, D7/Stage 4) `extractEdges`/`emitCallEdges` also accept an optional
`onCallSite` diagnostics callback, invoked once per visited call site with a closed
outcome union; it exists solely as a test seam for `call-oracle.test.ts`'s corpus
accounting invariant and is not configurable, persisted, or surfaced in any tool
response.

**Name resolution is file-scoped, not name-only.** When two files export a
same-named symbol, `insertEdges`' name→id resolution (§10.3) uses the
resolution rule's own file evidence to pick the target: `same_file` is scoped
to the calling file itself; `import` is scoped to the import's own
`resolved_path` (following the `re_export_files`/`RE_EXPORTS` chain into a
barrel when the resolved file doesn't declare the symbol directly, per §6.3);
`field_type`/`parameter_type`/`new_expression` are scoped the same way via
the receiver's type name, when that type name is itself traceable to an
import or a same-file declaration. For these, and for `construction`, the chain
is followed for the type name and the member is then read from the file that
declares the type: a member is not exported, so no re-export names it (D102).
When a rule has no such evidence (e.g. a
default/namespace import, which is not
tracked as a named import; or a TypeScript lib type) there is no edge. Until
2026-10-07 these three rules then took the first symbol with the name anywhere
in the graph; that match was measured at 7 of 30,740 call edges on n8n and
could not be kept correct by an incremental run, so it was removed (ledger
D092; `adr/proposals/incremental-graph-correctness/spikes/s9-call-fallback`).
Prior to 2026-07-15 every rule fell back to the global
match unconditionally, so a same-named symbol in an earlier-indexed file could
silently win a `verified_callers` edge that belonged to a different file
(IMPLEMENTATION_PLAN_VEXP.md §P, "Shipped-resolver finding").

The same file-scoping applies to `RE_EXPORTS` edges (`export { x } from './y'`,
§6.3): the extractor resolves the re-export's own `from`-clause module
specifier to a real file (`EdgeRecord.toResolvedPath`) at parse time, and
`insertEdges` uses that path — not a bare name match across the whole graph —
to pick the target when two files export a same-named symbol. An unresolved
module (external, or a relative specifier that doesn't probe to a real file)
produces no edge rather than a name-only guess. This closed the sibling of the
same false-green class for `mast_rename_impact`'s `barrel_exports`
(IMPLEMENTATION_PLAN_VEXP.md §P, "Sibling false-green").

**Structural edges follow file evidence too, with no fallback (2026-10-06).**
`PARENT_OF` resolves a member in its class's own file. `IMPLEMENTS`,
`EXTENDS` and `MADE_OF` resolve the target through the file's own imports, then its own
declarations. With neither — a built-in such as `Error` or `Record`, a default
import — no edge is recorded. Before this, all three
matched the name against the whole graph and took the first row, so the target
depended on symbol ids (ledger D085).

**A named import with an alias (2026-10-07, D106).** `import { Repo as R }` puts `R` in
the file's scope, not `Repo`. `R.create()`, `new R()`, `r.find()` with `r: R`, and
`extends R` / `implements R` reach the module's `Repo`. Anything else the file calls
`Repo` (a declaration of its own, a global) is not the import. Each call, `extends` and
`implements` record carries the specifier of the import that binds its first name, or says
the file does not import it, and the resolver places it by that import alone; so two
imports that bind one exported name from two modules each reach their own. The `imports`
row still holds the exported name, which is what repair and `mast_rename_impact` look
importers up by. `mast_signature` reads a parameter typed with an alias through the same
row's `aliases` column, and answers with the declaration the import names (D114).

**A name is found through any mix of star and named re-exports.** A lookup in
a file tries a declaration there, then a named re-export there, then the files
its `export *` rows reach, where it accepts a declaration or a named re-export
(ledger D086). A name the file re-exports by name is not also looked for
behind a star in the same file. A declaration counts only when its file exports
it: a private one of the name, in the imported file or behind a star, is passed
over, and a name nothing exports gets no edge (ledger D120).

**Pass 2 is staged, so the graph does not depend on walk order.**
`insertGraphEdges` writes every file's star rows, then `RE_EXPORTS` edges
repeated until a round adds none, then `EXTENDS`, `MADE_OF`, `IMPLEMENTS` and `PARENT_OF`
edges, then calls. Written file by file, a caller that sorted before its barrel
got no edge (ledger D083), and a call of an inherited member is resolved along
the `EXTENDS` edges, which have to be there first.

**Files are extracted in worker threads** (`indexer/extraction-pool.ts`), at most four for
the whole process however many worktrees it serves, and fewer on a machine with few
processors. Threads start only when a run, or a round of repairs, has 16 files or more, so
one edited file starts none unless many files have to be resolved again after it; they stop
after ten seconds with nothing to do. They read ahead of the write batch, and results are
used in walk order, so the index is the one a single thread would write. A file's mtime is
read before the file is handed over. If a thread dies, the files it held are extracted on
the main thread. The refresh a read tool makes of a single file never uses threads.

**An incremental run resolves importers again.** Re-writing a file replaces its
rows, and what other files' edges resolve to can change with it. So an
incremental run also resolves again, without re-writing them:

- every file that held an edge or a star row into a file it re-wrote or deleted
  (ledger D081);
- every file that imports, or re-exports by name, a name that a re-written,
  added or deleted file gained, lost, changed the kind of, began or stopped
  exporting, or re-exports. The
  importer is found through its `imports` row: it names the changed file, a file
  that reaches it through `export *` rows, or a file holding a named re-export
  of that name. An importer of a module that resolved to no file is included
  when a file was added (ledger D084).

Each such file is parsed again, its `imports` rows are replaced, so that a
specifier is resolved against the files that exist now, and its edges are
cleared and inserted by the staged pass above. Checker edges are kept.

Until then, two things such a file stores are kept across the re-write: the types
it says members and constants have (`member_types`, `constant_types`,
`made_constants`, `bound_constants`) and the parents its types name (`EXTENDS`,
`IMPLEMENTS` and the edges of an alias to what it names). In the transaction that
re-writes a file, each row that points at one of its symbols is pointed at the new
row of the same name and kind, and dropped if there is none. Other files read
those rows to place a call through a member, so without this a call in a file that
is itself current would go unplaced while another file waits (ledger D326). A
parent keeps its rowid, since parents are read in the order they are written.

A run may be given a time budget for this (`IndexOptions.edgeRepairBudgetMs`).
The watcher and the startup run pass 2,000 ms; `mast index` and `mast_reindex`
pass none. Files that re-export are always resolved, because other files resolve
through them. The importing files not reached within the budget are recorded in
the `edge_repair_pending` table and resolved by the next incremental run, or by
the server in the background, in slices of about a second. While any are recorded, `mast_status` reports `pending_edge_repairs` and the three
edge tools carry the count (§9.0).

An incremental run puts files on that list before the write that cuts their edges
off, in the same hold of the lock, and marks each file it writes `unannounced`
until the files importing it have been looked for. A run that is stopped between
two batches therefore leaves a list the next run can finish (ledger D327). A full
run over a finished index records every file as `unannounced` before it writes and
clears them at its end (D328).

The three edge tools do not wait for the whole list. A file that links to `X`
contains the name `X`, or a name `X` is re-exported under, or imports it as a
default; when that import was stored as leading nowhere it is resolved again, since
its file may have been made after it. Before answering about `X` a tool resolves the
waiting files for which one of those holds, for at most 2 s (`indexer/waiting-files.ts`),
and says how many it left. A file that never names a member can still decide where a call
of it leads, so for `Class.member` it also resolves the waiting files that name the class,
a class below it, a name one of those is re-exported under, or a constant the member is
bound to (ledger D352). It looks again after each round, because a file just linked can
show another class below. It leaves `unannounced` files to the run that wrote them, and while
there are any gives no count of those naming `X`. It holds the `structure` lock while it does, because an index run
finds the files about to lose edges by the edges they hold.

A read tool's query-time re-parse (§9.0) re-writes a file too, and resolves
again in the same way, with a budget of 250 ms (ledger D080). That path takes no
`structure.lock`, so two things differ. The re-written file and the files that
held edges into it are recorded in `edge_repair_pending` inside the transaction
that re-writes the file, so the write cannot commit without the record. And each
write that follows waits at most 200 ms for another writer, as the re-write
itself does (§7.6); if one loses that wait the work stops, the tool still
answers, and the files stay recorded.

**A re-written file, all or part of which looks the same to others.** Re-writing a file deletes
the rows others point at. If everything other files could see of it is still there (each
declaration with its kind, export flag and declaration hash, the edges that say what it is
made of, and what the file re-exports), the edges, chain reads and star rows they hold into it are
put back in the same transaction, by the kind and name of what they point at, and their
files are not resolved again. Something added does not prevent this: a file that can now
reach the new name is found by the name. The comparison reads the text of the file only,
never which file a specifier leads to, so such a file is to others what a file that was not
written is, and the rules here apply to it as to one. It is not done for a file whose own edges an
earlier run left undone, nor for one with no `file_faces` row or one in another layout.

If some of it changed, the same is done for the declarations that did not, and only the files
with a reference to one that did are resolved again: an edge, a chain read, or a stored type of a
member, a constant or its maker. A member changes with the class or namespace around it. A changed
parent, `implements` or re-export counts as a change to all of the file, because the row a file
points at is then not always the name it went through: a caller of `b` from `export { a as b }`
points at `a`.

Two more cases apply when a file is added. A relative `export *` that matched no
indexed file is recorded in `star_reexport_unresolved`, and the barrels recorded
there are read again, so a barrel written before the file it names gets its star
row (ledger D090). And the files the new one stands in front of when a specifier
is resolved (the same name with another extension, or an `index` file in a
directory of that name) have the files holding edges into them resolved again
(ledger D091). The same is done for the files a deleted file stood in front of
(ledger D095).

A `declare module` block is stored with its specifier, whether or not that leads to a
file. When a file is added or deleted, each stored specifier is resolved again. For one
that now leads elsewhere, the row is changed, and the files it led to, the one it leads
to, and the files with edges into either are resolved again. The file holding the block
is not read again (ledger D354).

An import row says which file a specifier points at, and that depends on which
files exist, not on any name. So every file with an import resolved to a deleted
or shadowed file is resolved again, and when a file is added, every file with an
in-project import that matched nothing (ledger D093).

A call of an inherited member depends on every class above its receiver's, and
the file holding it neither imports those classes nor holds an edge into them.
So the `EXTENDS` and `MADE_OF` edges are read before the first file is re-written and again
after each group of files is resolved. A class counts as changed when its file
gained or lost a declaration of it or of one of its members, or when what it
extends differs between two readings. For each changed class and every class
that extends it, directly or not, the file declaring the class and the files
importing its name are resolved again, including a file the run itself wrote.
This repeats until a reading shows no change; under a budget, the files not
reached stay recorded like any other.

When a name is declared in more than one file behind a barrel's `export *`
lines, the file with the lowest path is taken (ledger D094). The same holds
when one file re-exports a name by name from two files (ledger D111). This is a
fixed choice, not TypeScript's: TypeScript exports neither in the first case
and rejects the second.

A name re-exported under another (`export { a as b }`, with or without `from`)
is recorded in `reexport_aliases`, and the importers of `b` are resolved again
when `a` changes, through as many such re-exports as there are (ledger D112).

An import under a local name (`import { a as b }`) needs nothing more: its
import row holds `a`.

Not followed, because nothing stored identifies the importer: an `export *`
through a path alias of a file added later. A full index corrects it. (A call
resolved without file evidence was another such case, ledger D092; no such
edge is made any more.)

### 10.3.2 TypeScript-Checker Enrichment Pass (`mast index --checker`)

An **opt-in** CLI pass (`src/graph/checker-resolver.ts`) that uses the real
TypeScript compiler, version 7 (`src/graph/ts-projects.ts`, ADR 025), to upgrade `potential_matches` the §10.3.1 heuristic
resolver could not statically link. Reshaped from an originally-planned
always-on background worker by a spike measurement: holding every workspace
project's program alive at once peaked at 2.45 GB RSS, over a 2 GB gate
(IMPLEMENTATION_PLAN_VEXP.md Stage 1.1, `eval/spikes/checker-edges/REPORT.md`).
The default `mast index` path is behaviourally untouched — this only runs with
the `--checker` flag.

**What it guarantees:**

- Holds exactly **one** program at a time, disposed before the next
  tsconfig project loads (the spike's cautionary tale: holding all programs
  alive made a "warm" re-check *slower* than cold, via GC pressure).
- A file named by two projects is given to the one whose `tsconfig.json` is
  deeper, and each program is
  built from the files its project was given. A root `tsconfig.json` that names
  every package's files again is given the few that no package names; a file it
  names without owning is still loaded when an owned file imports it. One
  program is not otherwise bounded in size (D153).
- Every candidate is one of the shipped `potential_matches` pool
  (`collectPotentialMatchCandidates`, shared with `mast_callers` — never a
  second definition of "what counts as a potential match").
- `getAliasedSymbol` alias-chain following on every
  resolution — without it, resolution collapses from ~38% to ~2% (spike
  finding; an import binding otherwise resolves to itself, not its target).
- **False-green gate:** a checker edge is written ONLY when the resolved
  declaration is the queried one: the same file, and the queried symbol's
  recorded line within the lines from the declaration's start to its name. A
  same-named declaration a line or two away is another one (D369). Two of one
  name on the same line are not told apart. A same-name
  collision (two unrelated declarations sharing a method name, an
  interface-typed receiver with multiple implementors, a shadowed import)
  resolves to a DIFFERENT declaration and is classified `resolves_to_different`
  — never written as a `checker` edge. A wrong "verified" edge is worse than no
  edge (adversarial fixtures: `src/graph/__tests__/checker-resolver.test.ts`).
- **Every use in a candidate is judged, not the first (D370).** One use that
  resolves to the queried declaration is enough for an edge. A candidate is
  dismissed only when each of its uses is of another declaration, or when the
  name is not used in it at all; one unresolved use keeps it to review.
- **A use is any place the name stands for the value (D371).** A call through
  `!`, parentheses, a cast or `(0, f)()`, a tagged template, `new`, `<View />`
  and `@dec` are calls. `map(f)`, `{ f }`, `extends Base` and
  `x instanceof Base` are uses that are not calls: they write no edge and stay
  potential matches, since a rename has to change them.
- **The caller is the declaration the call is written in.** A candidate is a
  chunk the name occurs in or near, and a chunk's stored text runs
  `context_lines` past its declaration. A call is looked for on the
  declaration's own lines only, and the edge is written from the innermost
  declaration around the call: a call in a method is the method's, and the
  class, whose chunk spans the method, writes none (D154). A decorator on a
  method, an accessor, a constructor or one of their parameters is that
  member's call, as in §10.3.1. Written above a method it is on the class's
  lines and outside the method's, so the class is the candidate that finds it,
  and the edge is written from the class's member that starts on the line
  below the decorator: found by its line, since a getter and a setter, or a
  static and an instance method, share a name. When the class has no member
  there (the decorator is in a class nested in it) no edge is written (D157).
  A decorator on the class itself is the class's use, also when it is
  written on a line above `export class`.
- **`new X()` is stored as rule 9 of §10.3.1 stores it:** on `X.constructor`
  when the class declares one, on the class otherwise (D155).

**What it does to each candidate:**

| Classification | Effect |
|---|---|
| Resolves to the queried declaration | A `POTENTIAL_CALL` edge is written with `resolution: 'checker'` — joins `verified_callers` exactly like a heuristic edge, and dedupes with one on the same `(from_id, to_id, edge_type)` triple. |
| Resolves to a DIFFERENT declaration | Recorded in `checker_verdicts`; drops out of `potential_matches` and is counted in `summary.checker_classified_different_declaration`. |
| Not a use of the value (comment, string, type position, another name's declaration) | Recorded in `checker_verdicts`; drops out of `potential_matches` and is counted in `summary.checker_classified_non_call_site`. This residue was 30–44% of the sampled potential pool in the Stage 1.1 spike — classifying it away is itself a major token win, independent of edge upgrades. |
| Unresolvable (dynamic dispatch, DI lookup, etc.) | No edge, no verdict — stays a genuine `potential_match`, exactly as before `--checker` ran. |

**What stays potential — the checker pass does not close every gap:**

- Files outside every discovered tsconfig project (roughly 22% of the
  monorepo sample) are left completely untouched; the CLI summary reports the
  count (`outside_ts_scope`), never a silent cap.
  Discovery finds every `tsconfig.json` under the project
  root whose `parseJsonConfigFileContent` resolves at least one file — a base
  config meant to be `extends`-ed (no own `"include"`) is skipped as
  `no_include_base_config`, and an unparseable config is skipped with the
  parser's own error text. Generic and project-shape-agnostic (unlike the
  Stage 1.1 spike's hardcoded 25-project list for this monorepo specifically).
- A confirmed call with no row to be the caller is left a `potential_match`, with
  no verdict stored. In top-level code the caller is the file's top-level row
  (§10.3.1), so this is a file without one (D333).
- A name declared in several places is judged by all of them. When one is the
  queried declaration and they belong to different classes or interfaces (a
  value of type `A | B`), the call may reach either, so it is neither verified
  nor dismissed and stays a `potential_match` (D332).
- Cross-package calls where the target resolves into another workspace
  package's compiled `.d.ts` output (not the `.ts` source `mast` indexed) fail
  the `(file, line)` match safely — classified `resolves_to_different`, not a
  false positive, just a missed upgrade.

**How long the results last.** The compiler resolves a call against the whole
program, so what a call resolves to can change when a file that is neither end
of the edge changes: an index file that re-exports the callee from somewhere
else, the declaration a receiver's type comes from. The pass's edges and
verdicts are therefore a snapshot of one tree. **Any write that changes a
file's rows removes all of them** (`removeCheckerResults`): a `mast index` or
`mast_reindex` that writes or deletes a file, the watcher's run, and the
re-parse of a stale file on read (§9.0). The callers they verified are
potential matches again until `mast index --checker` runs again. A run that
changes nothing keeps them. `mast index` and `mast_reindex` say what they
removed: `checker_edges_removed` and `checker_verdicts_removed` on the summary
line and in the response, and `mast index` adds a line on stderr naming the
command that computes them again. The watcher and the re-parse on read remove
them without a report. A full `mast index` writes every file, so it always
removes them (D150, D151).

A `--checker` run starts by removing what the run before it stored, so an edge
it no longer finds does not stay. It classifies without holding the write lock;
if any file's row has changed by the time it comes to store a project's
results, it stores nothing, removes what it had stored, prints that on stderr
and exits 1.

**Verdict staleness — the severity-zero invariant.** A verdict must not
outlive the file content it was computed against: a stale verdict silently
suppressing a genuinely new call site is worse than never having run the pass.
`checker_verdicts.call_site_file_id REFERENCES files(id) ON DELETE CASCADE`
ties a verdict's lifetime to the file row it was computed against —
`populateFile`'s delete-and-replace on ANY content change (both full
`mast index` and the JIT re-parse triggered by staleness detection, §9.0)
cascades away every verdict for that file automatically, exactly like
`symbols`/`edges`/`imports` already do. `checker_verdicts.call_site_mtime` is
checked again at read time (`queryCheckerVerdicts`) as a second, independent
guard. Proven directly against the real Phase 1 pipeline (edit a fixture file,
reindex, assert the verdict no longer applies) in
`src/graph/__tests__/checker-resolver.test.ts`.

**Persistence.** `checker_verdicts` is a brand-new, additive table (§7.4 — no
`CURRENT_SCHEMA_VERSION` bump). Writes are flushed one tsconfig project at a
time under `structure.lock` (§7.6), kept as a short batch strictly separate
from the compiler-heavy classification loop (which holds no lock). A JIT
re-parse from a concurrent read tool is never starved behind either phase —
it no longer acquires `structure.lock` at all (§7.6, §9.0), so this
separation now matters only for coarse-writer-vs-coarse-writer contention
(e.g. a concurrent `mast_reindex`).

**Consumption.** `mast_callers` and `mast_rename_impact` (via the shared
`collectPotentialMatches`) filter `non_call_site`/`resolves_to_different`
candidates out of `potential_matches` and report honest counts in
`summary.checker_classified_non_call_site` /
`summary.checker_classified_different_declaration` (§9) — both `0` until
`--checker` has run.

---

## 11. Hook Architecture

### 11.1 Primary Hook — `mast serve` Startup

Defined in full in §7.4. Summary: a four-step ladder that brings the whole index
(graph + FTS) online in 2–4 seconds via a Docker-baked seed index (§13.8), with all
13 tools registered and ready to serve as soon as Step 3 completes — no tool is
unavailable or degraded during startup. One *signal* does warm up: `mast_search`'s
`unindexed_files` is served from a cached probe, and until the first measurement
lands the count is unknown and the field is omitted (ADR 016). Step 4 then catches
up any files changed since the seed was built, in the background.

This is the **only hook required for the SDD pipeline**.

### 11.2 Mid-Task Hook — `mast_reindex` (agent-controlled)

The agent calls this explicitly after writes. JIT staleness handling (§9.0) already
keeps already-indexed files correct on read; `mast_reindex` is what makes a
**brand-new** file or symbol discoverable by `mast_search`/`mast_callers`/etc. before
the next scheduled reindex or the watcher (§11.4, on by default) reaches it. The implement prompt instructs:

> After writing or editing files, call `mast_reindex` before any search query that
> depends on symbols you just created. This is the only way to guarantee the index
> reflects your changes within this task.

### 11.3 Optional Developer Hooks — Git

Installed by `mast install-hooks`:

Both hooks hold this block, below the shebang and above anything that was there:

```bash
# >>> mast >>>
# Brings the mast index up to date. Written by `mast install-hooks`.
mast_bin=mast
if [ -x node_modules/.bin/mast ]; then mast_bin=node_modules/.bin/mast; fi
if command -v "$mast_bin" >/dev/null 2>&1; then
  "$mast_bin" index "$(git rev-parse --show-toplevel)" --incremental || echo "mast: the index was not updated" >&2
else
  echo "mast: not installed here, so the index was not updated" >&2
fi
# <<< mast <<<
```

Not required for the automated SDD pipeline — the startup hook covers the same
scenario (files changed since last index).

### 11.4 File Watching — `mast serve` (`--watch`)

JIT re-parse (§9.0) keeps every already-indexed file correct on read, and is
structurally blind to a file that was never indexed. Something has to look for
those, or a file created mid-session is invisible to every read tool and
`mast_search` returns `{"results":[]}` for symbols that plainly exist on disk —
the §0 failure mode. Two things can:

- **A comparison at each question** (§8, `mast serve`), the default
  since 1.0.0. It holds nothing between questions, so many sessions and
  worktrees at once cost nothing while idle (ADR 024).
- **A watcher**, with `--watch`. It was the default everywhere from 2026-09-03 until 1.0.0.
  Each question is then spared the comparison, which took 13 ms on nest and
  about 0.15 s on n8n and vscode. In return an answer in the first second or so
  after an edit can miss it, and nothing in the answer says so (D344). A linked
  worktree never watches.

The watcher lives and dies with the serve process, so it does not reopen the §3
no-daemon non-goal.

Behaviour:

- **Readiness is announced.** The watcher starts *after* the MCP transport is
  accepting calls, and the backend delivers only what changes from the moment it
  subscribes — it does not replay files that already existed, which is correct
  because the startup ladder has already indexed the tree. What that leaves is a
  window of its own: a file written while the subscription is being established
  fires **no event at all**. So the watch writes a snapshot of the event source
  (`watch-snapshot`) before subscribing, waits for the subscription to go live,
  lets a settle period of 1 s pass, and then asks that snapshot what changed and
  queues the answer — a handful of paths rather than a second walk. Only after
  that catch-up pass does `mast serve` write `[mast] watch: watching for changes`
  to stderr, once. Before this existed
  (D061) silence covered three different states — watching, not watching yet,
  and watcher failed to start — because only the failure paths wrote anything.
  A tool or operator that must not miss a change waits for this line.
- The watch is **one subscription over the project root** (`@parcel/watcher`;
  ADR 023), covering `file_extensions` and respecting `exclude_patterns` **and
  the state directory itself** — watching the state dir would self-trigger on
  every index write. A dot directory that `include_dot_dirs` does not name is not
  watched, matching the walk. Events for files the index would never read are
  discarded by the same rules the walk applies, so a `.png` change starts no run.
  The state directory and `.git` are pruned at the backend, which is the only
  place mast's rules can be expressed before an event arrives. A symbolic link
  below the root is neither indexed nor followed (D160), and the subscription
  does not follow links. A project root that is itself a link is still the
  project: the root is canonicalised once before anything compares it (D282).
  What the whole tree costs is one OS watch rather than one per path, which is
  what D158 needed: measured on n8n's 32,760 files, 17,182 OS watches and 9.2
  minutes to ready became one open file and 2 seconds.
- **A dropped batch is re-walked.** The backend reports lost events through the
  subscription's error callback — on FSEvents, that the file system must be
  re-scanned. Any error there means the batch is not to be trusted, so the events
  are dropped rather than half-applied and the project is walked, every in-scope
  file queued for one incremental run. A snapshot that cannot be read at the
  catch-up gets the same treatment. Measured: a subscription made within about
  half a minute of a large write answers with a burst of creates and those
  errors, and with neither on the same tree at thirty seconds or older.
- Events are debounced (~500ms) and coalesced: rapid saves of one file collapse
  to a single entry; distinct files within the window share one batch.
- Each batch runs the existing **incremental indexer** (§7.1) (acquiring
  `structure.lock` exactly as `mast_reindex` does — deleted files are cleaned
  up by the manifest diff).
- **Single-flight:** events arriving during an in-flight run queue a follow-up
  run; runs never overlap.
- **Lock contention:** a failed run (e.g. `structure.lock` held by
  `mast_reindex`) is logged and the batch requeued for the next debounce tick;
  after 3 consecutive failures the batch is dropped **with a warning** (JIT
  keeps existing-file reads correct, so a drop only delays discovery of new
  files/symbols).
- **Degradation:** watcher construction failure (EMFILE, permissions) or
  runtime watcher errors log a warning and the server keeps serving without
  watch. `--watch` can never take down MCP serving.
- Shutdown: on stdin close, SIGTERM or SIGINT the watcher is closed — no batch starts, one in
  flight is waited for, and the subscription is released — and the server exits once an index
  run in flight has finished. A second signal exits 1 at once (D259).

---

## 12. SDD Pipeline Integration

### 12.1 One-Time Setup

Add to `kluster init` or run manually once per project:

```bash
mast init /path/to/app --state-dir .kluster/.mast
```

### 12.2 `implement-task.md` Prompt Changes

Replace the existing `codemogger` MANDATORY FIRST ACTION block with:

```markdown
## MANDATORY FIRST ACTION — NO EXCEPTIONS

Before writing any code, before opening any file:

1. Get a project overview:
   mast_project_skeleton — see all files and their exported symbols in one call

2. Run at least 2 targeted searches:
   mast_search: { "query": "<relevant symbols or concepts>", "only_exported": true }
   mast_search: { "query": "existing patterns conventions types" }

3. Use mast_exports to inspect a file's API before opening it:
   mast_exports: { "file_path": "src/services/auth/index.ts" }

4. Use mast_signature to get a function's contract (includes parameter type shapes):
   mast_signature: { "symbol": "handleLogin" }

After writing or editing files, call mast_reindex before searching for symbols
you just created:
   mast_reindex: {}
```

### 12.3 What the BT Pipeline Does Not Need to Change

- No new `execute-command` nodes in any YAML.
- No changes to `run-task.yaml` or `implement.yaml`.
- The only addition is the `mast` entry in the claude-runner `.mcp.json`.

---

## 13. Implementation Notes

### 13.1 Language

TypeScript (Node.js LTS). Rationale:

- Fits the existing monorepo stack — no second language in the container.
- The MCP TypeScript SDK (`@modelcontextprotocol/sdk`) is Anthropic's primary SDK
  and has the best type safety and first-class support.
- `better-sqlite3`'s synchronous API removes async complexity from graph queries;
  the recursive CTEs are blocking operations anyway.

### 13.2 Dependency Map

| Concern | Package | Notes |
|---|---|---|
| MCP server | `@modelcontextprotocol/sdk` | Official TS SDK, stdio transport |
| BM25 | SQLite FTS5 (built-in) | Replaces external BM25 dependency entirely; `trigram` tokenizer for code identifiers |
| Knowledge graph | `better-sqlite3` + `@types/better-sqlite3` | Synchronous API, WAL mode, recursive CTEs |
| Query builder | `kysely` | Typed SQL query builder over the `better-sqlite3` connection |
| AST parsing | `tree-sitter` + `tree-sitter-typescript` | Official Node.js bindings + TypeScript grammar |
| Compiler, `--checker` only | `typescript-native` (`npm:typescript@7.1.2`) | A native program per platform, pinned exactly; loaded by nothing but the pass (ADR 025) |
| Path resolution | `tsconfig-paths` | Resolves tsconfig `paths` aliases at index time |
| Validation | `zod` | MCP tool inputs cross a trust boundary; validate `symbol`, `file_path`, `max_depth`, etc. before hitting the DB |
| Locking | `proper-lockfile` | PID-based advisory lock; set `stale: 10000` (10s) to handle abrupt container exits |
| CLI | `commander` | Standard TS CLI |
| File walking | `fast-glob` | Glob pattern support for `exclude_patterns` |
| File watching | `@parcel/watcher` | Powers `mast serve`'s watcher (§11.4: with `--watch`) |
| Token counting | `@anthropic-ai/tokenizer` | Counts `tokens_returned`/`tokens_full_file_upper_bound` for `_stats` (§14.5) |
| Identifiers | `uuid` | Per-`mast serve`-session `session_id` for metrics attribution |

### 13.4 Project Structure

```
packages/mast/
├── src/
│   ├── cli/
│   │   ├── index.ts                 # commander entry point — mast <command>
│   │   ├── init.ts
│   │   ├── index-cmd.ts             # `mast index` (avoids conflict with src/index.ts)
│   │   ├── serve.ts
│   │   ├── status.ts
│   │   ├── metrics-cmd.ts           # `mast metrics --since|--rollup|--vacuum` (§14)
│   │   └── install-hooks.ts
│   ├── mcp/
│   │   ├── server.ts                # MCP server setup, tool registration (§7.4 Steps 3-4)
│   │   ├── startup.ts               # bootstrap + schema-version guard + orphan-state cleanup (§7.4 Steps 1-2)
│   │   ├── staleness.ts             # stat-and-sync wrapper for all read tools (§9.0)
│   │   ├── context.ts               # AppContext (db, chunkStore, config, sessionId) shared by every tool
│   │   └── tools/
│   │       ├── search.ts            # §9 mast_search — fused BM25 + ranker D
│   │       ├── project-skeleton.ts
│   │       ├── exports.ts
│   │       ├── signature.ts
│   │       ├── callers.ts           # verified + potential partition (§9 mast_callers)
│   │       ├── dependencies.ts
│   │       ├── implementors.ts
│   │       ├── rename-impact.ts     # §9 mast_rename_impact
│   │       ├── reindex.ts
│   │       ├── status.ts
│   │       └── efficiency.ts        # mast_efficiency telemetry tool (§9, §14)
│   ├── indexer/
│   │   ├── index.ts                 # orchestrates the single indexing pass (§7.1)
│   │   ├── extraction-pool.ts       # worker threads that extract files (extract-worker.ts)
│   │   ├── walker.ts                # file discovery, exclude pattern matching, manifest diff
│   │   ├── watcher.ts               # `@parcel/watcher`-backed `mast serve` watcher (§11.4)
│   │   └── import-resolver.ts       # tsconfig paths + pnpm workspace resolution (§13.7)
│   ├── graph/
│   │   ├── db.ts                    # better-sqlite3 + Kysely connection, schema init
│   │   ├── populate.ts              # AST → graph.db inserts (two-pass edge insertion, §10.3)
│   │   ├── queries.ts               # callers, implementors, dependencies, type-context
│   │   ├── local-type-env.ts        # POTENTIAL_CALL resolver heuristics (§10.3.1)
│   │   └── checker-resolver.ts      # opt-in `mast index --checker` pass (§10.3.2)
│   ├── ast/
│   │   ├── parser.ts                # tree-sitter setup, parse file → AST
│   │   ├── extractor.ts             # LanguageExtractor contract + FileExtraction types
│   │   ├── extract.ts               # extension dispatch → per-language extractor
│   │   ├── extractors/
│   │   │   ├── typescript.ts       # TS/JS: class-shell synth, method walk, hashes, splitting (§10.1)
│   │   │   └── markdown.ts         # heading-based doc chunking (§10.1)
│   │   └── types.ts                 # Chunk, Export, SignatureResult, config, MCP I/O shared types
│   ├── store/
│   │   ├── sqliteChunkStore.ts      # ChunkStore: chunk CRUD against graph.db's `chunks` table
│   │   ├── config.ts                # config resolution, index.json read/write
│   │   ├── lock.ts                  # structure.lock manager (§7.6)
│   │   └── lockMetrics.ts           # JSONL lock-hold telemetry sink
│   ├── search/
│   │   ├── fused.ts                 # RRF fusion of BM25 + ranker D (§7.3); D-fire telemetry
│   │   ├── declex.ts                # ranker D — declaration-exact match (§7.3)
│   │   ├── fts.ts                   # FTS5 queries (chunk_fts BM25 + identifier_fts exact match)
│   │   └── potential-matches.ts     # shared candidate collection for mast_callers/mast_rename_impact
│   └── telemetry/
│       ├── metrics.ts               # metrics table writes, _stats meta builder (§14)
│       └── tokenizer.ts             # @anthropic-ai/tokenizer wrapper for counterfactuals
├── package.json
└── tsconfig.json
```

**Language extensibility pattern:** `extract.ts` dispatches by file extension to a
per-language extractor module in `ast/extractors/`. Each extractor implements the
`LanguageExtractor` contract (defined in `ast/extractor.ts`) and owns its **full**
extraction story — parsing strategy included:

```typescript
interface LanguageExtractor {
  language: Language;                          // "typescript" | "markdown" | ...
  extensions: readonly string[];               // [".ts", ".tsx"]
  extract(src: string, filePath: string, fileMtime: number,
          options: ExtractorOptions): FileExtraction;
}

interface FileExtraction {
  language: Language;                          // concrete language of THIS file
  chunks: readonly Chunk[];
  symbols: readonly SymbolRecord[];            // empty for graph-less languages
  imports: readonly ImportRecord[];
  edges: readonly EdgeRecord[];
  identifierRows: readonly IdentifierRow[];    // identifier_fts rows per chunk
}
```

The contract is deliberately parser-agnostic: the TypeScript extractor parses with
tree-sitter internally (and keeps `declarationHash`/`bodyHash` as its own methods),
while the markdown extractor line-scans — the pipeline never sees a `Tree` and
never branches on language. `identifierRows` are produced by the extractor rather
than the graph layer because what counts as an "identifier" is a language-level
judgment: markdown contributes none, since `identifier_fts` feeds `mast_callers`
potential_matches and prose mentions are not call sites.

Two extractors ship today: `typescript.ts` (`.ts`, `.tsx`, `.js`, `.jsx`) and
`markdown.ts` (`.md`, §10.1 doc chunking). Adding Go or Python means adding a new
extractor module and a `tree-sitter-<lang>` package — no changes to core indexer
logic. Do not use tree-sitter `.scm` query files; the extractor function approach
is sufficient and keeps the build simple.

### 13.7 Path Resolution

Monorepo imports use two alias systems that both need resolving to physical file paths
for the knowledge graph edges and `type_context` lookups to work:

**0. NodeNext `.js` specifier substitution** (e.g. `./repo.js` → `./repo.ts`)

TypeScript ESM/NodeNext code writes the *compiled* extension in relative specifiers
(`import { Repo } from './repo.js'`) even though the on-disk source is `./repo.ts`.
When a relative specifier carries a JS-family extension, the resolver looks up the
TypeScript source first and only falls back to the literal file, matching tsc's
"file extension substitution" lookup order:

| Specifier ext | Lookup order                        |
| ------------- | ----------------------------------- |
| `.js`         | `.ts`, then `.tsx`, then `.js`, then `.d.ts`   |
| `.jsx`        | `.tsx`, then `.jsx`, then `.d.ts`              |
| `.mjs`        | `.mts`, then `.mjs`, then `.d.mts`             |
| `.cjs`        | `.cts`, then `.cjs`, then `.d.cts`             |

The source-first precedence means that when both `x.ts` and a real `x.js` exist,
`./x.js` resolves to `x.ts` (the `.js` names the *output*). A genuine `.js` file with
no TypeScript source still resolves to itself. A declaration file is the last
candidate (D131): `./x` and `./x.js` name `x.d.ts` when no `x.ts`, `x.tsx`, `x.js` or
`x.jsx` exists, ahead of a directory `x/`, and a directory names its `index.d.ts` when it
has no other index. The same holds behind a tsconfig alias. The compiler reads `x.d.ts`
ahead of `x.js`; mast does not, so that a JavaScript file a declaration file describes
keeps its importers and its edges, and a type declared only in that `x.d.ts` gets no type
context through the import. Without the substitution rule, ESM `.js` specifiers left
`resolved_path` NULL and star re-export barrels written with `.js` produced no
`re_export_files` rows. See the TypeScript Modules Reference, "File extension
substitution".

**0a. Trailing-slash specifiers are directory-only**

A specifier written with a trailing slash (`./routes/`) names a **directory** and
nothing else. Node refuses it outright when only a sibling file exists —
`require.resolve('./routes/')` throws `MODULE_NOT_FOUND` — so the resolver skips
every file probe for such a specifier and considers only `<base>/index.<ext>`,
returning `null` rather than inventing an edge the runtime does not have.

This is a rule about the *specifier*, not the path: `path.resolve`/`join`
normalise the slash away, so the intent must be read before the base path is
built. Without it the extension probes ran first and a sibling file won over the
directory the author explicitly asked for — a `Routes.ts` importing `./routes/`
resolved to **itself**, and `routes/index.ts`, which had a live importer, was
recorded with none (`docs/defects/LEDGER.md` D047). Note the ordering is
deliberate only for the slash-terminated form: without a slash, `./routes` stays
file-first, which is what tsc does.

**1. tsconfig `paths` aliases** (e.g. `@api/types` → `./src/types/index.ts`)

Aliases are read with `tsconfig-paths` and chosen per importing file: the nearest
`tsconfig.json` at or above the file's directory that declares `paths`, up to the
project root. A monorepo's root `tsconfig.json` often holds only `references` while
each package maps the same alias (`@/*`) to its own sources, so one matcher for the
whole project resolves none of them (`docs/defects/LEDGER.md` D087). The result is
used wherever `resolved_path` is written to the `imports` table.

This is nearer to the compiler's rule, not the same:

- The compiler asks which tsconfig *includes* the file. mast asks which is nearest.
- A `tsconfig.json` with no `paths` (after `extends`) is passed over for the next one
  up. The compiler would stop there.
- Only files named `tsconfig.json` are read, not `tsconfig.build.json` or others.
- An `extends` that names an installed package is read, but a change to that package is
  not noticed until a `tsconfig.json` changes or the process ends.

**When the settings change** (D351). `import_settings.json` holds the aliases and the workspace
packages that the stored links were made with. Every incremental run, and every question to a server
that does not watch, compares them with what is on disk. Where they differ, the files that name a
module by something that changed are parsed again, and the files that use those are linked again.
With `--watch`, an edit to a `tsconfig*.json`, `package.json` or `pnpm-workspace.yaml` in the project
starts a run. A half-written `tsconfig.json` counts as one with no aliases, with a warning.

**When the file comes later** (D358). An import by an alias or a package name that led to no file is
linked when a file it can mean is added, as a relative import is.

**2. pnpm workspace package names** (e.g. `@kluster-kinetic-01/shared`)

Walk the workspace root `pnpm-workspace.yaml` at startup. For each matched package
directory, read its `package.json`. Build a map from package name to the package's
directory and entry points.

A package's entry points (`exports`, `module`, `main`, `types`) name what its build
writes; the index holds what the build reads. So an import resolves to the *source*
behind the entry, whether or not the package has been built
(`docs/defects/LEDGER.md` D100):

1. Each entry in turn (`exports["."]`, `module`, `main`, `types`; for `pkg/sub`, the
   targets of `exports["./sub"]`, then `sub` itself). If it is a TypeScript source
   file, that file. Otherwise its first directory is replaced by `src` and leading
   directories are dropped until a file is found: `dist/index.js`, `dist/index.d.ts`
   and `dist/cjs/index.js` all give `src/index.ts`. For a subpath, more than the first
   directory is dropped only when what is dropped is the directory of one of the
   package's root entries (`dist/cjs` where `main` is `dist/cjs/index.js`): a directory
   that names the module is kept, so `dist/testing/index.js` with no `src/testing/` has
   no source here and does not become `src/index.ts` (D119).
2. If no entry has a source: `main` as written, then `<packageDir>/src/index`, then
   `<packageDir>/index`; for a subpath, `<packageDir>/<sub>` then
   `<packageDir>/src/<sub>`.

Not done: the `workspaces` field of a root `package.json` (npm and yarn workspaces);
`outDir` and `rootDir`, so a package whose sources are not under `src/` still resolves
to its build output once built; `exports` patterns (`"./*"`); choosing between
`exports` conditions, since all are builds of one source.

**pnpm symlink handling:** pnpm links workspace packages into `node_modules` as
symlinks. A naive resolver may return a path under `node_modules/@pkg/shared` (the
symlink) rather than `packages/shared/src/index.ts` (the real file). The `files`
table indexes real paths, so a symlink path would produce a graph edge pointing to a
path that does not exist in the index. Always call `fs.realpathSync()` on the resolved
path before writing it to `resolved_path`. This collapses symlinks to their canonical
source paths, ensuring graph edges connect correctly.

Both resolvers are composed: alias resolution runs first, workspace resolution second,
`realpathSync` applied last. External modules (no match in either resolver) leave
`resolved_path = NULL` in the `imports` table.

This resolver is initialised once at `mast serve` startup and at the start of each
`mast index` run.

### 13.8 Dockerfile Pre-Warming

The index is pre-warmed during `docker build` to eliminate cold-start dead time on
the first container run. Without this, the first task can stall for minutes while
the index builds from scratch — a UX risk identified in the design review
(Failure 4).

#### 13.8.1 Seed Index Pre-Warm

For a 5K-file class-heavy repo, indexing from scratch takes on the order of a
minute or more. During that window the agent has a cold, empty index. The seed
index moves this work into the Docker build, so the runtime container starts with
a fully-warmed index for the build-time commit.

```dockerfile
# After the application source is copied into the image and dependencies installed:
RUN mast init /workspace --state-dir /opt/mast-seed --no-index \
 && mast index /workspace --state-dir /opt/mast-seed
```

Two important properties of the seed:

1. **The index runs fully at build time.** The seed contains a fully-populated
   `graph.db` (chunks, symbols, edges, `chunk_fts`, `identifier_fts`). The runtime
   container is ready to serve at full capability immediately (Step 3 of §7.4) — no
   tool is degraded while it starts. The one exception is `mast_search`'s
   `unindexed_files` count, which is omitted until the freshness probe's first
   measurement lands (ADR 016); it reads as unknown, never as zero.
2. **Frozen at build commit.** The seed reflects whatever code was in the image at
   `docker build` time. Files modified since the build commit are picked up by
   §7.4 Step 4's filesystem scan (a few seconds for typical incremental staleness),
   and uncommitted-tree edits to files the seed already contains are re-parsed on
   first query by the five re-parsing tools, or flagged `stale` by the other two
   (§9.0). An uncommitted **new** file is in neither category until Step 4 runs.

**Runtime copy.** The container entrypoint runs:

```bash
#!/bin/sh
if [ -z "$(ls -A /workspace/.kluster/.mast 2>/dev/null)" ]; then
  cp -r /opt/mast-seed/. /workspace/.kluster/.mast/
fi
exec mast serve --no-watch --state-dir /workspace/.kluster/.mast
```

The copy is conditional on the workspace state being empty. Subsequent container
starts on the same mounted volume reuse the existing state (which may have
already-applied incremental updates from prior tasks).

**Seed commit field on `mast_status`.** When the seed is copied, `index.json`
records `seed_commit: "<git-rev>"` so `mast_status` can report:

```
seed_commit:    abc1234 (built 2026-05-10T12:00:00Z)
last_indexed:   2026-05-13T14:22:00Z
files_since_seed: 47
```

This makes "why does the index look stale?" debuggable without opening
`file_manifest.json` by hand.

**Schema-bump invalidation.** On startup (§7.4 Step 2), if
`index.json.schema_version != CURRENT_SCHEMA_VERSION`, both the runtime state
AND the seed are considered invalid. The writer's background reindex (Step 4)
empties the index and runs in full. A seed of a newer version than the binary is refused
like any other newer index. The seed in `/opt/mast-seed` is not re-built —
that's the next image build's job — but it is ignored on this run.

### 13.10 What to Keep from mcp-vector-search (as reference only)

mcp-vector-search is a Python codebase — nothing is reused directly. It serves as a
reference for:

- RRF fusion logic
- Incremental indexing strategy (mtime-based staleness)

### 13.11 Distribution

```
pip install          # not applicable
npm install -g mast-search    # installs CLI + MCP server
```

For the SDD pipeline, mast is installed into the claude-runner Docker image. The
Docker-baked seed index (§13.8) is pre-built into the image layer to avoid a
from-scratch index build inside a task container.

For external developers:

```bash
npm install -g mast-search
mast init .                      # initialise index
claude mcp add mast -- mast serve   # wire into Claude Code
```

There is only one install shape — lexical + declaration-exact search is the whole
product, so no `--no-embeddings`-style variant is needed.

---

## 14. Telemetry & Measurement

The MAST thesis is **chunks not files → fewer tokens per task**. If that claim is
not measurable, the index and the Docker layers that support it are a complexity
budget the project cannot defend. This section
specifies the instrumentation that makes the savings legible to humans (`mast metrics`),
visible to the agent (`mast_efficiency`), and persistent across sessions (the SQLite
`metrics` table).

### 14.1 Goals

- **Defensible savings number.** When asked "is MAST worth it?", produce a chart-backed
  answer with a documented methodology, not a vibe.
- **In-loop agent feedback.** The agent can call `mast_efficiency` to see whether its
  own tool usage was efficient, and self-correct on subsequent tasks.
- **Per-task attribution.** The SDD pipeline (§12) captures one `mast metrics --session`
  snapshot per task so savings can be analysed by task type.
- **Negligible overhead.** Instrumentation must add < 1ms per tool call; write-heavy,
  read-light. The one documented exception is `tokens_full_file_upper_bound` for
  whole-project-scale callers (`mast_project_skeleton`, §14.2): exact tokenization
  alone already exceeds 1ms per file, so this counterfactual is bounded instead by a
  per-call tokenization budget (F8, §14.2) — worst case ~0.7-0.8s on a first call
  against an uncached project, converging toward the < 1ms goal as the cache warms and
  degenerating to true negligible overhead (cache hits only) once fully warm.

### 14.2 The `_stats` Meta Field

Every read tool (`mast_search`, `mast_signature`, `mast_exports`,
`mast_project_skeleton`, `mast_callers`, `mast_dependencies`, `mast_implementors`)
attaches a `_stats` object to its response:

```json
{
  "results": [ /* ... tool-specific shape ... */ ],
  "_stats": {
    "tool": "mast_search",
    "tokens_returned": 412,
    "tokens_full_file_upper_bound": 3187,
    "files_referenced": ["api/services/auth/src/handler.ts", "api/services/auth/src/repository.ts"],
    "efficiency_ratio": 0.871,
    "duration_ms": 38
  }
}
```

- `tokens_returned` — token count of the serialised response body using
  `@anthropic-ai/tokenizer` (see §14.5).
- `tokens_full_file_upper_bound` — sum of `@anthropic-ai/tokenizer` counts over the
  full contents of every unique file referenced in the results. This is the "what
  a naive `Read` of every result file would have cost" counterfactual.
- `efficiency_ratio` — `1 - (tokens_returned / tokens_full_file_upper_bound)`. Always
  in `[0, 1]`. Higher is better.
- `duration_ms` — wall-clock time for the tool call, including JIT staleness
  re-parse if triggered.

**Honest framing.** `tokens_full_file_upper_bound` is explicitly labelled as an upper
bound. A smart agent using `Grep -A 10 -B 10` would have used fewer tokens than the
upper bound but more than MAST — the real saving sits between zero and `efficiency_ratio`.
Reporting the upper bound is defensible because the methodology is documented and
the label is honest. Reporting "X% savings" with no upper-bound qualifier would not
survive scrutiny.

**Implementation status.** `tokens_full_file_upper_bound` is computed — for each
unique file in `files_referenced`, `estimateFullFileBound` (`telemetry/tokenizer.ts`)
reads the file's full contents from the project root and sums `countTokens` over
them, with an mtime-keyed cache so repeated calls against an unchanged file don't
re-tokenize. It previously shipped as an unimplemented stub that always returned 0,
which made `efficiency_ratio` a constant 0 across every recorded row (see the
Promotion Log, 2026-07-15) — that regression is what this fixes.

**Per-call work cap (F8, 2026-08-07).** Reading and tokenizing every referenced file
does not scale to a caller like `mast_project_skeleton`, which references every file
in the project — `estimateFullFileBound` measured ~28s/call on a 1,334-file project,
99% of it here. Beyond a per-call budget (`FULL_FILE_TOKENIZE_BUDGET_PER_CALL = 32`
exact reads per call, cache hits excluded), further cache-miss files are **not** read
or tokenized; they are size-estimated instead, at
`Math.ceil(sizeBytes / BYTES_PER_TOKEN_ESTIMATE)` bytes-per-token
(`BYTES_PER_TOKEN_ESTIMATE = 4`, the standard heuristic for source text) and are not
cached — an estimate must never masquerade as an exact cached count. Successive calls
over the same file set progressively convert estimates to exact, cached counts as the
budget reaches further into the set, converging to fully-exact after enough calls with
zero cache thrash (`FULL_FILE_BOUND_CACHE_LIMIT` raised from 200 to 8192 alongside the
budget — see `telemetry/tokenizer.ts` doc comments). The upper-bound counterfactual was
already explicitly approximate (see "Honest framing" above and §14.5); the size
estimate for budget-exceeding files is an additional, documented layer of the same
approximation, not a departure from it.

### 14.3 The `metrics` Table

Telemetry persists in `graph.db` (same SQLite database as the knowledge graph; one
fewer connection to manage):

```sql
CREATE TABLE IF NOT EXISTS metrics (
  id                              INTEGER PRIMARY KEY,
  tool_name                       TEXT NOT NULL,
  call_timestamp                  REAL NOT NULL,           -- unix epoch seconds (REAL for sub-second precision)
  tokens_returned                 INTEGER NOT NULL,
  tokens_full_file_upper_bound    INTEGER NOT NULL,
  duration_ms                     INTEGER NOT NULL,
  mode                            TEXT,                    -- historical: pre-2026-08-06 rows only ("hybrid"|"lexical"); new rows NULL
  session_id                      TEXT NOT NULL,           -- uuid set at mast serve startup
  status                          TEXT NOT NULL,           -- "ok" | "stale_returned" | "error"
  args_json                       TEXT,                    -- salient tool arguments, capped at 1,000 chars
  results_json                    TEXT,                    -- {file_path, symbol_name} identity pairs, capped at 20 entries
  declex_json                     TEXT                     -- ranker D fire telemetry (mast_search only), NULL when D silent
);

CREATE INDEX IF NOT EXISTS idx_metrics_timestamp ON metrics(call_timestamp);
CREATE INDEX IF NOT EXISTS idx_metrics_tool      ON metrics(tool_name);
CREATE INDEX IF NOT EXISTS idx_metrics_session   ON metrics(session_id);

CREATE TABLE IF NOT EXISTS metrics_daily (
  -- Pre-aggregated rollup; populated by `mast metrics --rollup`.
  day                             TEXT PRIMARY KEY,        -- ISO date, e.g. "2026-05-13"
  tool_name                       TEXT NOT NULL,
  calls                           INTEGER NOT NULL,
  tokens_returned_total           INTEGER NOT NULL,
  tokens_full_file_total          INTEGER NOT NULL,
  avg_duration_ms                 REAL NOT NULL,
  PRIMARY KEY (day, tool_name)
);
```

**Writes are non-blocking.** `metrics.ts` enqueues writes on a per-tick batch
(flushed every 1s or every 100 rows, whichever comes first) so the metrics path
never blocks a tool response. Worst-case data loss on abrupt container exit is one
flush window's worth of rows; acceptable for a savings metric.

**Argument/result identity columns (`args_json`, `results_json`).** Added additively
(`ALTER TABLE metrics ADD COLUMN`, same precedent as `edges.resolution`/`call_line`/
`context` — no `CURRENT_SCHEMA_VERSION` bump) to make the "linked chain" measurable:
did a later `mast_signature`/`mast_exports`/`mast_callers` call target a symbol or
file that an earlier `mast_search` returned in the same session? This was the missing
instrumentation the `mast_capsule` v2 hold identified (Promotion Log, 2026-07-15) —
without it, a capsule chain-rate measurement can only be an argument-blind upper
bound. `args_json` carries the salient tool arguments (query + filters for search;
symbol and/or file_path for signature/exports/callers), capped at 1,000 characters;
`results_json` carries the tool's returned `{file_path, symbol_name}` identity pairs
in rank order, capped at 20 entries. Both caps are stated honestly in the payload
when hit (`_truncated`) rather than silently cut. Wired for `mast_search`,
`mast_signature`, `mast_exports`, and `mast_callers` — the chain-analysis tools the
capsule decision depends on; both columns are `NULL` for every other tool and for
rows recorded before this migration.

**`declex_json` (F18 D-fire telemetry — M2 decision memo condition 3).** Added
via the same additive `ALTER TABLE` precedent (no schema bump). Populated only
on `mast_search` calls where ranker D (§7.3) actually fired; `NULL` when D was
silent, when `declaration_exact_ranker` is off, for every other tool, and for
pre-migration rows. Shape: `{fired: true, top_match_channel: "full"|"segment",
candidate_count, window_effects: [{chunk_id, symbol_name, rank_with_d,
rank_without_d}], _truncated?}`. `window_effects` is a dual-fusion diff computed
in-memory per call — the fused (pre-dedup) rank of each affected chunk with D's
list included vs excluded from RRF; ranks are the actual positions in each list
(`null` only when the chunk is absent from that list entirely, e.g. a D-only
anchor has `rank_without_d: null`), capped at 10 entries with a top-level
`_truncated` count. This column is the input signal for the F18 kill-switch and
the M2 re-entry criteria: fire rate on real queries, and whether D demotes
in-window targets, are both answerable from it without re-instrumenting.

### 14.4 Rotation Policy

A 5K-file repo with ~50 tool calls per task × ~30 tasks per day produces ~1,500
metrics rows per day. The table needs rotation to keep `SUM()` queries fast.

- `mast metrics --rollup` (run weekly via a cron-style hook, or manually): rolls up
  rows older than `--keep-days` (default 7). `metrics_daily` counts every call as it is made, so only
  the raw rows are deleted, and the summaries read those days from it (D388).
- `mast metrics --vacuum`: deletes daily totals older than `--keep-days` (default 90).
- The rollup is non-destructive at the daily level: 90-day or 1-year historical
  analysis still works against `metrics_daily`.

### 14.5 Tokenizer Choice

`@anthropic-ai/tokenizer` (`^0.0.4`) counts `tokens_returned` and
`tokens_full_file_upper_bound` — but it is **approximate, not ground truth**.
The package implements the Claude 2-era tokenizer, and Anthropic never
published the Claude 3+ vocabularies, so absolute counts drift for every model
that actually consumes MAST output today.

```typescript
import { countTokens } from "@anthropic-ai/tokenizer";
const n = countTokens(responseBodyAsString);
```

**Why this is still the right mechanism.** §14.2's headline number is the
savings *ratio*, and both its numerator and denominator are counted with the
same tokenizer — the per-count error mostly cancels, so the ratio is robust
even though the absolute counts are not. The same honesty rule that governs
the upper-bound counterfactual (§14.2) applies here: report the limitation,
don't paper over it.

**The label.** The active tokenizer is reported verbatim in `mast_efficiency`'s
`tokenizer` field and in `mast metrics`'s footer as:

```
@anthropic-ai/tokenizer (claude-2 era, approximate for current models)
```

The string has one definition (`TOKENIZER_LABEL` in `src/telemetry/tokenizer.ts`)
that every consumer reads, so the wording cannot drift between surfaces.

**Future seams (not implemented).** An exact mode via the Anthropic API's
`count_tokens` endpoint (opt-in, requires an API key) and a `tiktoken
cl100k_base` fallback for non-Claude consumers are both documented options;
neither ships today, and if either is added the reported label must change to
match the active counter.

### 14.6 CLI: `mast metrics`

```
Usage: mast metrics [options]

Options:
  --since <duration>   e.g. "1h", "24h", "7d", "30d" (default: 7d)
  --by-tool            Break down by tool_name (default: true)
  --rollup             Aggregate rows older than --keep-days into metrics_daily, then delete raw rows
  --vacuum             Delete daily roll-up rows older than --keep-days
  --keep-days <n>      Retention days for --rollup / --vacuum (default: 7 for rollup, 90 for vacuum)
  --locks              Summarize structure-lock hold/wait timing by caller (D6) — reads
                        store/lockMetrics.ts's `<state_dir>/lock-metrics.jsonl`; does not
                        touch graph.db. Prints "No lock metrics recorded." (exit 0) when
                        the file is missing or empty; malformed lines are skipped and
                        counted, never fatal.
  --json               Machine-readable output
  --state-dir <dir>    State directory override
```

Sample output (`mast metrics --since 7d --by-tool`):

```
Tool                    Calls   Tokens    Avg ms   p50 ms   p95 ms   Efficiency
──────────────────────────────────────────────────────────────────────────────
mast_search              1,847   742,103    41.2      32       89        87.4%
mast_signature             912    91,820    18.7      15       47        95.6%
mast_exports               408    33,041    12.4      10       31        96.3%
mast_project_skeleton      127     8,209     9.1        8       22        98.0%
mast_callers               321    42,118    22.5       19       58        95.7%
mast_dependencies          156    12,047    14.0       11       35        97.6%
mast_implementors           88     6,213    10.8        9       26        96.9%

Tokenizer: @anthropic-ai/tokenizer (claude-2 era, approximate for current models)
```

`p50`/`p95` (D6 — `adr/009-2026-08-10-measurement-harness.md`) are nearest-rank percentiles (sort
ascending, take the value at rank `ceil(P/100 * N)`, no interpolation) computed in JS
over the window's raw `duration_ms` values — `--by-tool`'s existing `Avg ms` column
alone hides tail latency (this is the column that would have caught F8's 28 s
outlier). `--json` emits the same rows as an array, each carrying
`p50_duration_ms`/`p95_duration_ms` alongside the existing `avg_duration_ms`. Both are null (`-` in
the table) for a tool whose raw rows have all been rolled up.

Sample output (`mast metrics --locks`):

```
Caller          Count  Hold p50  Hold p95  Hold max  Wait p50  Wait p95  Wait max  Failed
────────────────────────────────────────────────────────────────────────────────────────
index-run          42        18        47        61         2         6         9       0
jit-staleness      301        1         4         9         0         1         3       2

Warning: skipped 1 malformed line(s) in lock-metrics.jsonl.
```

`Hold *` comes from `LockEvent`'s `released.holdMs`; `Wait *` from `acquired.waitMs`;
`Failed` counts `failed` events (acquisition attempts that exhausted retries). The
malformed-line warning only appears when at least one JSONL line failed to parse or
didn't match the `LockEvent` shape — those lines are skipped, never fatal.

### 14.7 SDD Pipeline Integration

The SDD task pipeline (§12) adds one step to its task wrap-up:

```yaml
# packages/workbench/sdd/flows/strategies/task-pipeline/run-task.yaml (excerpt)
- execute-command:
    name: capture_mast_metrics
    cmd: mast metrics --session --json > {task_history_dir}/mast-metrics.json
    run_after: [implement_task, review_task]
```

This produces one `mast-metrics.json` per task in the per-task history directory.
Retrospective analysis ("does MAST save more on bug fixes than on feature additions?")
becomes a `jq` over those files, not a re-run of the entire pipeline.

### 14.8 Agent Feedback Loop

The `mast_efficiency` MCP tool (§9) exposes `_stats` aggregates back to the agent
within the conversation. The implement-task prompt (§12) instructs:

> Near the end of your task, call `mast_efficiency { "scope": "session" }`. If
> `efficiency_ratio < 0.30`, you have been reading more than you should — prefer
> `mast_search` over `Read` for the next task. If `efficiency_ratio > 0.85`, you
> are using MAST well; keep going.

This is the load-bearing reason for `mast_efficiency`'s existence as an MCP tool
rather than a CLI-only command: **the instrumentation has to have at least one
consumer inside the agent loop**, or it rots from disuse.

### 14.9 What Is Deliberately Not Measured

- **Latency p99.** Tool call duration is captured per-row, but no SLA is asserted
  on it. Latency optimisation comes after the savings thesis is validated.
- **Per-user / per-agent attribution.** v1 has one agent per `mast serve` session;
  multi-tenancy is out of scope.
