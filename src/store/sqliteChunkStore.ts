import type { Db } from '../graph/db.js';
import type { Chunk } from '../ast/types.js';
import { chunkRowsForSqlite } from '../graph/sqliteBatch.js';

// ---------------------------------------------------------------------------
// Default (production) chunk store — M1, eval/GITNEXUS_COMPARISON.md §15.1.
//
// Chunks live in graph.db's `chunks` table (graph/db.ts), NOT a separate
// file — `SqliteChunkStore` wraps the SAME `Db` connection every other graph
// consumer uses, rather than opening its own. This is what makes
// `graph/populate.ts`'s `populateFile` able to write chunks inside its own
// per-file transaction (true atomicity with symbols/edges/imports/chunk_fts),
// and it means multi-process contention over chunk reads/writes routes
// through the one WAL-mode connection graph.db already serialises, instead of
// needing a second file's own locking story.
//
// This class is the WRITE-FAILURE injection point for
// indexer/__tests__/write-failures.test.ts (via `IndexOptions.chunkStoreOverride`
// -> `populateFile`'s `chunkWriter` param, see graph/populate.ts) and remains
// the general chunk-read surface every search/tool consumer depends on
// (`ChunkStore`, defined below).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Row shape — relocated from the now-deleted `store/lance.ts` (Stage 7.1,
// vector-store deletion; IMPLEMENTATION_PLAN.md "Stage 7"). `SqliteChunkStore`
// is the sole `ChunkStore` implementation now, so it owns the row shape every
// consumer (search/hybrid.ts, mcp/tools/*) reads.
// ---------------------------------------------------------------------------

export interface ChunkRecord {
  chunk_id: string;
  file_path: string;
  start_line: number;
  end_line: number;
  content: string;
  chunk_type: string;
  symbol_name: string | null;
  parent_symbol: string | null;
  is_exported: boolean;
  language: string;
  file_mtime: number;
}

// ---------------------------------------------------------------------------
// Role interface (§4.3) — the chunk-store operations real consumers use.
// Mirrors the existing `ChunkByIdSource` precedent (search/potential-matches.ts).
// ---------------------------------------------------------------------------

export interface ChunkStore {
  /** Replace all chunks for `filePath` atomically. Returns rows removed. */
  replaceChunksForFile(filePath: string, chunks: readonly Chunk[]): Promise<number>;
  /** Delete all chunks for the given files. Returns total rows removed. */
  deleteChunksForFiles(filePaths: readonly string[]): Promise<number>;
  getChunksByFilePath(filePath: string): Promise<ChunkRecord[]>;
  /** Unrecognised ids are silently skipped. */
  getChunksByIds(ids: readonly string[]): Promise<ChunkRecord[]>;
  getAllChunks(): Promise<ChunkRecord[]>;
  chunkCount(): Promise<number>;
}

export class SqliteChunkStore implements ChunkStore {
  constructor(private readonly db: Db) {}

  /**
   * Used directly by `populateFile`'s default (no-override) path via a plain
   * function reference, not this class — see `graph/populate.ts`'s
   * `replaceChunksInline`. This method exists so `SqliteChunkStore` itself is
   * a complete, independently-usable `ChunkStore` (tests construct it
   * directly, and it is a valid `chunkStoreOverride`/`ChunkWriter` source).
   */
  async replaceChunksForFile(filePath: string, chunks: readonly Chunk[]): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('chunks')
        .select((eb) => eb.fn.count<number>('chunk_id').as('count'))
        .where('file_path', '=', filePath)
        .executeTakeFirst();
      const removed = row?.count ?? 0;

