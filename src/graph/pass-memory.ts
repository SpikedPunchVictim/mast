import type { Db } from './db.js';

/** What one locked batch of a linking pass has looked up so far, by the connection it uses. */
const memories = new WeakMap<Db, { readonly found: Map<string, Promise<unknown>>; readonly parentsAreIn: boolean }>();

/**
 * Runs `work`, during which {@link once} remembers what it looked up on `db`.
 *
 * Placing the edges of 16 VS Code files sent 68,000 queries, three quarters of
 * them the same as an earlier one, and each costs far more to build and await
 * than to run. Only for work that writes no symbol, file, import or re-export,
 * and only while the `structure` lock is held: another process can write a file
 * again between two batches, which gives its rows other ids.
 *
 * @param parentsAreIn whether `work` writes no parent edge and no member type
 *   either, so that lookups of those are remembered too.
 */
export async function remembering(db: Db, parentsAreIn: boolean, work: () => Promise<void>): Promise<void> {
  memories.set(db, { found: new Map(), parentsAreIn });
  try {
    await work();
  } finally {
    memories.delete(db);
  }
}

/** The answer of `look`, taken from memory when the same `key` was asked for in this batch. Outside of `remembering` it always looks. */
export function once<T>(db: Db, key: string, look: () => Promise<T>): Promise<T> {
  const memory = memories.get(db);
  if (memory === undefined) return look();
  const known = memory.found.get(key) as Promise<T> | undefined; // one key is only ever asked with one `look`
  if (known !== undefined) return known;
  const answer = look();
  memory.found.set(key, answer);
  return answer;
}

/** {@link once}, for an answer read from parent edges or member types. */
export function onceParentsAreIn<T>(db: Db, key: string, look: () => Promise<T>): Promise<T> {
  return memories.get(db)?.parentsAreIn === true ? once(db, key, look) : look();
}
