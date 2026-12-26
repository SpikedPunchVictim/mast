import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findInstalledArtifacts, NO_INSTALLED_ARTIFACTS, type InstalledArtifacts } from '../installed-artifacts.js';
import { BEGIN_MARKER } from '../skill-install.js';
import { readFileOrNull } from '../installed-artifacts.js';
import {
  detectInstallKind, upgradeCommandFor, comparePackageVersions, buildUpgradeReport, fetchLatestFromNpm,
  type InstallKind, type UpgradeFacts, type RegistryResponse,
} from '../upgrade-cmd.js';

describe('comparePackageVersions', () => {
  it.each([
    ['0.1.0', '0.2.0', -1], ['0.2.0', '0.1.0', 1], ['0.1.0', '0.1.0', 0],
    ['0.9.0', '0.10.0', -1],   // string compare would get this backwards
    ['1.0.0', '1.0.0-rc.1', 1], // a prerelease is older than its release
    ['1.0.0-beta.10', '1.0.0-beta.2', 1], ['1.0.0-beta.2', '1.0.0-beta.10', -1], ['1.0.0-beta.2', '1.0.0-beta.2', 0],
    ['1.0.0-beta', '1.0.0-beta.1', -1], ['1.0.0-beta.1', '1.0.0-beta', 1], ['1.0.0-1', '1.0.0-beta', -1],
    ['1.0.0-beta', '1.0.0-1', 1], ['1.0.0-alpha', '1.0.0-beta', -1],
  ])('%s vs %s', (a, b, expected) => {
    expect(Math.sign(comparePackageVersions(a, b))).toBe(expected);
  });
});

describe('detectInstallKind', () => {
  it('recognises a dependency of the project being indexed', () => {
    expect(detectInstallKind('/proj/node_modules/@spikedpunch/mast/dist/cli', '/proj')).toBe('local');
  });

  it('recognises a global install', () => {
    expect(detectInstallKind('/usr/local/lib/node_modules/@spikedpunch/mast/dist/cli', '/proj')).toBe('global');
  });

  /**
   * Running from a clone is how every contributor runs it, and telling them to
   * `pnpm add` their own checkout would be actively wrong.
   */
  it('recognises a source checkout', () => {
    expect(detectInstallKind('/home/me/projects/mast/dist/cli', '/proj')).toBe('source');
  });
});

describe('upgradeCommandFor', () => {
  it.each<[InstallKind, RegExp]>([
    ['local', /add|up/], ['global', /-g|--global/], ['source', /git pull/],
  ])('gives %s an executable instruction', (kind, shape) => {
    expect(upgradeCommandFor(kind, 'pnpm')).toMatch(shape);
  });

  it('uses the package manager it was told about', () => {
    expect(upgradeCommandFor('local', 'npm')).toContain('npm');
    expect(upgradeCommandFor('local', 'pnpm')).toContain('pnpm');
  });
});

const FACTS = (over: Partial<UpgradeFacts> = {}): UpgradeFacts => ({
  current: '0.1.0', latest: { kind: 'version', version: '0.2.0' }, installKind: 'local', packageManager: 'pnpm',
  currentSchema: '1.3.0', indexedSchema: '1.3.0', chunkCount: 152969, installed: NO_INSTALLED_ARTIFACTS, ...over,
});

