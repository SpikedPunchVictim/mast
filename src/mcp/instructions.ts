/**
 * The MCP `instructions` string sent in the `initialize` result (ADR 017 §6).
 * One paragraph: a client may place it in the model's context verbatim, so every
 * sentence has to earn its tokens.
 */
export const SERVER_INSTRUCTIONS =
  'mast is an AST-level index of this repository\'s TypeScript, JavaScript and Markdown. ' +
  'To find code — a symbol, its callers, a module\'s exports — call mast_search (or mast_signature, mast_callers, mast_exports) before using grep, glob or reading whole files: it returns ranked declarations, not line matches. ' +
  'Markdown sections are ranked with code: pass language: \'typescript\' to leave docs out, or language: \'markdown\' for docs only. ' +
  'Use grep for other languages, non-code files, or an exact regex over text. ' +
  'An empty result is not proof of absence: check index_empty and unindexed_files on the response, and call mast_reindex after creating or renaming files. ' +
  'In a git worktree the server was not started in, pass its absolute path as root on every call; without it the answer is about another checkout.';
