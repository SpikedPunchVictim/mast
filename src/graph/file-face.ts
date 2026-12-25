import { createHash } from 'node:crypto';
import type { ExtractResult } from '../ast/extract.js';
import { EdgeType, PARENT_EDGE_TYPES, type Db } from './db.js';
import { listUnannouncedFiles } from './importer-repair.js';

// ---------------------------------------------------------------------------
// What other files can see of a file.
//
// Re-writing a file deletes the links into it. Every file that holds one had to
// be linked again to bring them back, 1,120 of them for one file of vscode, also
// when the edit was inside a function body. The links to a declaration that others
// see as they did before are still right, and are put back by name instead. Only
// the files that use one that changed are linked again (X-21 and X-22 in
// adr/proposals/lazy-worktree-freshness/EXPERIMENTS.md).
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
 * Says how a stored face is laid out. Faces first held no names: read as if they
 * did, one would name declarations that do not exist and keep every link.
 */
const LAYOUT = '2:';

/** Hex digits kept of a name's hash. Two names that share one count as changed together, which costs time and no link. */
const NAME_LENGTH = 6;

/** The name of an entry that every declaration of the file depends on. No declaration has it. */
const WHOLE_FILE = '*';

/**
 * A caller may have gone through any of these to a declaration it does not
 * name: a member through a parent, or `a` through `export { a as b }`, where the
 * link stored is to `a` and nothing says that `b` was asked for.
 */
const WHOLE_FILE_EDGES: ReadonlySet<string> = new Set([...PARENT_EDGE_TYPES, EdgeType.IMPLEMENTS, EdgeType.RE_EXPORTS]);

function hash(text: string, length: number): string {
  return createHash('sha1').update(text).digest('hex').slice(0, length);
}

function entry(name: string, text: string): string {
  return hash(name, NAME_LENGTH) + hash(text, HASH_LENGTH);
}

/** The name an edge is a fact about. That a class has a member is about the member: its other members are as they were. */
function subjectOf(edge: VisibleParts['edges'][number]): string {
  if (WHOLE_FILE_EDGES.has(edge.edgeType)) return WHOLE_FILE;
  return edge.edgeType === EdgeType.PARENT_OF ? edge.toName : edge.fromName;
}

/**
 * What other files can see of `file`, as sorted hashes of its declarations, what
 * they are made of, and what it re-exports, each after a hash of the name it is
 * about. Declarations that share a kind and a name are one entry, in order, so
 * that `nth` tells them apart when links to them are put back.
 *
 * It depends on the text of `file` and on nothing else. A file whose face is
 * unchanged is to others what a file that was not written is.
 */
export function faceOf(file: VisibleParts): string {
  const declarations = new Map<string, { readonly name: string; readonly shown: string[] }>();
  for (const symbol of file.symbols) {
    const key = `${symbol.kind} ${symbol.name}`;
    const group = declarations.get(key) ?? { name: symbol.name, shown: [] };
    group.shown.push(JSON.stringify(symbol, shownOnly));
    declarations.set(key, group);
  }
  const entries = new Set([
    ...[...declarations].map(([key, { name, shown }]) => entry(name, `declares ${key} ${shown.join()}`)),
    // A call is inside a body. Every other edge says what a declaration is.
    ...file.edges
      .filter((edge) => !edge.edgeType.includes('CALL'))
      .map((edge) => entry(subjectOf(edge), `edge ${JSON.stringify(edge, shownOnly)}`)),
    ...file.starReExports.map((star) => entry(WHOLE_FILE, `star ${JSON.stringify(star, shownOnly)}`)),
    ...file.imports
      .filter((imported) => imported.exportedAs !== undefined)
      .map((imported) => entry(WHOLE_FILE, `passes on ${JSON.stringify(imported, shownOnly)}`)),
  ]);
  return LAYOUT + [...entries].sort().join('');
}

function entriesOf(face: string): string[] {
  return face.slice(LAYOUT.length).match(new RegExp(`.{${String(NAME_LENGTH + HASH_LENGTH)}}`, 'g')) ?? [];
}

/** Whether the links other files hold to the declaration of this name are still right. */
export type StillRight = (name: string) => boolean;

/** `Ns.Box.open` is part of `Ns.Box` and of `Ns`, and a change to either is one to it. */
function withEnclosing(name: string): string[] {
  const parts = name.split('.');
  return parts.map((_, i) => parts.slice(0, i + 1).join('.'));
}

/** Which links are still right once a file that showed `before` shows `after`; undefined for none. */
export function stillRightAfter(after: string, before: string): StillRight | undefined {
  if (!before.startsWith(LAYOUT)) return undefined;
  const present = new Set(entriesOf(after));
  const changed = new Set(
    entriesOf(before)
      .filter((stored) => !present.has(stored))
      .map((stored) => stored.slice(0, NAME_LENGTH)),
  );
  if (changed.has(hash(WHOLE_FILE, NAME_LENGTH))) return undefined;
  return (name) => changed.size === 0 || !withEnclosing(name).some((part) => changed.has(hash(part, NAME_LENGTH)));
}

/**
 * The files of `faces`, by path, that keep links from other files when they are
 * re-written, and which links those are. Read it before the write, under the same lock.
 *
 * A file an earlier run wrote but did not finish is never one of them, nor is a
 * file an older mast indexed, which has no face stored or one laid out otherwise.
 */
export async function filesKeepingLinks(db: Db, faces: ReadonlyMap<string, string>): Promise<ReadonlyMap<string, StillRight>> {
  const unannounced = new Set(await listUnannouncedFiles(db));
  const keeping = new Map<string, StillRight>();
  for (const [path, face] of faces) {
    if (unannounced.has(path)) continue;
    const stored = await db
      .selectFrom('file_faces')
      .innerJoin('files', 'files.id', 'file_faces.file_id')
      .select('file_faces.face')
      .where('files.path', '=', path)
      .executeTakeFirst();
    const right = stored === undefined ? undefined : stillRightAfter(face, stored.face);
    if (right !== undefined) keeping.set(path, right);
  }
  return keeping;
}