describe('buildUpgradeReport', () => {
  it('says so plainly when already current', () => {
    expect(buildUpgradeReport(FACTS({ latest: { kind: 'version', version: '0.1.0' } }))).toMatch(/up to date|current/i);
  });

  // D297. The refusal branch named every non-OK status as "a bug in mast". A 500 is
  // the registry failing, and a 403 or 429 is about the caller or the rate, not the
  // request mast builds — telling a user to file a bug for those sends them to the
  // wrong place and hides a real outage behind our tracker.
  it.each([[500], [503], [403], [429]])('does not blame mast for HTTP %i (D297)', (status) => {
    const out = buildUpgradeReport(FACTS({ latest: { kind: 'refused', status } }));

    expect(out).toContain(`HTTP ${status}`);
    expect(out).not.toContain('bug in mast');
  });

  it('names a 406 as the request mast builds being refused (D297)', () => {
    const out = buildUpgradeReport(FACTS({ latest: { kind: 'refused', status: 406 } }));

    expect(out).toContain('bug in mast');
  });

  it('shows both versions and the command when behind', () => {
    const out = buildUpgradeReport(FACTS());
    expect(out).toContain('0.1.0');
    expect(out).toContain('0.2.0');
    expect(out).toMatch(/pnpm/);
  });

  /**
   * The whole reason this command exists rather than deferring to the package
   * manager: npm cannot tell you that upgrading discards your index. A user with
   * 152,969 chunks must learn that BEFORE upgrading, not from a silent two-minute
   * stall on their next `serve`.
   */
  it('warns that a schema change forces a full reindex, with the corpus size', () => {
    const out = buildUpgradeReport(FACTS({ indexedSchema: '1.2.0' }));
    expect(out).toMatch(/reindex/i);
    expect(out).toContain('152,969');
  });

  // Since D138 a read stops over such an index, so the wait is not the only
  // thing to know about in advance; and since D125 the metrics are not lost.
  it('says searches stop until the rebuild, and that usage metrics are kept', () => {
    const out = buildUpgradeReport(FACTS({ indexedSchema: '1.2.0' }));

    expect(out).toMatch(/`mast search` and the `mast query` tools that read stored rows stop with an error/);
    expect(out).toMatch(/metrics are kept/);
  });

  // D263: it said `mast query` stops, but mast_status and mast_outline answer.
  it.each([['1.2.0'], ['9.9.9']])('says which mast query tools still answer over a schema %s index (D263)', (indexedSchema) => {
    expect(buildUpgradeReport(FACTS({ indexedSchema }))).toMatch(/`mast_status` and `mast_outline` still answer/);
  });

  // D235: such an index is never emptied; `mast index` and `mast serve` stop.
  it('says an index a newer schema built is left alone and refused, not rebuilt (D235)', () => {
    const out = buildUpgradeReport(FACTS({ indexedSchema: '9.9.9' }));

    expect(out).toContain('a newer mast built it');
    expect(out).not.toMatch(/will empty it/);
  });

  it('does not threaten a reindex when the schema is unchanged', () => {
    expect(buildUpgradeReport(FACTS())).not.toMatch(/reindex/i);
  });

  /**
   * Offline, or behind a proxy, the command must still be useful — it still knows
   * the install kind and the schema state. Reporting "you are up to date" when the
   * check failed would be a lie in the dangerous direction.
   */
  it('reports an unknown latest version as unknown, never as up to date', () => {
    const out = buildUpgradeReport(FACTS({ latest: { kind: 'unreachable' } }));
    expect(out).toMatch(/could not|unknown|unavailable/i);
    expect(out).not.toMatch(/up to date/i);
  });
});

const REPLY = (status: number, body: unknown): RegistryResponse => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});

/**
 * D265. The abbreviated packument type is valid for the full packument URL, and npmjs.org
 * answers **406** to it on `/latest` (measured 2026-10-15: `/@spikedpunch/mast/latest` with
 * `application/vnd.npm.install-v1+json` → 406, empty body; the same URL with `application/json`
 * → 200). The lookup read that 406 as "the registry is unreachable", so the release-notes
 * warning and the whole reason this command exists were dead on every run, for every user.
 *
 * These tests drive the *request* as well as the reply. Stubbing only the reply is what let
 * this ship (S-09: a fixture no real server would ever answer).
 */
describe('fetchLatestFromNpm', () => {
  it('asks /latest for JSON, not for the abbreviated packument type the registry refuses (D265)', async () => {
    const sent: { url?: string; accept?: string } = {};
    await fetchLatestFromNpm(async (url, init) => {
      sent.url = url;
      sent.accept = init.headers['accept'];
      return REPLY(200, { version: '0.5.0' });
    });

    expect(sent.url).toBe('https://registry.npmjs.org/@spikedpunch/mast/latest');
    expect(sent.accept).toBe('application/json');
  });

  it('reads the version out of the reply', async () => {
    expect(await fetchLatestFromNpm(async () => REPLY(200, { version: '0.5.0' }))).toEqual({
      kind: 'version', version: '0.5.0',
    });
  });

  /**
   * D265, the half that made it invisible: `!res.ok` collapsed "the registry refused the
   * request we built" (ours to fix) into "we could not reach the registry" (the user's
   * network). Opposite actions, one message — S-11. A non-OK status must be reported as
   * what it is, status and all, so the next refusal is a bug report rather than a mystery.
   */
  it('reports a non-OK status as the registry refusing, not as unreachable (D265)', async () => {
    expect(await fetchLatestFromNpm(async () => REPLY(406, {}))).toEqual({
      kind: 'refused', status: 406,
    });
  });

  it('reports a thrown transport error as unreachable', async () => {
    expect(await fetchLatestFromNpm(async () => { throw new Error('ENOTFOUND'); })).toEqual({
      kind: 'unreachable',
    });
  });

  it('reports a 200 carrying no version as refused rather than inventing one', async () => {
    expect(await fetchLatestFromNpm(async () => REPLY(200, { nope: true }))).toEqual({
      kind: 'refused', status: 200,
    });
  });
});

