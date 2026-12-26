import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { MastConfig } from '../ast/types.js';
import { ConfigEnvSchema } from '../env.js';
import { DEFAULT_FILE_EXTENSIONS, DEFAULT_STATE_DIR } from './defaults.js';
import { normalizeDotDirs } from '../indexer/scope.js';
import { UserError } from '../user-error.js';
import { ensureStateDir, replaceJsonFile } from './state-dir.js';

// 1.8.0 (2026-12-25): what a file is read as changed, in ways no column shows:
// unnamed default exports, every name of a `const` statement, JSX in `.js`,
// names in any alphabet, code fences in lists (D360-D364, D372, D373, D380).
// `files.partly_read` marks a file the parser could not read all of (D381).
//
// 1.7.0 (2026-12-25): `module_augmentations` has a row for a `declare module`
// block that leads to no file, and the specifier of each (D354). An index
// without them never learns that the file was added.
//
// 1.6.0 (2026-12-23): `chunk_fts` reads its text from `chunks` and keeps no copy
// (T-22). `chunks` gained the key it is read by, so an old table cannot be used.
//
// 1.5.0 (2026-12-23): `files` holds the size, ctime and content hash each file
// was read at (ADR 024). A row without them cannot tell an edit that kept the
// mtime from no edit, and a new worktree's index is made by comparing hashes.
//
// 1.4.0 (2026-10-08): what the graph holds changed, in ways no column shows.
// `reexport_aliases` has a row per `export { a as b }` and repair relies on it
// (D112): an index built before has none, and there a change to `a` never
// reaches the files importing `b`. `imports.aliases` is new, and the graph
// fixes of October 2026 (docs/defects/LEDGER.md, up to D112) changed which
// edges and star rows a file gets. A file is only re-written when it changes,
// so without the bump an old index keeps its old rows for every file nobody
// edits, and answers from them. A method of an interface has a row of its
// own since 2026-10-10, under the same number: 1.4.0 was in no release, and
// an index of 1.3.0 is rebuilt.
//
// 1.3.0 (F5, Stage 3): identifier_fts rows now carry QUALIFIED compound
// strings ("Class.method") appended after the bare-identifier bag — see
// ast/extractors/typescript.ts's `appendQualifiedCompounds` and MAST_SPEC.md
// §6.3. This is a CONTENT-format change to an already-existing column, not a
// new column, so a schema-diff check would not catch it: an old index's
// identifier_fts rows lack the compounds entirely, and `searchIdentifiers`'
// phrase query for a qualified method name would silently keep returning []
// against that stale state — exactly the class of wrong-version hazard §7.4's
// migration guard exists for (a confidently-empty answer, not an error).
// Bumping forces the §7.4 Step 2 wipe-and-full-reindex path, verified by
// mcp/__tests__/startup.test.ts's schema-mismatch coverage; the Docker seed
// (§7.4) picks up the new format automatically on its next build since it
// reindexes from a version-tagged image rather than reusing a mounted volume.
//
// 1.2.0: chunks moved from chunks.lance to a `chunks` table inside graph.db
// (M1, eval/GITNEXUS_COMPARISON.md §15.1) — the on-disk shape changed (a new
// SQLite table plus the retired Lance chunk table) so old state must not be
// read by code expecting the new layout. Per the never-shipped constraint
// (no customers, no migration data to preserve) the §7.4 Step 2 wipe-and-full-
// reindex path is the correct and sufficient handling, verified by
// mcp/__tests__/startup.test.ts's schema-mismatch coverage.
//
// 1.1.0: vectors.lance gained a `content_hash` column so re-embedding is keyed
// on chunk content, not just chunk_id (H1). A bump forces the §7.4 Step 2 wipe
// so an old vectors table (without the column) is rebuilt rather than read.
export const CURRENT_SCHEMA_VERSION = '1.8.0';

const DEFAULTS: MastConfig = {
  state_dir: DEFAULT_STATE_DIR,
  project_root: '.',
  // See defaults.ts for why this list lives outside config.ts.
  file_extensions: DEFAULT_FILE_EXTENSIONS,
  // Build output, dependencies, and tests. `.mast/**` excludes this tool's own
  // state directory, which is the one path guaranteed to exist in every project
  // that runs it. (`.kluster/**` sat here until 2026-08-19 — a leftover from the
  // repository mast was extracted from, meaningless to any other consumer.)
  exclude_patterns: [
    '**/node_modules/**',
    '**/dist/**',
    '**/build/**',
    '**/coverage/**',
    '**/.next/**',
    '**/.turbo/**',
    '.mast/**',
    '**/*.test.ts',
    '**/*.spec.ts',
  ],
  // Opt-in, never a default: a dot directory is as likely to hold editor history
  // or a second checkout of the same source as anything worth searching (ADR 018).
  include_dot_dirs: [],
  respect_gitignore: false,
  rrf_k: 60,
  declaration_exact_ranker: true,
  chunk_split_threshold: 100,
  context_lines: 3,
  markdown_heading_depth: 2,
};

