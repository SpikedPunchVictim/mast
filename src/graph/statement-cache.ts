import type { SqliteDatabase, SqliteStatement } from 'kysely';

/**
 * Only statements that read or write rows are kept. SQLite applies some pragmas
 * while it COMPILES them (`busy_timeout` is one, and `withBoundedWriteWait`
 * depends on it), so a pragma has to be compiled each time it is asked for.
 */
const KEPT = /^\s*(?:select|insert|update|delete|with)\b/i;

/**
 * Wraps `database` so that one SQL text is compiled once and its statement used
 * again. Kysely's SQLite driver compiles on every query, and an index run sends
 * the same few texts a very large number of times.
 *
 * A kept statement holds no rows and no parameters: both belong to the call.
 * That is true of `all` and `run`, which finish before they return. It is NOT
 * true of `iterate`, so a caller that streams rows must not share a text with
 * another query running at the same time; nothing in mast streams.
 *
 * @param capacity how many statements to keep. The one used longest ago is
 *   dropped first. Bounded because an `IN (…)` list makes a new text for every
 *   length, and a server's connection lives as long as the server.
 */
export function withCachedStatements(database: SqliteDatabase, capacity: number): SqliteDatabase {
  // A Map iterates in insertion order, so re-inserting on use keeps the
  // statement used longest ago first.
  const kept = new Map<string, SqliteStatement>();
  return {
    close: () => database.close(),
    prepare(text) {
      if (!KEPT.test(text)) return database.prepare(text);
      const statement = kept.get(text) ?? database.prepare(text);
      kept.delete(text);
      kept.set(text, statement);
      if (kept.size > capacity) {
        for (const oldest of kept.keys()) {
          kept.delete(oldest);
          break;
        }
      }
      return statement;
    },
  };
}
