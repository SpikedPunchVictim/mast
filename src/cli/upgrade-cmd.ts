import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, isAbsolute } from 'node:path';
import type { Command } from 'commander';
import { CLI_VERSION, PACKAGE_NAME } from './version.js';
import { homedir } from 'node:os';
import { findInstalledArtifacts, readFileOrNull, type InstalledArtifacts } from './installed-artifacts.js';
import { resolveConfig, CURRENT_SCHEMA_VERSION } from '../store/config.js';
import { compareSchemaVersions } from '../store/index-stamp.js';

/**
 * `mast upgrade` — checks and instructs. It deliberately does NOT perform the upgrade.
 *
 * Two reasons, both practical rather than stylistic. A CLI cannot reliably know how it
 * was installed — global, devDependency, dlx, a monorepo catalog — and guessing wrong
 * means running the wrong command in someone's repository. And self-mutating requires
 * write access to its own install directory, which is exactly what fails in CI and
 * containers.
 *
 * What the package manager *cannot* do is the reason this command exists at all:
 * upgrading across a schema-version change makes `runIndex` empty the index and reindex
 * from scratch (`indexer/index.ts`; a server's writer does it at startup, D243), and until
 * it has run every read refuses the old index (ADR 019). On a 150k-chunk monorepo that is minutes of
 * silence on the next `serve`, and `pnpm up` will never mention it. Telling the user
 * before they upgrade is this command's whole job.
 */

export type InstallKind = 'local' | 'global' | 'source';
export type PackageManager = 'pnpm' | 'npm' | 'yarn';

/** Just the part of a `Response` this module reads, so a test can supply one without a cast. */
export interface RegistryResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

/**
 * Just the part of `fetch` this module uses, injected for the same reason `LatestVersionLookup`
 * is: a test must be able to drive the request *and* its reply. Stubbing only the reply is how
 * the request went unchecked for a whole release (D265). `headers` is a plain mutable record
 * rather than `readonly` because that is what `HeadersInit` accepts.
 */
export type RegistryFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<RegistryResponse>;

/**
 * What the registry said about the latest release. The three cases are kept apart because two of
 * them call for opposite responses: `unreachable` is the user's network and theirs to fix,
 * `refused` is a request mast built wrong and ours to fix. Collapsing them into one `null` is
 * what made D265 invisible — every user was told their network was down, on every run (S-11).
 */
export type LatestVersion =
  | { readonly kind: 'version'; readonly version: string }
  | { readonly kind: 'unreachable' }
  /** The registry answered, and the answer carried no version. `status` is what to report. */
  | { readonly kind: 'refused'; readonly status: number };

export interface UpgradeFacts {
  readonly current: string;
  /** What the registry said. Never conflated with "current" — see `LatestVersion`. */
  readonly latest: LatestVersion;
  readonly installKind: InstallKind;
  readonly packageManager: PackageManager;
  readonly currentSchema: string;
  /** Schema recorded in the user's index, or `null` if never indexed. */
  readonly indexedSchema: string | null;
  readonly chunkCount: number | null;
  /** What of mast's hooks, rules files and skill blocks is installed here and under the user's home. */
  readonly installed: InstalledArtifacts;
}

/** Semver compare, prerelease-aware. Returns <0, 0, or >0. */
export function comparePackageVersions(a: string, b: string): number {
  const split = (v: string): { nums: readonly number[]; pre: string } => {
    const [core = '', ...rest] = v.split('-');
    return { nums: core.split('.').map((n) => Number(n) || 0), pre: rest.join('-') };
  };
  const x = split(a), y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  // Equal cores: a prerelease sorts BEFORE its release (1.0.0-rc.1 < 1.0.0).
  if (x.pre === y.pre) return 0;
  if (x.pre === '') return 1;
  if (y.pre === '') return -1;
  return comparePrereleases(x.pre.split('.'), y.pre.split('.'));
}

