import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { resolveConfig, CURRENT_SCHEMA_VERSION } from '../../store/config.js';
import { runIndex, loadIndexMeta, writeIndexMeta } from '../../indexer/index.js';
import { bootstrapState, clearDerivedState, cleanupOrphanedVectorState } from '../startup.js';
import { assertServableIndex, NeverIndexedError } from '../server.js';
import { initLockMarkers } from '../../store/lock.js';
import { NewerIndexError } from '../../store/index-stamp.js';
import { openDatabase } from '../../graph/db.js';

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

const MATH_SRC = `export function add(a: number, b: number): number {
  return a + b;
}
`;

// ---------------------------------------------------------------------------
// Startup ladder state initialisation
// ---------------------------------------------------------------------------

describe('startup ladder — state initialisation', () => {
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-startup-'));
    writeFileSync(join(tmpDir, 'math.ts'), MATH_SRC);
  });

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('step 1: initLockMarkers creates state directory structure', () => {
    const config = resolveConfig({ projectRoot: tmpDir });
    initLockMarkers(config.resolved_state_dir);
    // If this doesn't throw, state directory was created.
    const meta = loadIndexMeta(config.resolved_state_dir);
    expect(meta).toBeNull(); // Not yet indexed.
  });

  it('step 2: Phase 1 populates the index and writes index.json', async () => {
    const config = resolveConfig({ projectRoot: tmpDir });
    const result = await runIndex(config, { incremental: false });
    expect(result.filesIndexed).toBeGreaterThan(0);
    const meta = loadIndexMeta(config.resolved_state_dir);
    expect(meta).not.toBeNull();
    expect(meta!.schema_version).toBe(CURRENT_SCHEMA_VERSION);
    expect(meta!.file_count).toBeGreaterThan(0);
  });

  it('step 3: schema version mismatch triggers full-reindex flag', async () => {
    const config = resolveConfig({ projectRoot: tmpDir });

    // Inject an old schema version into index.json.
    const oldMeta = loadIndexMeta(config.resolved_state_dir)!;
    writeIndexMeta(config.resolved_state_dir, {
      ...oldMeta,
      schema_version: '0.0.1',
    });

    const stale = loadIndexMeta(config.resolved_state_dir);
    const needsFullReindex = stale !== null && stale.schema_version !== CURRENT_SCHEMA_VERSION;
    expect(needsFullReindex).toBe(true);

    // After a full reindex, the schema version is restored.
    await runIndex(config, { incremental: false });
    const fresh = loadIndexMeta(config.resolved_state_dir)!;
    expect(fresh.schema_version).toBe(CURRENT_SCHEMA_VERSION);
  });
});

// ---------------------------------------------------------------------------
// loadIndexMeta — tolerates a pre-Stage-7.2 index.json (removed `model` field)
//
// IMPLEMENTATION_PLAN.md "Stage 7: Vector-store deletion" §C: `IndexMeta`
// dropped `model`, but loadIndexMeta is an unvalidated JSON.parse + cast (no
// zod), so an old file's extra key must ride along unread rather than error.
// ---------------------------------------------------------------------------