export interface ResolvedConfig extends MastConfig {
  /** Absolute path to the state directory. */
  readonly resolved_state_dir: string;
  /** Absolute path to the project root. */
  readonly resolved_project_root: string;
  /**
   * Which layer supplied `resolved_state_dir`, as a phrase for an error message:
   * the flag, the environment variable, the config file by name, or the default.
   *
   * A path key like the two above, and recorded for the same reason: a state
   * directory that turns out to be unusable is only actionable if the reader is
   * told where it came from, and the precedence chain that produced it is not
   * visible from the value (D279).
   */
  readonly state_dir_source: string;
}

export interface ResolveConfigOptions {
  /** Absolute or relative path to project root (default: cwd). */
  projectRoot?: string;
  /**
   * Overrides state_dir from config file.
   * Falls back to MAST_STATE_DIR env var, then mast.config.json, then default.
   */
  stateDirOverride?: string;
  /**
   * Explicit override for `file_extensions` (F9, `mast init --extensions`).
   * Highest priority in the config merge — wins over `mast.config.json` and
   * any persisted `<state_dir>/config.json`.
   */
  extensions?: readonly string[];
  /**
   * Explicit override for `exclude_patterns` (F9, `mast init --exclude`).
   * Same priority as `extensions`.
   */
  excludePatterns?: readonly string[];
}

// F9 (Stage 3.5, eval/GITNEXUS_COMPARISON.md M3): the keys a caller may
// customise, as opposed to the path keys (`state_dir`, `project_root`,
// `resolved_state_dir`, `resolved_project_root`) that describe WHERE this
// resolution is running, not WHAT it configures. Used by
// `pickStateConfigCustomization` below to build an explicit picked-keys
// merge — never a spread-minus-deletes — so a path key can never leak in
// through this list by omission.
const CUSTOMIZATION_KEYS = [
  'file_extensions',
  'exclude_patterns',
  'include_dot_dirs',
  'respect_gitignore',
  'rrf_k',
  'declaration_exact_ranker',
  'chunk_split_threshold',
  'context_lines',
  'markdown_heading_depth',
] as const;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

const isFiniteNumber = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);

// A line count: 0 or less splits a section into chunks of no lines without end,
// and \`mast index\` ran out of heap (exit 134, D264).
const isLineCount = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 1;

/**
 * The type each key of `mast.config.json` must have, and how the message says
 * it. `include_dot_dirs` is checked after the merge, where its entries are
 * normalised too. A key not listed is let through unread: a config written for
 * an older mast may still carry one.
 */
const PROJECT_CONFIG_SHAPES: readonly (readonly [key: keyof MastConfig, isValid: (value: unknown) => boolean, expected: string])[] = [
  ['state_dir', (value) => typeof value === 'string', 'a path'],
  ['file_extensions', isStringArray, 'an array of extensions, such as [".ts", ".md"]'],
  ['exclude_patterns', isStringArray, 'an array of glob patterns, such as ["**/docs/**"]'],
  ['rrf_k', isFiniteNumber, 'a number'],
  ['respect_gitignore', (value) => typeof value === 'boolean', 'true or false'],
  ['declaration_exact_ranker', (value) => typeof value === 'boolean', 'true or false'],
  ['chunk_split_threshold', isLineCount, 'a whole number of 1 or more'],
  ['context_lines', isFiniteNumber, 'a number'],
  ['markdown_heading_depth', isFiniteNumber, 'a number'],
];

/**
 * `parsed` as a project config, once each key it sets has the type the code
 * reads it as. Before this only \`include_dot_dirs\` was checked: a string
 * \`exclude_patterns\` made the walk throw a TypeError, and \`mast index\` caught
 * it and indexed with no excludes at all, exiting 0 (D236).
 *
 * @throws UserError naming `configFile` and the first key of the wrong type.
 */
function validateProjectConfig(parsed: unknown, configFile: string): Partial<MastConfig> {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new UserError(`${configFile} must be a JSON object, such as {"exclude_patterns": ["**/docs/**"]}`);
  }
  // Narrowed from unknown by the check above; each key read is checked below.
  const record = parsed as Record<string, unknown>;
  for (const [key, isValid, expected] of PROJECT_CONFIG_SHAPES) {
    if (key in record && !isValid(record[key])) throw new UserError(`${configFile}: ${key} must be ${expected}`);
  }
  return record;
}

