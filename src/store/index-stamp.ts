import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { IndexMeta } from '../ast/types.js';
import { UserError } from '../user-error.js';
import { CURRENT_SCHEMA_VERSION } from './config.js';

/**
 * What `index.json` says about the index beside it, compared with the schema
 * version this binary writes.
 *
 * - `absent`: no file. Either nothing was ever indexed, or a first index run
 *   did not finish; the stamp is the last thing a run writes.
 * - `current`: built by this schema version.
 * - `older`, `newer`: built by another one.
 * - `unreadable`: the file is there and is not a stamp (empty, cut short, or
 *   naming a version that is not three numbers).
 */
export type IndexStamp =
  | { readonly kind: 'absent' }
  | { readonly kind: 'current'; readonly meta: IndexMeta }
  | { readonly kind: 'older'; readonly meta: IndexMeta }
  | { readonly kind: 'newer'; readonly meta: IndexMeta }
  | { readonly kind: 'unreadable' };

/**
 * Thrown by an index run, and by `mast serve` at startup, over an index a
 * newer mast built. Rebuilding it would take from that mast an index this one
 * cannot replace with anything it could read (D129).
 */
export class NewerIndexError extends UserError {
  constructor(stateDir: string, indexVersion: string) {
    super(
      `the index in ${stateDir} was built by a newer mast (schema ${indexVersion}; this mast writes ` +
        `schema ${CURRENT_SCHEMA_VERSION}). Upgrade mast, or delete ${stateDir} to index again with this version.`,
    );
    this.name = 'NewerIndexError';
  }
}

/**
 * Thrown by a read (`mast query`, `mast search`, a read tool of a server) over
 * an index an older mast built. Its rows may lack what this version reads, and
 * an answer drawn from them would look like any other answer (D138).
 */
export class OlderIndexError extends UserError {
  constructor(stateDir: string, indexVersion: string) {
    super(
      `the index in ${stateDir} was built by schema ${indexVersion} and this mast reads ` +
        `schema ${CURRENT_SCHEMA_VERSION}. Run \`mast index\`, or call mast_reindex from a server, to rebuild it.`,
    );
    this.name = 'OlderIndexError';
  }
}

/**
 * Thrown by a read over a copy of another checkout's index that no run has yet
 * compared with this checkout's files. Its rows describe another branch, and
 * an answer drawn from them would look like any other answer (D329).
 */
export class SeededIndexError extends UserError {
  constructor(stateDir: string) {
    super(
      `the index in ${stateDir} was copied from the main checkout and is still being compared with the files of ` +
        `this worktree. Ask again in a moment. If no server is running here, run \`mast index --incremental\`.`,
    );
    this.name = 'SeededIndexError';
  }
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

// Loose: a stamp written before Stage 7.2 still carries a `model` key, and a
// later version may add keys this one does not know.
const StampSchema = z.looseObject({
  schema_version: z.string().regex(VERSION),
  // Absent on every stamp written before S-2's field existed, which is most of
  // them; a stamp without it names a schema and not a build.
  mast_version: z.string().optional(),
  last_indexed: z.string().nullable().default(null),
  file_count: z.number().default(0),
  chunk_count: z.number().default(0),
  parse_errors: z.number().optional(),
  write_errors: z.number().optional(),
  seed_commit: z.string().optional(),
  awaiting_first_run: z.boolean().optional(),
  awaiting_links: z.boolean().optional(),
});

function versionParts(version: string): readonly number[] {
  const match = VERSION.exec(version);
  return match === null ? [] : match.slice(1).map(Number);
}

/** Negative when `a` is the older version, 0 when they are the same. */
export function compareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < 3; i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Read and classify `index.json`. Never throws for what the file holds: a
 * crash while the stamp was being written leaves an empty or half-written
 * file, and that is a state every command has to get past (D128).
 */
export function readIndexStamp(stateDir: string): IndexStamp {
  const path = join(stateDir, 'index.json');
  if (!existsSync(path)) return { kind: 'absent' };

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return { kind: 'unreadable' };
  }
  const parsed = StampSchema.safeParse(raw);
  if (!parsed.success) return { kind: 'unreadable' };

  const { schema_version, mast_version, last_indexed, file_count, chunk_count, parse_errors, write_errors, seed_commit, awaiting_first_run, awaiting_links } = parsed.data;
  const meta: IndexMeta = {
    schema_version,
    ...(mast_version !== undefined ? { mast_version } : {}),
    last_indexed,
    file_count,
    chunk_count,
    ...(parse_errors !== undefined ? { parse_errors } : {}),
    ...(write_errors !== undefined ? { write_errors } : {}),
    ...(seed_commit !== undefined ? { seed_commit } : {}),
    ...(awaiting_first_run === true ? { awaiting_first_run } : {}),
    ...(awaiting_links === true ? { awaiting_links } : {}),
  };
  const order = compareVersions(schema_version, CURRENT_SCHEMA_VERSION);
  if (order === 0) return { kind: 'current', meta };
  return { kind: order < 0 ? 'older' : 'newer', meta };
}