/** By semver's rule 11: part by part, numbers by value and before words, and the shorter first (D386). */
function comparePrereleases(a: readonly string[], b: readonly string[]): number {
  for (const [i, left] of a.entries()) {
    const right = b[i];
    if (right === undefined) return 1;
    if (left === right) continue;
    const isNumber = [left, right].map((part) => /^\d+$/.test(part));
    if (isNumber[0] && isNumber[1]) return Number(left) - Number(right);
    if (isNumber[0] !== isNumber[1]) return isNumber[0] ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return -1;
}

/**
 * Classifies how this binary was installed, from the directory it is executing out of.
 * `node_modules` under the project being indexed is a dependency; `node_modules`
 * elsewhere is a global prefix; anything else is a checkout.
 */
export function detectInstallKind(moduleDir: string, projectRoot: string): InstallKind {
  if (!moduleDir.includes('node_modules')) return 'source';
  const rel = relative(projectRoot, moduleDir);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? 'local' : 'global';
}

export function upgradeCommandFor(kind: InstallKind, pm: PackageManager): string {
  if (kind === 'source') return 'git pull && pnpm install && pnpm build';
  if (kind === 'global') {
    return pm === 'npm' ? `npm install -g ${PACKAGE_NAME}@latest`
         : pm === 'yarn' ? `yarn global add ${PACKAGE_NAME}@latest`
         : `pnpm add -g ${PACKAGE_NAME}@latest`;
  }
  return pm === 'npm' ? `npm install --save-dev ${PACKAGE_NAME}@latest`
       : pm === 'yarn' ? `yarn upgrade ${PACKAGE_NAME}@latest`
       : `pnpm up ${PACKAGE_NAME}@latest`;
}

export function buildUpgradeReport(f: UpgradeFacts): string {
  const out: string[] = [`${PACKAGE_NAME} ${f.current}`, ''];

  if (f.latest.kind === 'unreachable') {
    out.push('Could not reach the npm registry, so the latest version is unknown.',
             `When you do upgrade:  ${upgradeCommandFor(f.installKind, f.packageManager)}`, '');
  } else if (f.latest.kind === 'refused') {
    // D265. The registry answered, so this is not the user's network, and the status is the one
    // fact that makes the next occurrence diagnosable. Which status it is decides who acts:
    // 406 is this registry refusing the request mast builds (measured, D265) and therefore ours;
    // 5xx is the registry failing and 401/403/429 are about credentials or rate, so blaming mast
    // for those sends a report nowhere and hides an outage (D297).
    out.push(`The npm registry answered HTTP ${f.latest.status} to the version lookup, so the latest version is unknown.`,
             f.latest.status === 406
               ? 'That is a bug in mast rather than a problem on your machine: the request it builds is one this registry refuses. Please report it.'
               : f.latest.status >= 500
                 ? 'That is the registry failing at its end, not a problem on your machine and not one mast can work around. Try again later.'
                 : 'The registry refused the request. That is about the request or the caller rather than your network; try again later, and report it if it persists.',
             `When you do upgrade:  ${upgradeCommandFor(f.installKind, f.packageManager)}`, '');
  } else if (comparePackageVersions(f.current, f.latest.version) >= 0) {
    out.push(`Up to date — ${f.latest.version} is the latest release.`, '');
  } else {
    out.push(`${f.current} → ${f.latest.version} available`, '',
             `  installed as:  ${f.installKind === 'local' ? 'project dependency' : f.installKind === 'global' ? 'global install' : 'source checkout'} (${f.packageManager})`,
             `  run:           ${upgradeCommandFor(f.installKind, f.packageManager)}`, '');
  }

  // The half npm cannot tell them. Only warn when there is an index to lose.
  // An index a newer mast built is never emptied by this one: index and serve
  // stop over it (D129), so it is not a rebuild to budget for (D235).
  if (f.indexedSchema !== null && compareSchemaVersions(f.indexedSchema, f.currentSchema) > 0) {
    out.push(
      `Your index was built under schema ${f.indexedSchema}; this build expects ${f.currentSchema}, so a newer mast built it.`,
      // D263: not every `mast query` tool stops; the ones that read no stored rows answer.
      'This build leaves it as it is: `mast index`, `mast serve`, `mast search` and the `mast query` tools that read stored rows stop with an error naming both versions; `mast_status` and `mast_outline` still answer.',
      'Use the newer mast, or delete the state directory to let this one index from scratch.', '');
  } else if (f.indexedSchema !== null && f.indexedSchema !== f.currentSchema) {
    const size = f.chunkCount === null ? 'your whole project' : `${f.chunkCount.toLocaleString('en-US')} chunks`;
    out.push(
      `Your index was built under schema ${f.indexedSchema}; this build expects ${f.currentSchema}.`,
      `The next \`mast serve\` or \`mast index\` will empty it and reindex ${size} from scratch.`,
      'Until one of them has run, `mast search` and the `mast query` tools that read stored rows stop with an error naming both versions; `mast_status` and `mast_outline` still answer.',
      'Nothing is lost that cannot be rebuilt (the index is derived state, and usage metrics are kept), but budget the time.', '');
  }
  out.push(...afterUpgradingLines(f.installed));
  return out.join('\n').trimEnd();
}

const SETUP_ORDER: readonly string[] = ['claude', 'cursor', 'vscode', 'windsurf', 'zed'];

/**
 * Hooks and rules files are written by a specific version, and this binary cannot tell what
 * the next one would write. So the report names the commands that can: `--check` exits 1 on
 * a file that differs from what the installed version would write.
 */
function afterUpgradingLines(i: InstalledArtifacts): string[] {
  const projectHarnesses = new Set<string>([...i.projectHooks, ...i.rulesHarnesses, ...(i.zedOnlyBlockFiles.length > 0 ? ['zed'] : [])]);
  const commands: string[] = [
    ...SETUP_ORDER.filter((h) => projectHarnesses.has(h)).map((h) => `  mast setup ${h} --check`),
    ...SETUP_ORDER.filter((h) => i.globalHooks.some((g) => g === h)).map((h) => `  mast setup ${h} --global --check`),
    ...(i.skillBlockFiles.length > 0 ? [`  mast skill --install        # refreshes the block in ${i.skillBlockFiles.join(', ')}`] : []),
  ];
  if (commands.length === 0) return [];
  return [
    'After upgrading, from the project root, re-check what mast installed earlier:',
    ...commands,
    'A --check that exits 1 means that file no longer matches; run the same command without --check to update it.', '',
  ];
}

/** Registry lookup, injected so tests never depend on the network. */
export type LatestVersionLookup = () => Promise<LatestVersion>;

const LATEST_URL = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`;

/**
 * The registry answers `/latest` with a single version manifest. The abbreviated packument type
 * (`application/vnd.npm.install-v1+json`) is accepted on the *full packument* URL, and npmjs.org
 * answers **406** to it on this path — which is what D265 was: the lookup read that 406 as an
 * unreachable registry and said so on every run.
 */
export const fetchLatestFromNpm = async (doFetch: RegistryFetch = fetch): Promise<LatestVersion> => {
  let res: RegistryResponse;
  try {
    res = await doFetch(LATEST_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Offline, proxied, DNS, or the 5s cap — no answer from the registry. A thrown error here
    // would make `mast upgrade` useless exactly when it is most wanted, so it is a value.
    return { kind: 'unreachable' };
  }
  // An answer, but not one carrying a version: a refused request, a registry fault, or a body
  // that is not what it claims. All are reported with their status rather than guessed at.
  if (!res.ok) return { kind: 'refused', status: res.status };
  const body: unknown = await res.json().catch(() => null);
  if (typeof body === 'object' && body !== null && 'version' in body && typeof body.version === 'string') {
    return { kind: 'version', version: body.version };
  }
  return { kind: 'refused', status: res.status };
};

function detectPackageManager(): PackageManager {
  const ua = process.env['npm_config_user_agent'] ?? '';
  if (ua.startsWith('npm')) return 'npm';
  if (ua.startsWith('yarn')) return 'yarn';
  return 'pnpm';
}

export async function gatherUpgradeFacts(
  options: { path?: string; stateDir?: string; home: string },
  lookup: LatestVersionLookup = fetchLatestFromNpm,
): Promise<UpgradeFacts> {
  const config = resolveConfig({ projectRoot: options.path, stateDirOverride: options.stateDir });
  let indexedSchema: string | null = null;
  let chunkCount: number | null = null;
  try {
    const meta = JSON.parse(readFileSync(join(config.resolved_state_dir, 'index.json'), 'utf8')) as
      { schema_version?: string; chunk_count?: number };
    indexedSchema = meta.schema_version ?? null;
    chunkCount = meta.chunk_count ?? null;
  } catch {
    // No index yet — then there is nothing to warn about losing.
  }
  return {
    current: CLI_VERSION,
    latest: await lookup(),
    installKind: detectInstallKind(dirname(fileURLToPath(import.meta.url)), config.resolved_project_root),
    packageManager: detectPackageManager(),
    currentSchema: CURRENT_SCHEMA_VERSION,
    indexedSchema,
    chunkCount,
    installed: findInstalledArtifacts(config.resolved_project_root, options.home, readFileOrNull),
  };
}

export function registerUpgradeCommand(program: Command): void {
  program
    .command('upgrade [path]')
    .description('Check for a newer release and print how to install it, including any reindex it will cost and any installed hooks to re-check')
    .option('--state-dir <dir>', 'State directory')
    .action(async (path: string | undefined, opts: { stateDir?: string }) => {
      try {
        process.stdout.write(buildUpgradeReport(await gatherUpgradeFacts({ path, stateDir: opts.stateDir, home: homedir() })) + '\n');
      } catch (err) {
        process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
        process.exitCode = 1;
      }
    });
}