/**
 * Picks ONLY the customisation keys out of a persisted `<state_dir>/config.json`
 * — never `state_dir`/`project_root`/`resolved_state_dir`/`resolved_project_root`.
 *
 * WHY this matters (path-portability hazard): `writeStateConfig` persists a
 * full `ResolvedConfig`, including ABSOLUTE paths resolved in a PREVIOUS
 * process. The SDD pipeline mounts the same workspace volume at different
 * container paths across runs, so an absolute path loaded back from a
 * previous container would silently resolve `resolved_state_dir` /
 * `resolved_project_root` to a location that doesn't exist (or worse, exists
 * but belongs to an unrelated project) in THIS container. Every path field
 * in the returned `ResolvedConfig` must always come from the CURRENT
 * resolution — never from disk.
 *
 * Unlike `mast.config.json` (see the precedent comment on `resolveConfig`
 * below, which trusts a plain `JSON.parse` cast because that file is
 * developer-authored and colocated with source control), a state
 * config.json is machine-written but crosses a trust boundary of its own —
 * an arbitrary file on disk that could be stale, foreign, or hand-edited.
 * Each picked key is minimally validated by shape (string array / number /
 * boolean) rather than trusted on cast; a key that fails validation is
 * dropped so DEFAULTS (or a lower-priority layer) fills it in instead of a
 * malformed value silently propagating.
 */
function pickStateConfigCustomization(source: Partial<MastConfig> | null): Partial<MastConfig> {
  if (source === null) return {};

  // `MastConfig`'s fields are `readonly` (immutable once constructed), but
  // this function BUILDS one field at a time — a mutable local view keeps
  // the assignments below straightforward. The returned value still exposes
  // the standard `Partial<MastConfig>` (readonly) shape to callers.
  const picked: { -readonly [K in keyof MastConfig]?: MastConfig[K] } = {};
  if (isStringArray(source.file_extensions)) picked.file_extensions = source.file_extensions;
  if (isStringArray(source.exclude_patterns)) picked.exclude_patterns = source.exclude_patterns;
  if (isStringArray(source.include_dot_dirs)) picked.include_dot_dirs = source.include_dot_dirs;
  if (typeof source.rrf_k === 'number') picked.rrf_k = source.rrf_k;
  if (typeof source.respect_gitignore === 'boolean') picked.respect_gitignore = source.respect_gitignore;
  if (typeof source.declaration_exact_ranker === 'boolean') {
    picked.declaration_exact_ranker = source.declaration_exact_ranker;
  }
  if (typeof source.chunk_split_threshold === 'number') picked.chunk_split_threshold = source.chunk_split_threshold;
  if (typeof source.context_lines === 'number') picked.context_lines = source.context_lines;
  if (typeof source.markdown_heading_depth === 'number') {
    picked.markdown_heading_depth = source.markdown_heading_depth;
  }

  // Safety net for the path-portability rule above: fails loudly if a future
  // edit to this function ever assigns a key outside CUSTOMIZATION_KEYS (e.g.
  // a path key re-added by accident) instead of silently reintroducing the
  // shared-volume hazard this function exists to prevent.
  for (const key of Object.keys(picked)) {
    if (!(CUSTOMIZATION_KEYS as readonly string[]).includes(key)) {
      throw new Error(`pickStateConfigCustomization: unexpected key "${key}" outside CUSTOMIZATION_KEYS`);
    }
  }

  return picked;
}

/**
 * Resolve the active MAST configuration.
 *
 * State-directory priority order (highest to lowest) — unchanged by F9,
 * because the state dir must be resolved BEFORE the persisted state config
 * can be loaded from inside it:
 * 1. `stateDirOverride` (CLI `--state-dir` flag)
 * 2. `MAST_STATE_DIR` environment variable
 * 3. `state_dir` key in `mast.config.json`
 * 4. Built-in default (`.mast`)
 *
 * `include_dot_dirs` is validated and normalised here (`normalizeDotDirs`).
 *
 * @throws UserError when `mast.config.json` is not a JSON object, a key it sets has
 * the wrong type, or `include_dot_dirs` is not a string array, and its subclass
 * InvalidDotDirError for an entry that is rejected.
 *
 * Priority order for every other config key (highest to lowest):
 * 1. Explicit overrides passed to this function (`extensions`/`excludePatterns`
 *    — CLI `mast init --extensions`/`--exclude`, F9)
 * 2. `mast.config.json` in `projectRoot`
 * 3. Persisted `<resolved_state_dir>/config.json` (F9 — previously write-only
 *    dead state; see `pickStateConfigCustomization` for why only the
 *    customisation keys are taken from it, never the path keys)
 * 4. Built-in defaults
 */
