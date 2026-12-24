import { sql } from 'kysely';
import type { Db } from '../db.js';

/**
 * Compares `chunk_fts` with the `chunks` rows it reads its text from, and
 * throws when they differ. The 1 is what asks FTS5 for that comparison: without
 * it only the index's own structure is checked. A plain `SELECT` from
 * `chunk_fts` cannot stand in for this, because it is answered from `chunks`.
 */
export async function checkChunkSearchIndex(db: Db): Promise<void> {
  await sql`INSERT INTO chunk_fts(chunk_fts, rank) VALUES ('integrity-check', 1)`.execute(db);
}
