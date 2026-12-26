/** The shortest word the trigram tokeniser of `chunk_fts` can match. */
const SHORTEST_INDEXED_WORD = 3;

/** The words of a query, in any script. */
export function wordsOf(query: string): string[] {
  return query.match(/\p{ID_Continue}+/gu) ?? [];
}

/** Whether `chunk_fts` can match the word. Counted as SQLite counts, in characters and not UTF-16 units. */
export function isLongEnough(word: string): boolean {
  return [...word].length >= SHORTEST_INDEXED_WORD;
}