/**
 * The one line an index run prints when it reads every file although it was
 * not asked to, or null when the stamp gives it no reason to (D129).
 *
 * @param hasFileRows whether the database already holds file rows; an absent
 * stamp over an empty database is a first index and needs no explanation.
 */
export function rebuildNotice(stamp: IndexStamp, hasFileRows: boolean): string | null {
  switch (stamp.kind) {
    case 'older':
      return (
        `the index was built by schema ${stamp.meta.schema_version} and this mast writes ` +
        `${CURRENT_SCHEMA_VERSION}: emptying it and reading every file`
      );
    case 'unreadable':
      return 'index.json could not be read: emptying the index and reading every file';
    case 'absent':
      return hasFileRows ? 'the last index run did not finish: reading every file' : null;
    case 'current':
    case 'newer':
      return null;
  }
}

/**
 * True for the stamp `markIndexCleared` leaves: another version's name over an
 * index with nothing in it. No row of that version is left to answer from.
 */
function isEmptiedForRebuild(meta: IndexMeta): boolean {
  return meta.last_indexed === null && meta.file_count === 0 && meta.chunk_count === 0;
}

/** What an answer is drawn from: the files alone, or the links between them as well. */
export type IndexReads = 'files' | 'links';

/** True for a copied index until a run has finished over it. */
export function isAwaitingFirstRun(meta: IndexMeta): boolean {
  return meta.awaiting_first_run === true || meta.awaiting_links === true;
}

/**
 * Records that the first run over a copied index has written every file, so
 * that reads of the files alone need not wait for the links. Leaves any other
 * stamp as it is.
 */
export function markFilesWritten(stateDir: string): void {
  const stamp = readIndexStamp(stateDir);
  if (stamp.kind !== 'current' || stamp.meta.awaiting_first_run !== true) return;
  const { awaiting_first_run: _, ...meta } = stamp.meta;
  const path = join(stateDir, 'index.json');
  const next = `${path}.${String(process.pid)}`;
  writeFileSync(next, JSON.stringify({ ...meta, awaiting_links: true }, null, 2));
  // In one step: a read that caught half a stamp would pass the guard.
  renameSync(next, path);
}

/**
 * The guard every read runs before it answers from stored rows.
 *
 * An absent or unreadable stamp passes: neither names another version, and an
 * unreadable one may be a stamp caught between truncation and write by a
 * reader beside a running index. An emptied index passes too, so a server
 * that is rebuilding at startup answers with `index_empty`.
 *
 * @throws OlderIndexError over rows an older schema version wrote.
 * @throws NewerIndexError over rows a newer one wrote.
 * @param reads what the answer is drawn from. `files` only for a tool that reads no call, import or type link.
 * @throws SeededIndexError over another checkout's rows.
 */
export function assertIndexOfThisVersion(stateDir: string, reads: IndexReads = 'links'): void {
  const stamp = readIndexStamp(stateDir);
  if (stamp.kind === 'newer') throw new NewerIndexError(stateDir, stamp.meta.schema_version);
  if (stamp.kind === 'older' && !isEmptiedForRebuild(stamp.meta)) {
    throw new OlderIndexError(stateDir, stamp.meta.schema_version);
  }
  if (stamp.kind !== 'current') return;
  if (stamp.meta.awaiting_first_run === true || (reads === 'links' && stamp.meta.awaiting_links === true)) throw new SeededIndexError(stateDir);
}

/** The schema version that built the index, or null when the stamp does not say. */
export function stampedVersion(stamp: IndexStamp): string | null {
  return stamp.kind === 'absent' || stamp.kind === 'unreadable' ? null : stamp.meta.schema_version;
}

/**
 * The build that wrote the index, or null when the stamp does not say — an
 * absent or unreadable stamp, or one written before the field existed.
 *
 * Read beside `stampedVersion`, never instead of it: they answer different
 * questions ("what shape are these rows" and "which code wrote them"), and a
 * caller shown one of the two cannot see a divergence in it (D138).
 */
export function stampedMastVersion(stamp: IndexStamp): string | null {
  if (stamp.kind === 'absent' || stamp.kind === 'unreadable') return null;
  return stamp.meta.mast_version ?? null;
}

/**
 * Why an index is not fresh whatever its files look like, or null when the
 * stamp gives no such reason.
 */
export function stampFreshnessCause(stamp: IndexStamp): 'index_version' | 'stamp_unreadable' | null {
  if (stamp.kind === 'older' || stamp.kind === 'newer') return 'index_version';
  return stamp.kind === 'unreadable' ? 'stamp_unreadable' : null;
}
