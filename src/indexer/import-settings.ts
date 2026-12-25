import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { loadConfig } from 'tsconfig-paths';
import { z } from 'zod';
import type { Db } from '../graph/db.js';
import { findImportersOfFiles, markEdgeRepairsPending } from '../graph/importer-repair.js';
import { replaceJsonFile } from '../store/state-dir.js';
import { clearImportResolverCache, getImportResolver, readWorkspacePackages } from './import-resolver.js';

// ---------------------------------------------------------------------------
// What decides where an import that is not a relative path leads: the `paths` of
// each tsconfig.json, and the names and entries of the workspace packages. An
// index keeps the ones its links were made with, so that a run can tell which
// files import something that now leads elsewhere (D351).
// ---------------------------------------------------------------------------

const aliasesSchema = z.object({
  /** Project-relative, so that a worktree reads the same as the main checkout. */
  base: z.string(),
  paths: z.record(z.string(), z.array(z.string())),
  matchAll: z.boolean(),
});

const packageSchema = z.object({
  /** Project-relative. */
  dir: z.string(),
  /** Everything the resolver reads of its package.json, as text to compare. */
  entries: z.string(),
});

const importSettingsSchema = z.object({
  /** By project-relative directory of the tsconfig.json; '' is the project root. */
  aliases: z.record(z.string(), aliasesSchema),
  packages: z.record(z.string(), packageSchema),
});

type Aliases = Readonly<z.infer<typeof aliasesSchema>>;
type PackageEntries = Readonly<z.infer<typeof packageSchema>>;
export type ImportSettings = Readonly<z.infer<typeof importSettingsSchema>>;

const NONE: ImportSettings = { aliases: {}, packages: {} };
const FILE = 'import_settings.json';
const byName = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number => (a < b ? -1 : a > b ? 1 : 0);

/** The files `extends` leads to by a relative path. One from a package changes with an install, and is not followed. */
function extendedBy(file: string, seen: Set<string>): void {
  if (seen.has(file)) return;
  let text: string;
  try { text = readFileSync(file, 'utf-8'); } catch { return; }
  seen.add(file);
  const value = /"extends"\s*:\s*(\[[^\]]*\]|"[^"]*")/.exec(text)?.[1] ?? '';
  for (const [, target] of value.matchAll(/"([^"]*)"/g)) {
    if (target === undefined || !/^\.{0,2}\//.test(target)) continue;
    const path = resolve(dirname(file), target);
    extendedBy(existsSync(path) && statSync(path).isFile() ? path : `${path}.json`, seen);
  }
}

function aliasesOf(projectRoot: string, dir: string): Aliases | null {
  try {
    const config = loadConfig(dir);
    if (config.resultType !== 'success' || Object.keys(config.paths).length === 0) return null;
    return { base: relative(projectRoot, config.absoluteBaseUrl), paths: config.paths, matchAll: config.addMatchAll !== false };
  } catch {
    return null; // The resolver passes it over as well, and says so.
  }
}

interface Reading { readonly signature: string; readonly files: readonly string[]; readonly settings: ImportSettings }
const lastReading = new Map<string, Reading>();

const signatureOf = (files: readonly string[]): string =>
  files.map((file) => { const s = statSync(file, { throwIfNoEntry: false }); return s === undefined ? `${file} -` : `${file} ${s.mtimeMs} ${s.ctimeMs} ${s.size}`; }).join('\n');

/** @param listed every tsconfig.json and package.json the project walk met, absolute. */
export function readImportSettings(projectRoot: string, listed: readonly string[]): ImportSettings {
  const last = lastReading.get(projectRoot);
  const known = [...new Set([...listed, ...(last?.files ?? [])])].sort();
  if (last !== undefined && last.signature === signatureOf(known)) return last.settings;

  const read = new Set<string>();
  const aliases: [string, Aliases][] = [];
  const root = aliasesOf(projectRoot, projectRoot);
  if (root !== null) aliases.push(['', root]);
  // Also where there is none: one may be made, and the nearest above is the one used.
  const above: string[] = [];
  for (let dir = projectRoot; ; dir = dirname(dir)) {
    above.push(join(dir, 'tsconfig.json'), join(dir, 'pnpm-workspace.yaml'));
    if (read.size === 0) extendedBy(join(dir, 'tsconfig.json'), read);
    if (dirname(dir) === dir) break;
  }
  for (const file of listed) {
    if (!file.endsWith('/tsconfig.json') || dirname(file) === projectRoot) continue;
    extendedBy(file, read);
    const own = aliasesOf(projectRoot, dirname(file));
    if (own !== null) aliases.push([relative(projectRoot, dirname(file)), own]);
  }
  const workspace = readWorkspacePackages(projectRoot);
  const packages = workspace.packages.map(({ name, dir, ...entries }): [string, PackageEntries] => [name, { dir: relative(projectRoot, dir), entries: JSON.stringify(entries) }]);
  const settings: ImportSettings = { aliases: Object.fromEntries(aliases.sort(byName)), packages: Object.fromEntries(packages.sort(byName)) };
  const files = [...new Set([...listed, ...read, ...workspace.files, ...above])].sort();
  // Nothing else tells the resolvers of this thread that what they read has changed.
  if (last === undefined || JSON.stringify(last.settings) !== JSON.stringify(settings)) clearImportResolverCache();
  lastReading.set(projectRoot, { signature: signatureOf(files), files, settings });
  return settings;
}