export function resolveConfig(options: ResolveConfigOptions = {}): ResolvedConfig {
  const resolvedProjectRoot = resolve(options.projectRoot ?? process.cwd());
  const configFile = join(resolvedProjectRoot, 'mast.config.json');

  // Never-shipped ⇒ no back-compat (IMPLEMENTATION_PLAN.md Stage 7 decision
  // 2): a `mast.config.json` written before Stage 7.2 may still carry the
  // removed embedding-model / Transformers.js cache-dir config keys. Each key
  // this code reads is checked for its type (`validateProjectConfig`, D236);
  // those extra keys ride along on `fileConfig`/`merged` unread — the spread
  // below never looks them up, and `writeStateConfig` re-persisting `merged`
  // via `JSON.stringify` carries them along harmlessly too.
  let fileConfig: Partial<MastConfig> = {};
  if (existsSync(configFile)) {
    const raw = readFileSync(configFile, 'utf-8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      throw new UserError(`${configFile} is not valid JSON: ${err.message}`);
    }
    fileConfig = validateProjectConfig(parsed, configFile);
  }

  // State dir chain is resolved first and independently of the customisation
  // merge below — see the priority-order doc comment above.
  const { MAST_STATE_DIR: envStateDir } = ConfigEnvSchema.parse(process.env);
  const stateDir = options.stateDirOverride ?? envStateDir ?? fileConfig.state_dir ?? DEFAULTS.state_dir;
  const resolvedStateDir = resolve(resolvedProjectRoot, stateDir);
  // Which layer won, said the way an error message would say it. Recorded rather
  // than recomputed by a caller: the chain is one place, and a second reader of
  // it would be a second producer of the same answer (D279).
  const stateDirSource =
    options.stateDirOverride !== undefined
      ? 'the --state-dir flag'
      : envStateDir !== undefined
        ? 'the MAST_STATE_DIR environment variable'
        : fileConfig.state_dir !== undefined
          ? `the state_dir key in ${configFile}`
          : 'the built-in default (.mast)';

  const stateConfig = pickStateConfigCustomization(loadStateConfig(resolvedStateDir));

  const cliOverrides: Partial<MastConfig> = {
    ...(options.extensions !== undefined ? { file_extensions: options.extensions } : {}),
    ...(options.excludePatterns !== undefined ? { exclude_patterns: options.excludePatterns } : {}),
  };

  const merged: MastConfig = { ...DEFAULTS, ...stateConfig, ...fileConfig, ...cliOverrides };

  // Validated after the merge, as the saved config can supply it. A malformed entry here does not fail
  // loudly by itself: the walker would hand it to fast-glob as a pattern, which
  // matches nothing and reports nothing, and the directory the user asked for
  // stays out of the index with `index_fresh: true`.
  const includeDotDirs: unknown = merged.include_dot_dirs;
  if (!isStringArray(includeDotDirs)) {
    throw new UserError(
      `${configFile}: include_dot_dirs must be an array of directory paths, such as [".agents"]`,
    );
  }
  // The saved config supplies the key when the project file leaves it out, so
  // the message names whichever file the entries came from.
  const includeDotDirsSource =
    fileConfig.include_dot_dirs === undefined && stateConfig.include_dot_dirs !== undefined
      ? join(resolvedStateDir, 'config.json')
      : configFile;

  return {
    ...merged,
    include_dot_dirs: normalizeDotDirs(includeDotDirs, includeDotDirsSource),
    state_dir: stateDir,
    project_root: resolvedProjectRoot,
    resolved_state_dir: resolvedStateDir,
    state_dir_source: stateDirSource,
    resolved_project_root: resolvedProjectRoot,
  };
}

/**
 * Refuses a project root that is not a directory. Commands that write call this
 * before they write anything: fast-glob walks a missing root as an empty one and
 * `mkdir -p` creates it, so a mistyped path would otherwise be indexed as a
 * project with no files, exit 0, and leave a state directory behind.
 *
 * @throws UserError naming the path.
 */
export function assertProjectRootIsDirectory(config: Pick<ResolvedConfig, 'resolved_project_root'>): void {
  if (statSync(config.resolved_project_root, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new UserError(`project root ${config.resolved_project_root} is not a directory`);
  }
}

/**
 * Load a previously-written config.json from the state directory.
 * Returns null if the file does not exist.
 */
export function loadStateConfig(stateDir: string): Partial<MastConfig> | null {
  const configPath = join(stateDir, 'config.json');
  if (!existsSync(configPath)) return null;
  return JSON.parse(readFileSync(configPath, 'utf-8')) as Partial<MastConfig>;
}

/** Write the resolved config to `<stateDir>/config.json`. */
export function writeStateConfig(stateDir: string, config: ResolvedConfig): void {
  ensureStateDir(stateDir);
  replaceJsonFile(join(stateDir, 'config.json'), config);
}