describe('loadIndexMeta — tolerates removed index.json fields', () => {
  it('loads a pre-Stage-7.2 index.json carrying the removed `model` field', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'mast-old-index-meta-'));
    try {
      writeFileSync(
        join(stateDir, 'index.json'),
        JSON.stringify({
          schema_version: CURRENT_SCHEMA_VERSION,
          last_indexed: '2026-01-01T00:00:00.000Z',
          file_count: 3,
          chunk_count: 12,
          model: 'jinaai/jina-embeddings-v2-base-code',
        }),
      );

      const meta = loadIndexMeta(stateDir);

      expect(meta).not.toBeNull();
      expect(meta!.file_count).toBe(3);
      expect(meta!.chunk_count).toBe(12);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Schema-version guard: wipe derived state on mismatch (§7.4 Step 2 — H3)
// ---------------------------------------------------------------------------

const NO_SEED = join(tmpdir(), 'mast-no-such-seed-dir');

describe('clearDerivedState', () => {
  it('empties the index and removes the files beside it, and keeps config.json and lock markers', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'mast-wipe-'));
    try {
      const db = openDatabase(stateDir);
      await db.insertInto('files').values({ path: 'a.ts', language: 'typescript', mtime: 1 }).execute();
      mkdirSync(join(stateDir, 'lance'));
      mkdirSync(join(stateDir, 'embed_cache'));
      writeFileSync(join(stateDir, 'file_manifest.json'), '{}');
      writeFileSync(join(stateDir, 'config.json'), '{}');
      writeFileSync(join(stateDir, 'structure'), '');

      clearDerivedState(stateDir);

      const files = await db.selectFrom('files').select('path').execute();
      await db.destroy();
      expect(files).toEqual([]);
      expect(existsSync(join(stateDir, 'lance'))).toBe(false);
      expect(existsSync(join(stateDir, 'embed_cache'))).toBe(false);
      expect(existsSync(join(stateDir, 'file_manifest.json'))).toBe(false);
      expect(existsSync(join(stateDir, 'graph.db'))).toBe(true);
      expect(existsSync(join(stateDir, 'config.json'))).toBe(true);
      expect(existsSync(join(stateDir, 'structure'))).toBe(true);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe('bootstrapState — schema-version guard', () => {
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mast-bootstrap-'));
    writeFileSync(join(tmpDir, 'math.ts'), MATH_SRC);
  });

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  // D243: startup runs in every server, and only the writer may empty the
  // index. A reader that started while the writer rebuilt emptied it under the
  // writer's run. The writer's own run empties it under the lock (`runIndex`,
  // schema-guard.test.ts), and every read refuses the old rows until it has.
  it('flags a full reindex on schema mismatch and leaves the index to the writer (D243)', async () => {
    const config = resolveConfig({ projectRoot: tmpDir });
    await runIndex(config, { incremental: false });
    const stateDir = config.resolved_state_dir;
    writeIndexMeta(stateDir, { ...loadIndexMeta(stateDir)!, schema_version: '0.0.1' });

    const { needsFullReindex } = await bootstrapState(config, { seedPath: NO_SEED });

    expect(needsFullReindex).toBe(true);
    const db = openDatabase(stateDir);
    const files = await db.selectFrom('files').select('path').execute();
    await db.destroy();
    expect(files).toEqual([{ path: 'math.ts' }]);
  });

  it('flags a full reindex when index.json cannot be read, and leaves the index to the writer (D128, D243)', async () => {
    const config = resolveConfig({ projectRoot: tmpDir });
    await runIndex(config, { incremental: false });
    const stateDir = config.resolved_state_dir;
    writeFileSync(join(stateDir, 'index.json'), '');

    const { needsFullReindex } = await bootstrapState(config, { seedPath: NO_SEED });

    expect(needsFullReindex).toBe(true);
    const db = openDatabase(stateDir);
    const files = await db.selectFrom('files').select('path').execute();
    await db.destroy();
    expect(files).toEqual([{ path: 'math.ts' }]);
  });

  it('is a no-op (no wipe, no reindex) when the schema matches', async () => {
    const config = resolveConfig({ projectRoot: tmpDir });
    await runIndex(config, { incremental: false });
    const stateDir = config.resolved_state_dir;

    const { needsFullReindex } = await bootstrapState(config, { seedPath: NO_SEED });

    expect(needsFullReindex).toBe(false);
    expect(existsSync(join(stateDir, 'graph.db'))).toBe(true);
  });

  // Last: it leaves the shared directory stamped by a version this one refuses.
  it('refuses an index a newer mast built and leaves it as it was (D129)', async () => {
    const config = resolveConfig({ projectRoot: tmpDir });
    await runIndex(config, { incremental: false });
    const stateDir = config.resolved_state_dir;
    writeIndexMeta(stateDir, { ...loadIndexMeta(stateDir)!, schema_version: '9.9.0' });

    await expect(bootstrapState(config, { seedPath: NO_SEED })).rejects.toThrow(NewerIndexError);

    const db = openDatabase(stateDir);
    const files = await db.selectFrom('files').select('path').execute();
    await db.destroy();
    expect(files).toEqual([{ path: 'math.ts' }]);
    expect(loadIndexMeta(stateDir)?.schema_version).toBe('9.9.0');
  });
});

// ---------------------------------------------------------------------------
// cleanupOrphanedVectorState (IMPLEMENTATION_PLAN.md "Stage 7: Vector-store
// deletion", decision 3) — new behavior, red-first: removes state a
// pre-Stage-7 install leaves behind, best-effort, on every startup (not
// gated behind the schema-version guard, which Stage 7 deliberately left
// unbumped).
// ---------------------------------------------------------------------------

describe('cleanupOrphanedVectorState', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'mast-orphan-cleanup-'));
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('removes lance/, embed_cache/, and vectors.lock when present', () => {
    mkdirSync(join(stateDir, 'lance'));
    writeFileSync(join(stateDir, 'lance', 'chunks.lance'), 'x');
    mkdirSync(join(stateDir, 'embed_cache'));
    writeFileSync(join(stateDir, 'embed_cache', 'abc123.json'), '{}');
    // proper-lockfile's own lock artifact for the retired 'vectors' marker —
    // a directory, matching how proper-lockfile actually creates `<file>.lock`.
    mkdirSync(join(stateDir, 'vectors.lock'));
    // Not a cleanup target — must survive.
    writeFileSync(join(stateDir, 'graph.db'), 'x');

    cleanupOrphanedVectorState(stateDir);

    expect(existsSync(join(stateDir, 'lance'))).toBe(false);
    expect(existsSync(join(stateDir, 'embed_cache'))).toBe(false);
    expect(existsSync(join(stateDir, 'vectors.lock'))).toBe(false);
    expect(existsSync(join(stateDir, 'graph.db'))).toBe(true);
  });

  it('is a silent no-op when none of the orphaned entries exist', () => {
    writeFileSync(join(stateDir, 'graph.db'), 'x');

    expect(() => cleanupOrphanedVectorState(stateDir)).not.toThrow();
    expect(existsSync(join(stateDir, 'graph.db'))).toBe(true);
  });

  it('never throws when removal fails, and leaves the entry in place', () => {
    mkdirSync(join(stateDir, 'lance'));
    writeFileSync(join(stateDir, 'lance', 'chunks.lance'), 'x');

    // Deny write permission on the PARENT dir so unlinking 'lance' from it
    // fails with EACCES — the genuine "removal fails" condition, not a mock
    // of it (same technique as indexer/__tests__/write-failures.test.ts's
    // chmodSync(0o000) parse-failure injection).
    chmodSync(stateDir, 0o500);
    try {
      expect(() => cleanupOrphanedVectorState(stateDir)).not.toThrow();
      expect(existsSync(join(stateDir, 'lance'))).toBe(true);
    } finally {
      // Restore write permission so afterEach's rmSync can clean up.
      chmodSync(stateDir, 0o700);
    }
  });
});

