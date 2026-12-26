import fg from 'fast-glob';
import { readDiskStamp, type DiskStamp } from '../store/file-stamp.js';
import { join, resolve } from 'node:path';
import type { MastConfig } from '../ast/types.js';
import { stateDirBelowRoot, walkPatterns } from './scope.js';
import { gitIgnoredFilter } from './git-files.js';
import { UserError } from '../user-error.js';

export interface FileEntry extends DiskStamp {
  /** Absolute path to the file. */
  readonly path: string;
  /** Relative path from project root (used as the stored `file_path`). */
  readonly relativePath: string;
}

/**
 * Convert a glob pattern to a RegExp.
 * `**\/` — matches zero or more leading directories
 * `**`   — matches any sequence including `/`
 * `*`    — matches any sequence not containing `/`
 * `?`    — matches a single non-`/` character
 * `{a,b}` — matches either, nested or not
 * A leading `./` is dropped, and a trailing `/` stands for all under it. Every
 * other character is itself, `[` and `(` too: they are common in the names of
 * route folders.
 *
 * Lives in the walker (file-discovery domain) because both watch mode and the
 * MCP tools' `file_pattern` filters need the same glob semantics — and because
 * `walkProject` below hands the same patterns to fast-glob, so this function's
 * output has to agree with fast-glob's for the same pattern. It is checked
 * against fast-glob directly by `__tests__/glob-to-regex.test.ts`.
 *
 * Written as a single left-to-right scan rather than a chain of `.replace`
 * calls. The chain was re-entrant: each rule rewrote the output of the ones
 * before it, so `**` → `.*` left a `*` for the `*` rule to turn into
 * `.[^/]*`, and `**\/` → `(.+/)?` left a `?` for the `?` rule to turn into
 * `(.+/)[^/]`. Every shipped default in `exclude_patterns` (`store/config.ts`)
 * contains one of those two sequences, so every one of them compiled to a
 * regex that matched neither the directory it named nor its contents.
 */
export function globToRegex(pattern: string): RegExp {
  return new RegExp(`^${globSource(pattern.replace(/^(?:\.\/)+/, '').replace(/\/$/, '/**'))}$`);
}

