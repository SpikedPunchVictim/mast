// F18 kill-switch (M2 decision memo condition 3) — `declaration_exact_ranker`
// defaults to true in the product config layer (DEFAULTS), and a project's
// `mast.config.json` can override it to false. No dedicated config test file
// existed before this Stage 6.2 task; this one follows the `mast.config.json`
// override fixture convention already used by
// `indexer/__tests__/reembed.test.ts` (mkdtempSync + writeFileSync +
// `resolveConfig({ projectRoot })`).

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { assertProjectRootIsDirectory, resolveConfig, writeStateConfig, type ResolvedConfig } from '../config.js';
import { UserError } from '../../user-error.js';

describe('resolveConfig — declaration_exact_ranker (F18 kill-switch)', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  it('defaults to true when no mast.config.json overrides it', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-declex-'));
    const config = resolveConfig({ projectRoot: tmpDir });
    expect(config.declaration_exact_ranker).toBe(true);
  });

  it('mast.config.json can override the default to false', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-declex-'));
    writeFileSync(join(tmpDir, 'mast.config.json'), JSON.stringify({ declaration_exact_ranker: false }));
    const config = resolveConfig({ projectRoot: tmpDir });
    expect(config.declaration_exact_ranker).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// resolveConfig — tolerates config keys removed by Stage 7
//
// IMPLEMENTATION_PLAN.md "Stage 7: Vector-store deletion" decision 2: a
// `mast.config.json` written before Stage 7.2 may still carry the removed
// embedding-model / Transformers.js cache-dir keys. Never-shipped means no
// migration path is owed — the file must simply keep loading.
// ---------------------------------------------------------------------------

describe('resolveConfig — tolerates config keys Stage 7 removed', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  it('loads a pre-Stage-7.2 mast.config.json without throwing, applying defaults for the rest', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-old-keys-'));
    writeFileSync(
      join(tmpDir, 'mast.config.json'),
      JSON.stringify({
        embedding_model: 'jinaai/jina-embeddings-v2-base-code',
        transformers_cache_dir: '/opt/transformers-cache',
      }),
    );

    expect(() => resolveConfig({ projectRoot: tmpDir })).not.toThrow();
    const config = resolveConfig({ projectRoot: tmpDir });
    // The removed keys don't override anything real — DEFAULTS still apply
    // to every field the current MastConfig actually declares.
    expect(config.rrf_k).toBe(60);
    expect(config.declaration_exact_ranker).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// F9 (Stage 3.5, eval/GITNEXUS_COMPARISON.md M3): `mast init --extensions` /
// `--exclude` are honoured, and the persisted `<state_dir>/config.json` is
// now READ, not just written. Priority order, highest first: explicit CLI
// overrides (`extensions`/`excludePatterns` options) > `mast.config.json` in
// projectRoot > persisted `<state_dir>/config.json` > built-in defaults.
// ---------------------------------------------------------------------------

/** Builds a fixture ResolvedConfig for `writeStateConfig` — only the fields a test cares about differ from DEFAULTS. */
function fixtureResolvedConfig(overrides: Partial<ResolvedConfig>): ResolvedConfig {
  return {
    state_dir: '.mast',
    project_root: '.',
    file_extensions: ['.ts'],
    exclude_patterns: [],
    include_dot_dirs: [],
    respect_gitignore: false,
    rrf_k: 60,
    declaration_exact_ranker: true,
    chunk_split_threshold: 100,
    context_lines: 3,
    markdown_heading_depth: 2,
    resolved_state_dir: '/nonexistent',
    resolved_project_root: '/nonexistent',
    state_dir_source: 'this test fixture',
    ...overrides,
  };
}

describe('resolveConfig — explicit extensions/excludePatterns overrides (F9)', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  it('extensions option overrides file_extensions exactly', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-ext-override-'));
    const config = resolveConfig({ projectRoot: tmpDir, extensions: ['.py'] });
    expect(config.file_extensions).toEqual(['.py']);
  });

  it('excludePatterns option overrides exclude_patterns exactly', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-exclude-override-'));
    const config = resolveConfig({ projectRoot: tmpDir, excludePatterns: ['**/skipme.ts'] });
    expect(config.exclude_patterns).toEqual(['**/skipme.ts']);
  });
});

