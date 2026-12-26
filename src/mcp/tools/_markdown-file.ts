import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { MarkdownExtractor, scanMarkdown, type MarkdownScan } from '../../ast/extractors/markdown.js';

const MARKDOWN_EXTENSIONS: readonly string[] = new MarkdownExtractor().extensions;

/** A caller-named path that resolved to something inside the project root. */
export type ResolvedPath =
  | { readonly ok: true; readonly relativePath: string; readonly absolutePath: string; readonly isDirectory: boolean }
  | { readonly ok: false; readonly error: string };

export type MarkdownRead =
  | { readonly ok: true; readonly relativePath: string; readonly scan: MarkdownScan }
  | { readonly ok: false; readonly error: string };

/**
 * Resolve a path an agent passed, relative to the project root. The tools that
 * read file text take paths from outside the process, so a path is refused
 * when it leaves the root either by `..` or through a symlink: these tools
 * read only what the project holds.
 */
export function resolveInsideRoot(projectRoot: string, requested: string): ResolvedPath {
  const absolutePath = resolve(projectRoot, requested);
  if (!isInside(projectRoot, absolutePath)) return { ok: false, error: 'outside the project root' };
  let realPath: string;
  try {
    realPath = realpathSync(absolutePath);
  } catch {
    return { ok: false, error: 'no such file or directory' };
  }
  if (!isInside(realpathSync(projectRoot), realPath)) {
    return { ok: false, error: 'outside the project root (through a symlink)' };
  }
  return {
    ok: true,
    relativePath: relative(projectRoot, absolutePath).split(sep).join('/'),
    absolutePath,
    isDirectory: statSync(realPath).isDirectory(),
  };
}

/** Read and scan one Markdown file inside the project root. */
export function readMarkdownFile(projectRoot: string, requested: string): MarkdownRead {
  const resolved = resolveInsideRoot(projectRoot, requested);
  if (!resolved.ok) return resolved;
  if (resolved.isDirectory) return { ok: false, error: 'a directory, not a file' };
  if (!isMarkdownPath(resolved.relativePath)) {
    return { ok: false, error: 'not a Markdown file; use mast_exports or mast_signature for code' };
  }
  let text: string;
  try {
    text = readFileSync(resolved.absolutePath, 'utf8');
  } catch (error) {
    // Of several files asked for, the others still get an answer (D390).
    return { ok: false, error: `cannot be read (${(error as NodeJS.ErrnoException).code ?? String(error)})` };
  }
  return { ok: true, relativePath: resolved.relativePath, scan: scanMarkdown(text) };
}

export function isMarkdownPath(path: string): boolean {
  return MARKDOWN_EXTENSIONS.includes(extname(path).toLowerCase());
}

function isInside(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  // `..notes.md` at the root is inside; only a whole `..` segment leaves it.
  return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}
