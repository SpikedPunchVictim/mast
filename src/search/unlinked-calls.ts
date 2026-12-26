import { sql } from 'kysely';
import type { Db } from '../graph/db.js';
import { isIdentifier } from '../ast/identifier.js';
import type { PotentialMatch, UnlinkedCallPlace, UnlinkedCalls } from '../ast/types.js';
import { EdgeType } from '../graph/db.js';
import { chunkValuesForSqlite } from '../graph/sqliteBatch.js';

/** The longest list worth reading one by one. Past it, most are calls of other classes' methods. */
export const MAX_LISTED_UNLINKED_CALLS = 10;

/**
 * Pieces of code read before the count becomes "at least". A name like `.add`
 * is in tens of thousands on a large repository, and reading them all took
 * most of a second (X-43).
 */
const MAX_PIECES_READ = 1_000;

const COMMENT_LINE = /^\s*(?:\/\/|\*|\/\*)/;

interface Piece {
  readonly file_path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly content: string;
  readonly chunk_type: string;
  readonly symbol_name: string | null;
}

interface LinkedCall {
  readonly path: string;
  readonly caller: string;
  readonly line: number | null;
}

/**
 * How many calls of `.save` no edge accounts for, when `Draft.save` is asked
 * about. Undefined when there are none, and for a name that is not a member's.
 *
 * Such a call, `raw.save()` where `raw` is `any`, may be of any class, so it is
 * in no list (F5). `listed` are the places the answer already sends the reader
 * to. A piece of code with a linked call of some `.save` is left out whole: one
 * line is kept for each caller and callee, so its other calls cannot be told
 * from repeats of that one.
 */
export async function findUnlinkedCalls(
  db: Db,
  contextLines: number,
  symbolName: string,
  listed: readonly PotentialMatch[],
): Promise<UnlinkedCalls | undefined> {
  const dot = symbolName.lastIndexOf('.');
  const member = symbolName.slice(dot + 1);
  if (dot === -1 || !isIdentifier(member)) return undefined;

  const call = `.${member}(`;
  const found = await db
    .selectFrom('chunk_fts')
    .innerJoin('chunks as c', (join) => join.on(sql`c.id`, '=', sql`chunk_fts.rowid`))
    .select(['c.file_path', 'c.start_line', 'c.end_line', 'c.content', 'c.chunk_type', 'c.symbol_name'])
    .where(sql<boolean>`chunk_fts MATCH ${`"${call}"`}`)
    .where('c.language', '!=', 'markdown')
    .limit(MAX_PIECES_READ + 1)
    .execute();
  const isCut = found.length > MAX_PIECES_READ;

  const alreadyListed = new Set(listed.map((m) => `${m.file_path}:${String(m.line)}`));
  const pieces = found.slice(0, MAX_PIECES_READ).filter((p) => !alreadyListed.has(`${p.file_path}:${String(p.start_line)}`));
  const linked = await linkedCallsOf(db, member, [...new Set(pieces.map((p) => p.file_path))]);
  const open = pieces.filter((p) => !(linked.get(p.file_path) ?? []).some((l) => isIn(p, l)));

  const isOutline = (p: Piece): boolean => p.chunk_type === 'class_shell';
  // Two pieces can hold one line, as those of `const { a, b } = raw.save()` do.
  const byLine = new Map(open.filter((p) => !isOutline(p)).flatMap((p) => callsIn(p, call, contextLines)).map((c) => [`${c.file_path}:${String(c.line)}`, c]));
  const places = [...byLine.values()];
  // A class's outline repeats the fields that are functions, each a piece of its own.
  const seen = new Set(pieces.filter((p) => !isOutline(p)).flatMap((p) => callsIn(p, call, contextLines)).map((c) => `${c.file_path}:${withoutEnd(c.context)}`));
  for (const p of open.filter(isOutline)) {
    // The outline is not the source line for line, so the class's own line stands for it.
    places.push(...linesCalling(p.content, call).filter(({ text }) => !seen.has(`${p.file_path}:${withoutEnd(text)}`)).map(({ text }) => ({ file_path: p.file_path, line: p.start_line, context: text })));
  }
  if (places.length === 0) return undefined;

  places.sort((a, b) => (a.file_path === b.file_path ? a.line - b.line : a.file_path < b.file_path ? -1 : 1));
  const isListed = !isCut && places.length <= MAX_LISTED_UNLINKED_CALLS;
  return {
    count: places.length,
    ...(isCut ? { at_least: true as const } : {}),
    ...(isListed ? { places } : {}),
    hint: hintFor(symbolName, call, places.length, isCut, isListed),
  };
}

/** The calls mast has an edge for, of any member called `member`, by file. */
async function linkedCallsOf(db: Db, member: string, paths: readonly string[]): Promise<ReadonlyMap<string, readonly LinkedCall[]>> {
  const suffix = `.${member}`;
  const byFile = new Map<string, LinkedCall[]>();
  for (const batch of chunkValuesForSqlite(paths, 1, 3)) {
    const rows = await db
      .selectFrom('files as f')
      .innerJoin('symbols as s', 's.file_id', 'f.id')
      .innerJoin('edges as e', 'e.from_id', 's.id')
      .innerJoin('symbols as t', 't.id', 'e.to_id')
      .select(['f.path', 's.name as caller', 'e.call_line as line'])
      .where('f.path', 'in', batch)
      .where('e.edge_type', '=', EdgeType.POTENTIAL_CALL)
      .where(sql<boolean>`substr(t.name, -length(${suffix})) = ${suffix}`)
      .execute();
    for (const row of rows) {
      const calls = byFile.get(row.path);
      if (calls === undefined) byFile.set(row.path, [row]);
      else calls.push(row);
    }
  }
  return byFile;
}

/** A class's lines take in its methods, whose calls are not calls of the class. */
function isIn(piece: Piece, call: LinkedCall): boolean {
  if (call.line === null || call.line < piece.start_line || call.line > piece.end_line) return false;
  return piece.chunk_type !== 'class_shell' || call.caller === piece.symbol_name;
}

/** The stored text starts `contextLines` before the piece. Those lines are a neighbour's, so are not counted here. */
function callsIn(piece: Piece, call: string, contextLines: number): UnlinkedCallPlace[] {
  const firstLine = Math.max(1, piece.start_line - contextLines);
  return linesCalling(piece.content, call)
    .map(({ text, index }) => ({ file_path: piece.file_path, line: firstLine + index, context: text }))
    .filter(({ line }) => line >= piece.start_line && line <= piece.end_line);
}

/** An outline leaves out the semicolon that ends a field. */
function withoutEnd(line: string): string {
  return line.trim().replace(/;$/, '');
}

function linesCalling(content: string, call: string): { readonly text: string; readonly index: number }[] {
  return content
    .split('\n')
    .map((line, index) => ({ text: line.trim(), index }))
    .filter(({ text }) => text.includes(call) && !COMMENT_LINE.test(text));
}

function hintFor(symbolName: string, call: string, count: number, isCut: boolean, isListed: boolean): string {
  const places = `${isCut ? 'At least ' : ''}${String(count)} more ${count === 1 ? 'place calls' : 'places call'} a "${call.slice(0, -1)}" that mast could not link to a declaration, often because the type of the value is not known there.`;
  const which = `Any may be a call of ${symbolName}, or of another class or a library.`;
  return `${places} ${which} ${isListed ? 'Read the lines in places before concluding.' : `A text search for "${call}" finds them.`}`;
}