const SOURCE_EXTENSION = /\.(?:d\.)?[mc]?[jt]sx?$/;
const withoutExtension = (path: string): string => path.replace(/(?:\.d)?\.[^./]+$/, '');
/** What stands for `*` where `text` fits `pattern`; '' where they are the same and there is none. */
function starOf(pattern: string, text: string): string | null {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === text ? '' : null;
  const [head, tail] = [pattern.slice(0, star), pattern.slice(star + 1)];
  return text.length >= head.length + tail.length && text.startsWith(head) && text.endsWith(tail) ? text.slice(head.length, text.length - tail.length) : null;
}

/** What a file added or deleted may change for imports by an alias or a package name. */
export interface ReachedByName {
  /** Files with such an import that led to no file. */
  readonly importers: readonly string[];
  /** Files with such an `export *` that led to no file. */
  readonly barrels: readonly string[];
  /** Files, or names for them without an extension, that the same specifier could have reached instead. */
  readonly rivals: readonly string[];
}

/** The specifiers by which an alias leads to one of `paths`, and where else each could lead. */
function namedByAliases(settings: ImportSettings, paths: readonly string[]): { readonly specifiers: ReadonlySet<string>; readonly rivals: ReadonlySet<string> } {
  const specifiers = new Set<string>();
  const rivals = new Set<string>();
  const names = paths.flatMap((path) => {
    const stem = withoutExtension(path);
    return stem.endsWith('/index') ? [stem, stem.slice(0, -'/index'.length)] : [stem];
  });
  for (const { base, paths: aliases, matchAll } of Object.values(settings.aliases)) {
    const patterns = [...Object.entries(aliases), ...(matchAll ? [['*', ['*']] as const] : [])].map(([key, targets]) => ({
      key,
      // `./app.config` may be a name without its extension, or with one.
      targets: [...new Set(targets.flatMap((target) => {
        const path = normalize(join(base, target));
        return [path, withoutExtension(path)];
      }))],
    }));
    for (const { key, targets } of patterns) {
      for (const target of targets) {
        for (const name of names) {
          const star = starOf(target, name);
          if (star === null) continue;
          const specifier = key.replace('*', () => star);
          specifiers.add(specifier);
          for (const other of patterns) {
            const theirs = starOf(other.key, specifier);
            if (theirs === null) continue;
            for (const rival of other.targets) rivals.add(`${rival.replace('*', () => theirs)}.any`);
          }
        }
      }
    }
  }
  return { specifiers, rivals };
}

/** Finds what has to be linked again when `paths` were added or deleted and the settings are as they were (D358). */
export async function reachedByName(db: Db, projectRoot: string, paths: readonly string[]): Promise<ReachedByName> {
  const settings = lastReading.get(projectRoot)?.settings;
  if (settings === undefined || paths.length === 0) return { importers: [], barrels: [], rivals: [] };
  const importers = new Set<string>();
  const named = namedByAliases(settings, paths);
  const specifiers = named.specifiers;
  const rivals = new Set(named.rivals);
  const packages = Object.entries(settings.packages)
    .filter(([, { dir }]) => dir === '' || paths.some((path) => path.startsWith(`${dir}/`)))
    .map(([name]) => name);
  if (specifiers.size === 0 && packages.length === 0) return { importers: [], barrels: [], rivals: [...rivals] };
  const isNamed = (module: string): boolean => specifiers.has(module) || specifiers.has(module.replace(SOURCE_EXTENSION, ''));
  const isOfPackage = (module: string): boolean => packages.some((name) => module === name || module.startsWith(`${name}/`));

  const rows = await db.selectFrom('imports as i').innerJoin('files as f', 'f.id', 'i.file_id')
    .select(['i.module', 'i.resolved_path', 'f.path']).where('i.module', 'not like', '.%').execute();
  const led = new Map<string, string | null>();
  for (const { module, resolved_path, path } of rows) {
    if (isNamed(module)) {
      if (resolved_path === null) importers.add(path);
    } else if (isOfPackage(module)) {
      if (!led.has(module)) led.set(module, getImportResolver(projectRoot).resolve(module, path).resolvedPath);
      if (led.get(module) === resolved_path) continue;
      if (resolved_path === null) importers.add(path);
      else rivals.add(`${withoutExtension(resolved_path)}.any`);
    }
  }
  const stars = await db.selectFrom('star_reexport_unresolved as u').innerJoin('files as f', 'f.id', 'u.file_id')
    .select(['u.module', 'f.path']).where('u.module', 'not like', '.%').execute();
  const barrels = stars.filter(({ module }) => isNamed(module) || isOfPackage(module)).map(({ path }) => path);
  return { importers: [...importers], barrels: [...new Set(barrels)], rivals: [...rivals] };
}

