import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { sql } from 'kysely';
import type { EmptyBecauseField } from '../../ast/types.js';
import { resolveScopedPaths } from '../../search/scope.js';
import { wordsOf } from '../../search/words.js';
import type { AppContext } from '../context.js';
import { isIndexEmpty } from './_helpers.js';

/**
 * The path as the index spells it: from the project root, with `/`. The file
 * need not exist, so that one just deleted is still asked about by its name. A
 * path outside the project comes back as it was given (D365).
 */
export function storedPath(ctx: AppContext, asked: string): string {
  const root = ctx.config.resolved_project_root;
  const path = resolve(root, asked.replaceAll('\\', '/'));
  const spellings = [[root, path], [realPathOf(root), path], [realPathOf(root), realPathOf(path)]] as const;
  for (const [from, to] of spellings) {
    const fromRoot = relative(from, to).replaceAll('\\', '/');
    if (fromRoot !== '..' && !fromRoot.startsWith('../') && !isAbsolute(fromRoot)) return fromRoot;
  }
  return asked;
}

/** As {@link storedPath}, for a glob: only the project root in front of it is taken off (D366). */
export function storedPattern(ctx: AppContext, asked: string): string {
  const root = ctx.config.resolved_project_root;
  const prefix = [root, realPathOf(root)].map((path) => `${path}/`).find((path) => asked.startsWith(path));
  return prefix === undefined ? asked : asked.slice(prefix.length);
}

/** Why an answer about one file holds nothing, when that is because mast has no such file. */
export async function fileNotIndexedField(ctx: AppContext, path: string): Promise<EmptyBecauseField> {
  const known = await ctx.db.selectFrom('files').select('path')
    .where(sql<string>`LOWER(path)`, '=', path.toLowerCase()).execute();
  if (known.some((file) => file.path === path) || await isIndexEmpty(ctx)) return {};
  const [otherCase] = known;
  if (otherCase !== undefined) return { empty_because: `no such file: ${path}. The index has ${otherCase.path}: ask with that spelling.` };
  const absolute = join(ctx.config.resolved_project_root, path);
  if (isAbsolute(path) || !existsSync(absolute)) return { empty_because: `no such file: ${path}. Paths are relative to the project root.` };
  if (statSync(absolute).isDirectory()) return { empty_because: `${path} is a folder. Ask about a file, or use mast_project_skeleton with this directory.` };
  return { empty_because: `${path} exists but is not in the index: mast indexes TypeScript, JavaScript and Markdown that is not excluded. If it is new, call mast_reindex.` };
}

/** Why a search found nothing, when the question itself could not have found anything. */
export async function nothingToFindField(ctx: AppContext, query: string | null, pattern: string | null): Promise<EmptyBecauseField> {
  if (query !== null && wordsOf(query).length === 0) return { empty_because: 'the query has no word to search for: it needs a letter or a digit.' };
  if (pattern === null || await isIndexEmpty(ctx)) return {};
  const matched = await resolveScopedPaths(ctx.db, { filePattern: pattern });
  if (matched === null || matched.length > 0) return {};
  return { empty_because: `file_pattern ${pattern} matches no indexed file. Patterns are relative to the project root; a folder is written src/api/**.` };
}

function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