      await trx.deleteFrom('chunks').where('file_path', '=', filePath).execute();
      if (chunks.length > 0) {
        // Batched to stay under SQLite's 32,766 bound-parameter ceiling
        // (Stage 4.5 S1, IMPLEMENTATION_PLAN.md) — an 11-column row caps a
        // single unbatched INSERT at ~2,978 rows; a whale file's chunks
        // otherwise throw `SqliteError: too many SQL variables` and roll
        // back this whole transaction. Batching the STATEMENT, not the
        // transaction, keeps every batch inside the same `trx`, so the
        // file's chunks still land atomically (all-or-nothing) with each
        // other — same as before, just as multiple INSERTs instead of one.
        for (const batch of chunkRowsForSqlite(chunks.map(chunkToRow))) {
          await trx.insertInto('chunks').values(batch).execute();
        }
      }
      return removed;
    });
  }

  async deleteChunksForFiles(filePaths: readonly string[]): Promise<number> {
    if (filePaths.length === 0) return 0;
    return this.db.transaction().execute(async (trx) => {
      let removed = 0;
      for (const fp of filePaths) {
        const row = await trx
          .selectFrom('chunks')
          .select((eb) => eb.fn.count<number>('chunk_id').as('count'))
          .where('file_path', '=', fp)
          .executeTakeFirst();
        removed += row?.count ?? 0;
        await trx.deleteFrom('chunks').where('file_path', '=', fp).execute();
      }
      return removed;
    });
  }

  async getChunksByFilePath(filePath: string): Promise<ChunkRecord[]> {
    const rows = await this.db
      .selectFrom('chunks')
      .selectAll()
      .where('file_path', '=', filePath)
      .execute();
    return rows.map(rowToChunkRecord);
  }

  async getChunksByIds(ids: readonly string[]): Promise<ChunkRecord[]> {
    if (ids.length === 0) return [];
    // Deliberately unbatched, and the bound is re-derived here rather than
    // recalled: the largest id set any call site passes is 200 — `fused.ts`'s
    // `candidateLimit = limit * 4` with `limit` capped at 50 by
    // `mcp/tools/search.ts`'s schema — and `potential-matches.ts` passes at
    // most its own limit of 50. That is well under SQLite's bound-parameter
    // ceiling (`SQLITE_MAX_VARIABLES` = 32,766, `graph/sqliteBatch.ts`), so no
    // batching is needed. This comment read "50" until 2026-08-20, which was
    // the pre-`candidateLimit` figure; the conclusion was unaffected, but the
    // number is what a future reader would check the ceiling against.
    const rows = await this.db
      .selectFrom('chunks')
      .selectAll()
      .where('chunk_id', 'in', ids as string[])
      .execute();
    return rows.map(rowToChunkRecord);
  }

  async getAllChunks(): Promise<ChunkRecord[]> {
    const rows = await this.db.selectFrom('chunks').selectAll().execute();
    return rows.map(rowToChunkRecord);
  }

  // Every row, not every `chunk_id`: that one reads the largest index of the
  // table, 0.5 to 0.9 s on a large project when it is not in memory.
  async chunkCount(): Promise<number> {
    const row = await this.db
      .selectFrom('chunks')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .executeTakeFirst();
    return row?.count ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Row <-> domain conversions
// ---------------------------------------------------------------------------

function chunkToRow(c: Chunk): {
  chunk_id: string;
  file_path: string;
  start_line: number;
  end_line: number;
  content: string;
  chunk_type: string;
  symbol_name: string | null;
  parent_symbol: string | null;
  is_exported: 0 | 1;
  language: string;
  file_mtime: number;
} {
  return {
    chunk_id:      c.chunk_id,
    file_path:     c.file_path,
    start_line:    c.start_line,
    end_line:      c.end_line,
    content:       c.content,
    chunk_type:    c.chunk_type,
    symbol_name:   c.symbol_name,
    parent_symbol: c.parent_symbol,
    is_exported:   c.is_exported ? 1 : 0,
    language:      c.language,
    file_mtime:    c.file_mtime,
  };
}

/**
 * Explicit `0|1` -> `boolean` conversion at the store boundary. SQLite stores
 * booleans as INTEGER (`BoolCol` convention, graph/db.ts) — every read here
 * converts back to `boolean` explicitly so `SearchResult.is_exported`
 * (search/hybrid.ts) and every MCP tool response never silently ships a
 * number where a client expects `true`/`false`.
 */
function rowToChunkRecord(r: {
  chunk_id: string;
  file_path: string;
  start_line: number;
  end_line: number;
  content: string;
  chunk_type: string;
  symbol_name: string | null;
  parent_symbol: string | null;
  is_exported: number;
  language: string;
  file_mtime: number;
}): ChunkRecord {
  return {
    chunk_id:      r.chunk_id,
    file_path:     r.file_path,
    start_line:    r.start_line,
    end_line:      r.end_line,
    content:       r.content,
    chunk_type:    r.chunk_type,
    symbol_name:   r.symbol_name,
    parent_symbol: r.parent_symbol,
    is_exported:   r.is_exported === 1,
    language:      r.language,
    file_mtime:    r.file_mtime,
  };
}
