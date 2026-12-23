import { existsSync, rmSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import type { ResolvedConfig } from '../store/config.js';
import { writeStateConfig } from '../store/config.js';
import { initLockMarkers } from '../store/lock.js';
import { seedFromMainCheckout } from '../store/seed.js';
import { NewerIndexError, readIndexStamp } from '../store/index-stamp.js';
import { clearDerivedState } from '../store/derived-state.js';

export { clearDerivedState };

/** Default location of the Docker-baked seed index (§13.8). */
const DEFAULT_SEED_PATH = '/opt/mast-seed';

// ---------------------------------------------------------------------------
// Orphaned vector-store state (IMPLEMENTATION_PLAN.md "Stage 7: Vector-store
// deletion", decision 3)
// ---------------------------------------------------------------------------

/**
 * State a pre-Stage-7 install can leave behind: `lance/` (the retired chunk +
 * vector tables), `embed_cache/` (per-content-hash embedding cache), and
 * `vectors.lock` (proper-lockfile's own `<marker>.lock` artifact for the
 * 'vectors' lock type, which Stage 7.1 removed — `store/lock.ts`'s
 * `LockType` union of one).
 */
const ORPHANED_VECTOR_STATE_ENTRIES = ['lance', 'embed_cache', 'vectors.lock'] as const;

/**
 * Best-effort delete orphaned vector-store state from `stateDir`.
 *
 * Stage 7 (decision 3) deliberately did NOT bump `CURRENT_SCHEMA_VERSION` —
 * nothing the new code READS changed shape, so `bootstrapState`'s schema
 * guard never fires for a pre-Stage-7 state dir and never runs
 * {@link clearDerivedState} on its behalf. Without this, `lance/`/`embed_cache/`/
 * `vectors.lock` would sit on disk forever after an upgrade. Runs
 * unconditionally on every startup (not gated on the schema check), and never
 * throws: a permission error or a race with another process must not block
 * serving over a directory nothing reads any more.
 */
export function cleanupOrphanedVectorState(stateDir: string): void {
  const removed: string[] = [];
  for (const entry of ORPHANED_VECTOR_STATE_ENTRIES) {
    const entryPath = join(stateDir, entry);
    try {
      if (!existsSync(entryPath)) continue;
      rmSync(entryPath, { recursive: true, force: true });
      removed.push(entry);
    } catch (err) {
      process.stderr.write(`[mast] startup: failed to remove orphaned vector state "${entry}": ${String(err)}\n`);
    }
  }
  if (removed.length > 0) {
    process.stderr.write(`[mast] startup: removed orphaned vector state: ${removed.join(', ')}\n`);
  }
}

export interface BootstrapOptions {
  /** Where a Docker image keeps the index it was built with. */
  readonly seedPath?: string;
  /**
   * False leaves a new worktree without an index. For a server told to make no
   * index run: a copy of the main checkout's answers nothing until one has ended.
   */
  readonly seedWorktree?: boolean;
}

export interface BootstrapResult {
  /** True when a full (non-incremental) reindex must run, e.g. after a wipe. */
  readonly needsFullReindex: boolean;
}

/**
 * Startup steps 1–2 of §7.4.
 *
 * Step 1 — bootstrap the state directory: copy the Docker-baked seed when the
 *   state dir is empty, or the main checkout's index when this is a linked
 *   worktree with none, ensure lock markers exist, persist the resolved
 *   config, and best-effort remove orphaned pre-Stage-7 vector-store state
 *   (IMPLEMENTATION_PLAN.md "Stage 7: Vector-store deletion", decision 3).
 * Step 2 — enforce the schema-version guard: if the on-disk `index.json` was
 *   written by an older `schema_version` (including a seed baked against an
 *   old schema, §13.8.2) or cannot be read, request a full rebuild. The index
 *   is left as it is: the writer's rebuild empties it (D243).
 *
 * @throws NewerIndexError when `index.json` names a newer schema version; the
 * index is left as it is.
 *
 * `seedPath` is injectable so tests can point at a fixture or a path that does
 * not exist (the common test case).
 */
export async function bootstrapState(
  config: ResolvedConfig,
  options: BootstrapOptions = {},
): Promise<BootstrapResult> {
  // Step 1.
  const seedPath = options.seedPath ?? DEFAULT_SEED_PATH;
  if (!existsSync(config.resolved_state_dir) && existsSync(seedPath)) {
    await cp(seedPath, config.resolved_state_dir, { recursive: true });
  }
  if (options.seedWorktree !== false) seedFromMainCheckout(config);
  initLockMarkers(config.resolved_state_dir);
  writeStateConfig(config.resolved_state_dir, config);
  // Runs on every startup, independent of the schema-version guard below —
  // Stage 7 deliberately did not bump CURRENT_SCHEMA_VERSION (decision 3), so
  // the guard's wipe path never fires for a pre-Stage-7 state dir and this is
  // the only thing that ever clears these orphans.
  cleanupOrphanedVectorState(config.resolved_state_dir);

  // Step 2. Only the writer may empty the index, and startup runs in every
  // server before the role is decided: a reader that emptied it here did so
  // under a writer rebuilding it (D243). The writer's startup run, which a
  // full reindex request makes, empties it under the structure lock itself
  // (`runIndex`), and until then every read refuses the rows
  // (`assertIndexOfThisVersion`).
  const stamp = readIndexStamp(config.resolved_state_dir);
  if (stamp.kind === 'newer') throw new NewerIndexError(config.resolved_state_dir, stamp.meta.schema_version);
  if (stamp.kind === 'older' || stamp.kind === 'unreadable') return { needsFullReindex: true };

  return { needsFullReindex: false };
}