function globSource(pattern: string): string {
  let rx = '';
  let i = 0;
  while (i < pattern.length) {
    const braces = pattern.startsWith('{', i) ? bracesAt(pattern, i) : null;
    if (braces !== null) {
      rx += `(?:${braces.choices.map(globSource).join('|')})`;
      i = braces.end;
    } else if (pattern.startsWith('**/', i)) {
      // Optional, so `**\/x` matches a bare `x` at the root — fast-glob's
      // reading of the same pattern.
      rx += '(?:.+/)?';
      i += 3;
    } else if (pattern.startsWith('**', i)) {
      rx += '.*';
      i += 2;
    } else if (pattern.startsWith('*', i)) {
      rx += '[^/]*';
      i += 1;
    } else if (pattern.startsWith('?', i)) {
      rx += '[^/]';
      i += 1;
    } else {
      rx += pattern.charAt(i).replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  return rx;
}

/** The choices of the `{a,b}` at `start`, and where it ends. Null when it is not closed or has no comma, which is plain text. */
function bracesAt(pattern: string, start: number): { readonly choices: readonly string[]; readonly end: number } | null {
  const choices: string[] = [];
  let depth = 0;
  let from = start + 1;
  for (let i = start; i < pattern.length; i += 1) {
    const char = pattern.charAt(i);
    if (char === '{') depth += 1;
    if (char === '}') depth -= 1;
    if ((char === ',' && depth === 1) || depth === 0) {
      choices.push(pattern.slice(from, i));
      from = i + 1;
    }
    if (depth === 0) return choices.length > 1 ? { choices, end: i + 1 } : null;
  }
  return null;
}

/**
 * The message for a directory the walk may not read, or null for any other
 * error. The walk stops there instead of skipping it: an index built around an
 * unreadable directory would report itself complete.
 */
function unreadableDirectoryError(err: unknown, projectRoot: string): UserError | null {
  if (!(err instanceof Error) || !('code' in err) || !('path' in err)) return null;
  if ((err.code !== 'EACCES' && err.code !== 'EPERM') || typeof err.path !== 'string') return null;
  const relativePath = err.path.startsWith(`${projectRoot}/`) ? err.path.slice(projectRoot.length + 1) : null;
  return new UserError(
    `cannot read ${err.path}: permission denied. Make it readable` +
      (relativePath === null ? '.' : `, or add ${JSON.stringify(join(relativePath, '**'))} to exclude_patterns in mast.config.json.`),
  );
}

/**
 * Walk the project and return all indexable files.
 *
 * Applies `file_extensions` allowlist, `exclude_patterns` denylist and the
 * `include_dot_dirs` opt-in from config. Results are sorted lexicographically by `relativePath` (D1,
 * IMPLEMENTATION_PLAN.md Stage 4): fast-glob returns filesystem order, which
 * varies between identical runs — and because edge insertion order feeds the
 * bare-name fallback in `insertEdges`' name resolution, two identical index
 * runs produced edge sets differing by ±4/3,940 (§15.5). Sorting here makes
 * every downstream consumer (index order, manifest, edge insertion)
 * deterministic at the source. Callers still must not attach SEMANTIC meaning
 * to the order — the guarantee is reproducibility, not priority.
 *
 * @throws UserError when a directory in the walk cannot be read.
 */
export async function walkProject(config: MastConfig): Promise<FileEntry[]> {
  return [...(await walkWithSettings(config)).files];
}

export interface ProjectWalk {
  readonly files: readonly FileEntry[];
  /** Every tsconfig.json and package.json met on the way, absolute: they decide where imports lead. */
  readonly settingsFiles: readonly string[];
}

const isSettingsFile = (path: string): boolean => path.endsWith('/tsconfig.json') || path.endsWith('/package.json');

/** {@link walkProject}, and the files beside the source that say where its imports lead. */
export async function walkWithSettings(config: MastConfig): Promise<ProjectWalk> {
  // No `dot: true`: a dot directory is walked only when `include_dot_dirs` names
  // it, which `walkPatterns` turns into a pattern of its own (ADR 018).
  const patterns = walkPatterns(config.file_extensions, config.include_dot_dirs);

  // The state directory is never source, and watch mode never reports a path
  // inside it. Without this it stayed out only through the default pattern
  // `.mast/**`, so one with another name was indexed and then never heard (D076).
  const stateDir = stateDirBelowRoot(config.project_root, resolve(config.project_root, config.state_dir));

  const isGitIgnored = config.respect_gitignore ? await gitIgnoredFilter(config.project_root) : null;

  let paths: string[];
  try {
    paths = await fg([...patterns, '**/{tsconfig,package}.json'], {
      cwd: config.project_root,
      ignore: [
        ...config.exclude_patterns,
        ...(stateDir !== null ? [`${fg.escapePath(stateDir)}/**`] : []),
      ],
      absolute: true,
      onlyFiles: true,
      followSymbolicLinks: false,
    });
  } catch (err) {
    throw unreadableDirectoryError(err, config.project_root) ?? err;
  }

  const settingsFiles = paths.filter(isSettingsFile);
  paths = paths.filter((path) => !isSettingsFile(path));

  const entries: FileEntry[] = [];
  for (const absPath of paths) {
    const relativePath = absPath
      .slice(config.project_root.length)
      .replace(/^\//, '');
    if (isGitIgnored?.(relativePath) === true) continue;
    try {
      const stamp = readDiskStamp(absPath);
      entries.push({
        path: absPath,
        relativePath,
        ...stamp,
      });
    } catch {
      // File disappeared between glob and stat — skip silently.
    }
  }

  // D1: localeCompare is locale-sensitive and would make "deterministic"
  // depend on the host locale — plain code-unit comparison does not.
  entries.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
  return { files: entries, settingsFiles };
}

/**
 * Build a `{ relativePath → mtime }` snapshot map from `walkProject` results.
 * Stored as `file_manifest.json` at the end of each index run.
 */
export function buildManifest(entries: readonly FileEntry[]): Record<string, number> {
  const manifest: Record<string, number> = {};
  for (const entry of entries) {
    manifest[entry.relativePath] = entry.mtime;
  }
  return manifest;
}

/**
 * Compare the current filesystem scan against the previous manifest.
 * Returns sets of paths for changed, new, and deleted files.
 */
export function diffManifest(
  current: readonly FileEntry[],
  previousManifest: Record<string, number>,
): {
  stale: FileEntry[];       // mtime changed
  added: FileEntry[];       // not in previous manifest
  deleted: string[];        // in previous manifest but not in current scan
} {
  const currentPaths = new Set(current.map((e) => e.relativePath));

  const stale: FileEntry[] = [];
  const added: FileEntry[] = [];

  for (const entry of current) {
    const prevMtime = previousManifest[entry.relativePath];
    if (prevMtime === undefined) {
      added.push(entry);
    } else if (entry.mtime !== prevMtime) {
      // Different, not newer: `cp -p`, `mv` and `tar` replace a file under an older mtime (D323).
      stale.push(entry);
    }
  }

  const deleted = Object.keys(previousManifest).filter(
    (p) => !currentPaths.has(p),
  );

  return { stale, added, deleted };
}