/** Names what the resolvers of this process read, for a thread that has one of its own. */
export function importSettingsKey(projectRoot: string): string {
  const settings = lastReading.get(projectRoot)?.settings;
  return settings === undefined ? '' : createHash('sha1').update(JSON.stringify(settings)).digest('hex');
}

/** What the stored links were made with. An index that does not say is taken to have used none, so every alias counts as changed. */
export function storedImportSettings(stateDir: string): ImportSettings {
  try {
    return importSettingsSchema.parse(JSON.parse(readFileSync(join(stateDir, FILE), 'utf-8')));
  } catch {
    return NONE;
  }
}

export function storeImportSettings(stateDir: string, settings: ImportSettings): void {
  replaceJsonFile(join(stateDir, FILE), settings);
}

export const sameImportSettings = (a: ImportSettings, b: ImportSettings): boolean => JSON.stringify(a) === JSON.stringify(b);

function nearest<T>(from: string, has: (dir: string) => T | undefined): T | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const at = dir === '.' ? '' : dir;
    const found = has(at);
    if (found !== undefined || at === '') return found;
  }
}

/** Alias patterns that no longer mean what they did for the files whose nearest tsconfig is this one. */
function changedPatterns(before: Aliases | undefined, now: Aliases | undefined): string[] {
  const moved = before?.base !== now?.base;
  const keys = new Set([...Object.keys(before?.paths ?? {}), ...Object.keys(now?.paths ?? {})]);
  const changed = [...keys].filter((key) => moved || JSON.stringify(before?.paths[key]) !== JSON.stringify(now?.paths[key]));
  if ((moved && (before?.matchAll === true || now?.matchAll === true)) || (before?.matchAll ?? false) !== (now?.matchAll ?? false)) changed.push('*');
  return changed;
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Says of a file's text whether it names a module by something that changed. Over-approximates: any quoted string counts. */
export function namesChangedImport(before: ImportSettings, now: ImportSettings): (path: string, text: string) => boolean {
  const packages = [...new Set([...Object.keys(before.packages), ...Object.keys(now.packages)])]
    .filter((name) => JSON.stringify(before.packages[name]) !== JSON.stringify(now.packages[name]))
    .map((name) => `${escaped(name)}(?:/|['"\`])`);
  const scopes = new Map<string, RegExp | null>();
  for (const dir of new Set(['', ...Object.keys(before.aliases), ...Object.keys(now.aliases)])) {
    const patterns = changedPatterns(nearest(dir, (d) => before.aliases[d]), nearest(dir, (d) => now.aliases[d]))
      .map((key) => { const star = key.indexOf('*'); return star === -1 ? `${escaped(key)}['"\`]` : star === 0 ? '[^./]' : escaped(key.slice(0, star)); });
    const all = [...packages, ...patterns];
    scopes.set(dir, all.length === 0 ? null : new RegExp(`['"\`](?:${all.join('|')})`));
  }
  return (path, text) => nearest(dirname(path), (dir) => scopes.get(dir))?.test(text) === true;
}

/**
 * Has the files that import something which now leads elsewhere parsed again, and
 * every file that uses one of them linked again: what a file shows to others leaves
 * out where its own imports lead, so a barrel would look the same as before.
 */
export async function markFilesToResolveAgain(db: Db, projectRoot: string, before: ImportSettings, now: ImportSettings): Promise<number> {
  const names = namesChangedImport(before, now);
  const files = await db.selectFrom('files').select(['id', 'path']).execute();
  const marked = files.filter(({ path }) => {
    try { return names(path, readFileSync(join(projectRoot, path), 'utf-8')); } catch { return false; }
  });
  const ids = marked.map(({ id }) => id);
  await db.transaction().execute(async (trx) => {
    for (let i = 0; i < ids.length; i += 500) {
      const some = ids.slice(i, i + 500);
      await trx.updateTable('files').set({ written_by: null }).where('id', 'in', some).execute();
      await trx.deleteFrom('file_faces').where('file_id', 'in', some).execute();
    }
  });
  // Also those with no link left to go by: `ns` of `export * as ns from '@app/m'` is no
  // declaration, so while the alias led nowhere nothing tied its users to this file.
  await markEdgeRepairsPending(db, await findImportersOfFiles(db, marked.map(({ path }) => path)));
  return ids.length;
}