describe('resolveConfig — persisted state config layer (F9)', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  it('picks up custom file_extensions from a previously-written state config.json', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-state-layer-'));
    const stateDir = join(tmpDir, '.mast');
    writeStateConfig(
      stateDir,
      fixtureResolvedConfig({
        file_extensions: ['.py'],
        resolved_state_dir: stateDir,
        resolved_project_root: tmpDir,
      }),
    );

    const config = resolveConfig({ projectRoot: tmpDir });

    expect(config.file_extensions).toEqual(['.py']);
  });

  it('mast.config.json wins over the persisted state config', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-state-layer-'));
    const stateDir = join(tmpDir, '.mast');
    writeStateConfig(
      stateDir,
      fixtureResolvedConfig({
        file_extensions: ['.py'],
        resolved_state_dir: stateDir,
        resolved_project_root: tmpDir,
      }),
    );
    writeFileSync(join(tmpDir, 'mast.config.json'), JSON.stringify({ file_extensions: ['.rs'] }));

    const config = resolveConfig({ projectRoot: tmpDir });

    expect(config.file_extensions).toEqual(['.rs']);
  });

  it('explicit overrides win over both mast.config.json and the persisted state config', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-state-layer-'));
    const stateDir = join(tmpDir, '.mast');
    writeStateConfig(
      stateDir,
      fixtureResolvedConfig({
        file_extensions: ['.py'],
        resolved_state_dir: stateDir,
        resolved_project_root: tmpDir,
      }),
    );
    writeFileSync(join(tmpDir, 'mast.config.json'), JSON.stringify({ file_extensions: ['.rs'] }));

    const config = resolveConfig({ projectRoot: tmpDir, extensions: ['.go'] });

    expect(config.file_extensions).toEqual(['.go']);
  });
});

// ---------------------------------------------------------------------------
// Path-portability (F9 mandate): the SDD pipeline mounts the same workspace
// volume at different container paths, so a persisted config.json's absolute
// `state_dir`/`project_root`/`resolved_state_dir`/`resolved_project_root`
// from a PREVIOUS container must never be merged back in — only the current
// resolution's paths are trustworthy. Verified here by pointing the
// persisted file at an absolute path that does not exist on this machine at
// all; if the merge ever picked it up, resolveConfig's own path fields would
// echo the nonexistent path.
// ---------------------------------------------------------------------------

describe('resolveConfig — never merges path keys from persisted state config (F9)', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  it('resolved paths come from the current resolution, never the persisted file', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-path-portability-'));
    const stateDir = join(tmpDir, '.mast');
    const stalePath = '/nonexistent-container-mount/from-a-different-container/.mast';
    writeStateConfig(
      stateDir,
      fixtureResolvedConfig({
        state_dir: stalePath,
        project_root: stalePath,
        resolved_state_dir: stalePath,
        resolved_project_root: stalePath,
      }),
    );

    const config = resolveConfig({ projectRoot: tmpDir });

    expect(config.resolved_state_dir).toBe(stateDir);
    expect(config.resolved_project_root).toBe(tmpDir);
    expect(config.resolved_state_dir).not.toContain('nonexistent-container-mount');
    expect(config.resolved_project_root).not.toContain('nonexistent-container-mount');
  });
});

// ---------------------------------------------------------------------------
// resolveConfig — include_dot_dirs (ADR 018)
//
// The key is validated on the way in because a malformed entry does not fail
// by itself: fast-glob takes it as a pattern that matches nothing, and the
// directory stays out of an index that reports itself fresh.
// ---------------------------------------------------------------------------

describe('resolveConfig — include_dot_dirs', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  function resolveWith(fileConfig: Record<string, unknown>): ResolvedConfig {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-dot-'));
    writeFileSync(join(tmpDir, 'mast.config.json'), JSON.stringify(fileConfig));
    return resolveConfig({ projectRoot: tmpDir });
  }

  it('defaults to no dot directories', () => {
    expect(resolveWith({}).include_dot_dirs).toEqual([]);
  });

  it('returns the entries normalised', () => {
    expect(resolveWith({ include_dot_dirs: ['./.agents/'] }).include_dot_dirs).toEqual(['.agents']);
  });

  it('rejects an entry that is not a directory inside the project', () => {
    expect(() => resolveWith({ include_dot_dirs: ['../.agents'] })).toThrow(/leaves the project root/);
  });

  it('rejects a value that is not an array, naming the config file', () => {
    expect(() => resolveWith({ include_dot_dirs: '.agents' })).toThrow(/mast\.config\.json: include_dot_dirs must be an array/);
  });

  it('names mast.config.json when the rejected entry came from it', () => {
    expect(() => resolveWith({ include_dot_dirs: ['docs'] })).toThrow(/mast\.config\.json: include_dot_dirs: "docs"/);
  });

  /**
   * The saved config supplies the key when the project file leaves it out, so a
   * rejected entry can come from a file the user never edited. The message has
   * to point there, or they search `mast.config.json` for an entry it lacks.
   */
  it('names the saved state config when the rejected entry came from it', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-dot-'));
    const first = resolveConfig({ projectRoot: tmpDir });
    writeStateConfig(first.resolved_state_dir, { ...first, include_dot_dirs: ['docs'] });

    expect(() => resolveConfig({ projectRoot: tmpDir })).toThrow(/\.mast\/config\.json: include_dot_dirs: "docs"/);
  });

  it('reads the key back from a persisted state config', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-dot-'));
    const first = resolveConfig({ projectRoot: tmpDir });
    writeStateConfig(first.resolved_state_dir, { ...first, include_dot_dirs: ['.agents'] });

    expect(resolveConfig({ projectRoot: tmpDir }).include_dot_dirs).toEqual(['.agents']);
  });
});

