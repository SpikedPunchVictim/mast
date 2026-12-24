import { createHash } from 'node:crypto';
import type { ExtractResult } from '../ast/extract.js';
import type { Db } from './db.js';
import { listUnannouncedFiles } from './importer-repair.js';

// ---------------------------------------------------------------------------
// What other files can see of a file.
//
// Re-writing a file deletes the links into it. Every file that holds one had to
// be linked again to bring them back, 1,120 of them for one file of vscode, also
// when the edit was inside a function body. If all that others could see before
// is still there, their links are still right, and are put back by name instead
// (X-21 in adr/proposals/lazy-worktree-freshness/EXPERIMENTS.md).
//
// Something added does not count against it. A file that can now reach the new
// name is found by the name, as for a file that held no link before.
// ---------------------------------------------------------------------------

type VisibleParts = Pick<ExtractResult, 'symbols' | 'edges' | 'imports' | 'starReExports'>;

/** Hex digits kept of each hash. 48 bits: a file has thousands of entries at most, compared only with its own. */
const HASH_LENGTH = 12;

/**
 * Where a thing is, what a body holds, and which file a module specifier leads to.
 * The last changes when another file is created or deleted. Left in, the face
 * stored for this one would go out of date without this one being written.
 */
const NOT_SHOWN: ReadonlySet<string> = new Set(['line', 'fromLine', 'toLine', 'bodyHash', 'resolvedPath', 'toResolvedPath', 'isExternal']);

/** A `JSON.stringify` replacer that leaves those out. */
function shownOnly<T>(key: string, value: T): T | undefined {
  return NOT_SHOWN.has(key) ? undefined : value;
}

/**
 * What other files can see of `file`, as sorted hashes of its declarations, what
 * they are made of, and what it re-exports. Declarations that share a kind and a
 * name are one entry, in order, so that `nth` tells them apart when links to
 * them are put back.
 *
 * It depends on the text of `file` and on nothing else. A file whose face is
 * unchanged is to others what a file that was not written is.
 */
export function faceOf(file: VisibleParts): string {
  const declarations = new Map<string, string[]>();
  for (const symbol of file.symbols) {
    const key = `${symbol.kind} ${symbol.name}`;
    declarations.set(key, [...(declarations.get(key) ?? []), JSON.stringify(symbol, shownOnly)]);
  }
  const entries = new Set([
    ...[...declarations].map(([key, group]) => `declares ${key} ${group.join()}`),
    // A call is inside a body. Every other edge says what a declaration is.
    ...file.edges.filter((edge) => !edge.edgeType.includes('CALL')).map((edge) => `edge ${JSON.stringify(edge, shownOnly)}`),
    ...file.starReExports.map((star) => `star ${JSON.stringify(star, shownOnly)}`),
    ...file.imports.filter((imported) => imported.exportedAs !== undefined).map((imported) => `passes on ${JSON.stringify(imported, shownOnly)}`),
  ]);
  return [...entries].map((entry) => createHash('sha1').update(entry).digest('hex').slice(0, HASH_LENGTH)).sort().join('');
}

function entriesOf(face: string): string[] {
  return face.match(new RegExp(`.{${String(HASH_LENGTH)}}`, 'g')) ?? [];
}

/** Whether everything others could see in `before` is in `after`, unchanged. */
export function faceCovers(after: string, before: string): boolean {
  const present = new Set(entriesOf(after));
  return entriesOf(before).every((entry) => present.has(entry));
}

/**
 * The files of `faces`, by path, whose links from other files stay right when
 * they are re-written. Read it before the write, under the same lock.
 *
 * A file an earlier run wrote but did not finish is never one of them, nor is a
 * file an older mast indexed, which has no face stored.
 */
export async function filesKeepingLinks(db: Db, faces: ReadonlyMap<string, string>): Promise<ReadonlySet<string>> {
  const unannounced = new Set(await listUnannouncedFiles(db));
  const keeping = new Set<string>();
  for (const [path, face] of faces) {
    if (unannounced.has(path)) continue;
    const stored = await db
      .selectFrom('file_faces')
      .innerJoin('files', 'files.id', 'file_faces.file_id')
      .select('file_faces.face')
      .where('files.path', '=', path)
      .executeTakeFirst();
    if (stored !== undefined && faceCovers(face, stored.face)) keeping.add(path);
  }
  return keeping;
}