describe('buildUpgradeReport: a registry that answered', () => {
  it('does not blame the user\'s network when the registry refused the request (D265)', async () => {
    const latest = await fetchLatestFromNpm(async () => REPLY(406, {}));

    const out = buildUpgradeReport({ ...FACTS(), latest });

    expect(out).not.toMatch(/could not reach the npm registry/i);
    expect(out).toContain('406');
  });

  // The request this registry refuses is the 406 below (D265). A 5xx is the registry
  // failing and must not be reported as ours — it was, because this case used a 500 as
  // its stand-in for a refusal (D297).
  it('says the unknown version is mast\'s own bug, not something to work around (D265)', async () => {
    const latest = await fetchLatestFromNpm(async () => REPLY(406, {}));

    expect(buildUpgradeReport({ ...FACTS(), latest })).toMatch(/bug in mast/i);
  });

  it('reports a 500 as the registry failing, with its status (D297)', async () => {
    const latest = await fetchLatestFromNpm(async () => REPLY(500, {}));

    const out = buildUpgradeReport({ ...FACTS(), latest });
    expect(out).toContain('500');
    expect(out).toMatch(/registry failing/i);
    expect(out).not.toMatch(/bug in mast/i);
  });
});

const FOUND = (over: Partial<InstalledArtifacts> = {}): InstalledArtifacts => ({ ...NO_INSTALLED_ARTIFACTS, ...over });

describe('buildUpgradeReport: the After upgrading block', () => {
  it('prints nothing about re-checking when nothing of mast\'s is installed', () => {
    expect(buildUpgradeReport(FACTS())).not.toMatch(/after upgrading/i);
  });

  it('lists a --check command for each harness with project hooks, and the skill command for a skill block', () => {
    const out = buildUpgradeReport(FACTS({
      installed: FOUND({ projectHooks: ['claude', 'cursor'], skillBlockFiles: ['CLAUDE.md', 'AGENTS.md'] }),
    }));

    expect(out).toMatch(/after upgrading/i);
    expect(out).toContain('mast setup claude --check');
    expect(out).toContain('mast setup cursor --check');
    expect(out).toContain('mast skill --install');
    expect(out).toContain('CLAUDE.md, AGENTS.md');
    expect(out).not.toContain('mast setup vscode');
  });

  it('adds a --global command for user-level hook files', () => {
    const out = buildUpgradeReport(FACTS({ installed: FOUND({ globalHooks: ['claude'] }) }));

    expect(out).toContain('mast setup claude --global --check');
    expect(out).not.toContain('mast skill --install');
  });

  it('names a harness once when it has both hooks and a rules file', () => {
    const out = buildUpgradeReport(FACTS({ installed: FOUND({ projectHooks: ['cursor'], rulesHarnesses: ['cursor'] }) }));

    expect(out.split('mast setup cursor --check').length - 1).toBe(1);
  });

  it('lists windsurf for a rules file, and zed for a block in a file the skill command does not reach', () => {
    const out = buildUpgradeReport(FACTS({ installed: FOUND({ rulesHarnesses: ['windsurf'], zedOnlyBlockFiles: ['.rules'] }) }));

    expect(out).toContain('mast setup windsurf --check');
    expect(out).toContain('mast setup zed --check');
  });
});

describe('findInstalledArtifacts', () => {
  const sandbox = (): { root: string; home: string; put(path: string, text: string): void } => {
    const base = mkdtempSync(join(tmpdir(), 'mast-upgrade-'));
    const root = join(base, 'project');
    const home = join(base, 'home');
    mkdirSync(root);
    mkdirSync(home);
    return { root, home, put: (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); } };
  };
  const hookJson = (harness: string): string => JSON.stringify({ hooks: { x: [{ command: `mast hook ${harness} search` }] } });

  it('finds nothing in an empty project and an empty home', () => {
    const sb = sandbox();

    expect(findInstalledArtifacts(sb.root, sb.home, readFileOrNull)).toEqual(NO_INSTALLED_ARTIFACTS);
  });

  it('finds project hooks, user-level hooks, rules files and skill blocks, each under its own key', () => {
    const sb = sandbox();
    sb.put(join(sb.root, '.claude', 'settings.json'), hookJson('claude'));
    sb.put(join(sb.home, '.cursor', 'hooks.json'), hookJson('cursor'));
    sb.put(join(sb.root, '.cursor', 'rules', 'mast.mdc'), 'x');
    sb.put(join(sb.root, '.devin', 'rules', 'mast.md'), 'x');
    sb.put(join(sb.root, 'CLAUDE.md'), `${BEGIN_MARKER}\nx\n`);
    sb.put(join(sb.root, '.rules'), `${BEGIN_MARKER}\nx\n`);

    expect(findInstalledArtifacts(sb.root, sb.home, readFileOrNull)).toEqual({
      projectHooks: ['claude'],
      globalHooks: ['cursor'],
      rulesHarnesses: ['cursor', 'windsurf'],
      zedOnlyBlockFiles: ['.rules'],
      skillBlockFiles: ['CLAUDE.md'],
    });
  });

  it('does not count a settings file that holds no mast hook', () => {
    const sb = sandbox();
    sb.put(join(sb.root, '.claude', 'settings.json'), '{"permissions":{}}');

    expect(findInstalledArtifacts(sb.root, sb.home, readFileOrNull).projectHooks).toEqual([]);
  });
});