describe('bootstrapState — orphaned vector-store cleanup runs every startup', () => {
  it('removes lance/embed_cache/vectors.lock even when the schema matches (no wipe path)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'mast-bootstrap-orphan-'));
    try {
      writeFileSync(join(tmpDir, 'math.ts'), MATH_SRC);
      const config = resolveConfig({ projectRoot: tmpDir });
      await runIndex(config, { incremental: false });
      const stateDir = config.resolved_state_dir;

      // Simulate a pre-Stage-7 state dir upgraded in place: orphaned vector
      // state sitting alongside a CURRENT-schema index.json, so the schema
      // guard's wipe path (which already clears 'lance'/'embed_cache') never
      // fires — this is the case only the unconditional cleanup can reach.
      mkdirSync(join(stateDir, 'embed_cache'));
      writeFileSync(join(stateDir, 'embed_cache', 'abc.json'), '{}');
      mkdirSync(join(stateDir, 'vectors.lock'));

      const { needsFullReindex } = await bootstrapState(config, { seedPath: NO_SEED });

      expect(needsFullReindex).toBe(false); // proves the wipe path did not run
      expect(existsSync(join(stateDir, 'embed_cache'))).toBe(false);
      expect(existsSync(join(stateDir, 'vectors.lock'))).toBe(false);
      expect(existsSync(join(stateDir, 'graph.db'))).toBe(true); // untouched
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// M6 Part A (eval/GITNEXUS_COMPARISON.md §13.8 item 4): `assertServableIndex`
// — refuse `mast serve --no-startup-reindex` ONLY when nothing can ever fill
// the index. Extracted out of `serve()` (mcp/server.ts) specifically so this
// refusal decision is testable without spawning a real MCP transport — every
// test below calls the pure function directly against a `ResolvedConfig`.
// ---------------------------------------------------------------------------

describe('assertServableIndex — M6 Part A', () => {
  it('throws NeverIndexedError for a never-indexed state dir when --no-startup-reindex is set', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'mast-never-indexed-'));
    try {
      const config = resolveConfig({ projectRoot: tmpDir });
      // Step 1 only (bootstrapState) — no index run ever happens, so
      // graph.db never comes into existence. This is the exact never-filled
      // state the refusal exists to catch.
      await bootstrapState(config, { seedPath: NO_SEED });

      expect(() => assertServableIndex(config, { noStartupReindex: true })).toThrow(NeverIndexedError);

      let thrown: unknown;
      try {
        assertServableIndex(config, { noStartupReindex: true });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(NeverIndexedError);
      const message = (thrown as Error).message;
      // Names the state dir, explains why every query would come back
      // empty forever, and suggests both remedies (mandate: name the state
      // dir, say the index is empty + reindex disabled, suggest `mast init`/
      // `mast index` or dropping the flag).
      expect(message).toContain(config.resolved_state_dir);
      expect(message).toContain('mast init');
      expect(message).toContain('mast index');
      expect(message).toContain('--no-startup-reindex');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not refuse a never-indexed state dir when the startup reindex is enabled (default) — the §7.4 ladder fills it', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'mast-never-indexed-default-'));
    try {
      const config = resolveConfig({ projectRoot: tmpDir });
      await bootstrapState(config, { seedPath: NO_SEED });

      expect(() => assertServableIndex(config, {})).not.toThrow();
      expect(() => assertServableIndex(config, { noStartupReindex: false })).not.toThrow();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // Before D243 the startup clear emptied such an index and the check above
  // refused it as never indexed. Nothing clears it at startup now, and with no
  // startup reindex nothing would rebuild it, so it is refused as it stands.
  it('refuses an index an older schema built when --no-startup-reindex is set (D243)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'mast-older-no-reindex-'));
    try {
      writeFileSync(join(tmpDir, 'math.ts'), MATH_SRC);
      const config = resolveConfig({ projectRoot: tmpDir });
      await runIndex(config, { incremental: false });
      writeIndexMeta(config.resolved_state_dir, { ...loadIndexMeta(config.resolved_state_dir)!, schema_version: '0.0.1' });
      await bootstrapState(config, { seedPath: NO_SEED });

      expect(() => assertServableIndex(config, { noStartupReindex: true })).toThrow(/schema 0\.0\.1/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not refuse an INDEXED state dir even with --no-startup-reindex', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'mast-already-indexed-'));
    try {
      writeFileSync(join(tmpDir, 'math.ts'), MATH_SRC);
      const config = resolveConfig({ projectRoot: tmpDir });
      await runIndex(config, { incremental: false });

      expect(() => assertServableIndex(config, { noStartupReindex: true })).not.toThrow();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not refuse a state dir indexed over a genuinely empty file set (last_indexed set, chunk_count 0) — that is Part B territory, not Part A', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'mast-indexed-empty-corpus-'));
    try {
      // No indexable files written — runIndex still completes a real index
      // run and stamps last_indexed, distinct from "never indexed".
      const config = resolveConfig({ projectRoot: tmpDir });
      await runIndex(config, { incremental: false });

      const meta = loadIndexMeta(config.resolved_state_dir)!;
      expect(meta.chunk_count).toBe(0);
      expect(meta.last_indexed).not.toBeNull();

      expect(() => assertServableIndex(config, { noStartupReindex: true })).not.toThrow();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