// ---------------------------------------------------------------------------
// UserError: what the user got wrong, as opposed to what mast got wrong.
// The CLI prints these as one line; anything else keeps its stack trace.
// ---------------------------------------------------------------------------

describe('resolveConfig — errors the user can fix are UserErrors', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  function resolveWithRaw(raw: string): ResolvedConfig {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-config-error-'));
    writeFileSync(join(tmpDir, 'mast.config.json'), raw);
    return resolveConfig({ projectRoot: tmpDir });
  }

  it.each([
    ['a rejected include_dot_dirs entry', '{"include_dot_dirs":[".agents/*"]}'],
    ['an include_dot_dirs that is not an array', '{"include_dot_dirs":".agents"}'],
    ['a mast.config.json that is not JSON', '{"include_dot_dirs": ['],
  ])('throws a UserError for %s', (_label, raw) => {
    expect(() => resolveWithRaw(raw)).toThrow(UserError);
  });

  it('names the file when mast.config.json is not JSON', () => {
    expect(() => resolveWithRaw('{')).toThrow(/mast\.config\.json is not valid JSON/);
  });

  // D236: only include_dot_dirs was checked. A string exclude_patterns threw a
  // TypeError in the walker, and \`mast index\` then indexed node_modules and
  // exited 0; a string file_extensions threw a TypeError with a stack.
  it.each([
    ['file_extensions', '".ts"'],
    ['exclude_patterns', '"**/docs/**"'],
    ['state_dir', '7'],
    ['rrf_k', '"60"'],
    ['declaration_exact_ranker', '"yes"'],
    ['chunk_split_threshold', 'null'],
    ['context_lines', '[3]'],
    ['markdown_heading_depth', '"2"'],
  ])('throws a UserError naming %s when its value has the wrong type (D236)', (key, value) => {
    expect(() => resolveWithRaw(`{"${key}":${value}}`)).toThrow(new RegExp(`mast\\.config\\.json: ${key} must be`));
  });

  // D264: a type check let 0 through, and \`mast index\` ran out of heap (exit 134).
  it.each(['0', '-5', '2.5'])('throws a UserError naming chunk_split_threshold when it is %s (D264)', (value) => {
    expect(() => resolveWithRaw(`{"chunk_split_threshold":${value}}`)).toThrow(/chunk_split_threshold must be a whole number of 1 or more/);
  });

  it('throws a UserError when mast.config.json is not an object (D236)', () => {
    expect(() => resolveWithRaw('["*.ts"]')).toThrow(/mast\.config\.json must be a JSON object/);
  });

  it('keeps accepting a key it does not know, as a config written for an older mast has', () => {
    expect(() => resolveWithRaw('{"embedding_model":"jina"}')).not.toThrow();
  });
});

describe('assertProjectRootIsDirectory', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  it('accepts a directory', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-root-'));
    const config = resolveConfig({ projectRoot: tmpDir });

    expect(() => assertProjectRootIsDirectory(config)).not.toThrow();
  });

  it('rejects a path that does not exist', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-root-'));
    const config = resolveConfig({ projectRoot: join(tmpDir, 'no-such-dir') });

    expect(() => assertProjectRootIsDirectory(config)).toThrow(UserError);
  });

  it('rejects a path that is a file', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-root-'));
    writeFileSync(join(tmpDir, 'a-file'), '');
    const config = resolveConfig({ projectRoot: join(tmpDir, 'a-file') });

    expect(() => assertProjectRootIsDirectory(config)).toThrow(/a-file is not a directory/);
  });
});
