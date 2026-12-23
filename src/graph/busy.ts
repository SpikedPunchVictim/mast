/** better-sqlite3 attaches a SQLite result code to the `code` property of every error it throws (`SqliteError`, `lib/sqlite-error.js`). */
interface SqliteCodedError {
  readonly code: string;
}

function hasSqliteCode(err: unknown): err is SqliteCodedError {
  return err instanceof Error && 'code' in err && typeof (err as { code: unknown }).code === 'string';
}

/**
 * `SQLITE_BUSY_SNAPSHOT` (and plain `SQLITE_BUSY`) are the only codes this
 * function treats as recoverable.
 *
 * Originally (F13): F12's monotonic-guard `SELECT` turned `populateFile`'s
 * transaction into a read-then-write shape, which — under Kysely's deferred
 * `BEGIN` (`sqlite-driver.js`) — could make the transaction's snapshot
 * go stale if another writer committed in between; a fresh transaction takes
 * a fresh snapshot and usually succeeds (E7-r2, `eval/e7-round2.json`, 52
 * occurrences across 23/32 real runs).
 *
 * F11 moved `populateFile` to `BEGIN IMMEDIATE` (`graph/populate.ts`), which
 * eliminates that specific `SQLITE_BUSY_SNAPSHOT` failure mode at the source
 * — it takes the write reservation up front instead of discovering
 * contention on commit. This retry-then-map loop stays as the backstop §9.0
 * requires regardless: `populateFile`'s own short `busy_timeout`
 * (`IMMEDIATE_WRITE_BUSY_TIMEOUT_MS`) can still be legitimately exhausted
 * under real contention (surfacing as plain `SQLITE_BUSY`), and a retry with
 * a fresh transaction is still the correct response to either code. Any
 * other `SQLITE_*` code (constraint violation, corruption, disk full, ...)
 * is a genuinely unexpected failure, not TOCTOU noise — conflating it with
 * "busy" would repeat the parse_errors/write_errors misclassification this
 * codebase already fixed once (`indexer/__tests__/write-failures.test.ts`),
 * so it is deliberately excluded here and left to propagate.
 */
export function isRetryableBusySnapshot(err: unknown): boolean {
  return hasSqliteCode(err) && (err.code === 'SQLITE_BUSY_SNAPSHOT' || err.code === 'SQLITE_BUSY');
}
