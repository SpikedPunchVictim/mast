import type { Command } from 'commander';
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Harness, HookEvent } from './hook.js';
import { readDoc } from './docs-cmd.js';
import { buildHookCommand, hookFilePath, localBinCandidates, type SetupScope } from './setup-command.js';
import { HOOK_DEFS, planFor, type Commands, type PlanMode, type PlanResult } from './setup-plan.js';
import { mcpFilePath, planMcpFile } from './setup-mcp.js';
import { runCursorRules, runStaticSetup, STATIC_HARNESSES } from './setup-static.js';
import { detectInstallKind, type InstallKind } from './upgrade-cmd.js';
import { CLI_VERSION, PACKAGE_NAME } from './version.js';
import { numberNotKept, readTextToChange } from './text-file.js';
import { assertProjectRootIsDirectory } from '../store/config.js';

/**
 * `mast setup <harness>` writes hook configuration and, for harnesses with a rules file
 * mast can own (or Zed's, via a marked block), that file too. It follows the rules
 * `skill-install.ts` states: touch nothing it does not own, and be a byte-level no-op on
 * re-run. Unlike `skill --install` it creates its file when absent, because a hook file
 * is tool configuration and not a hand-curated prompt (ADR 017 section 3).
 */

const HOOK_HARNESSES: readonly Harness[] = ['claude', 'cursor', 'vscode'];
const ALL_HARNESSES: readonly string[] = [...HOOK_HARNESSES, ...STATIC_HARNESSES];

export interface SetupOptions {
  readonly harness: string;
  readonly projectRoot: string;
  readonly global: boolean;
  readonly check: boolean;
  readonly remove: boolean;
  readonly dryRun: boolean;
}

/** Everything about the machine `setup` reads, injected so tests never touch the real home. */
export interface SetupEnv {
  readonly installKind: InstallKind;
  /** This mast's own version, which `.mcp.json` is pinned to. */
  readonly version: string;
  /** Running out of the cache of `npx` or `pnpm dlx`: there may be no `mast` for a hook to run. */
  readonly isTemporary: boolean;
  readonly home: string;
  readonly cliEntry: string;
  /** The text of `assets/skill.md`, which every rules file is rendered from. */
  readonly skillText: string;
}

export interface SetupIo {
  /** Null when the file does not exist. Throws on any other failure. */
  readFile(path: string): string | null;
  /** Creates parent directories. Must never leave a half-written file at `path`. */
  writeFileAtomic(path: string, content: string): void;
  removeFile(path: string): void;
  fileExists(path: string): boolean;
  directoryExists(path: string): boolean;
  out(line: string): void;
  err(line: string): void;
}

/**
 * Re-emits `value` in the file's own indentation, line endings and trailing-newline state.
 *
 * @throws Error when `previous` holds a number that would be written back as another one.
 */
function serialize(value: object, previous: string | null): string {
  const lost = previous === null ? null : numberNotKept(previous);
  if (lost !== null) {
    throw new Error(`the file was left unchanged, because it holds the number ${lost}, which would be written back as ${Number(lost)}. Add mast's entry by hand`);
  }
  const indent = previous === null ? '  ' : (/^([ \t]+)\S/m.exec(previous)?.[1] ?? '  ');
  const trailingNewline = previous === null || previous.endsWith('\n');
  let text = JSON.stringify(value, null, indent) + (trailingNewline ? '\n' : '');
  if (previous?.includes('\r\n')) text = text.replace(/\n/g, '\r\n');
  return text;
}

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false; problem: string } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (error) {
    return { ok: false, problem: `not valid JSON (${error instanceof Error ? error.message : String(error)})` };
  }
}

function buildCommands(harness: Harness, scope: SetupScope, env: SetupEnv, localBin?: string): { ok: true; commands: Commands } | { ok: false; problem: string } {
  const commands: Partial<Record<HookEvent, string>> = {};
  for (const def of HOOK_DEFS[harness]) {
    const built = buildHookCommand({
      harness, event: def.event, installKind: env.installKind, scope, cliEntry: env.cliEntry,
      ...(localBin !== undefined ? { localBin } : {}),
    });
    if (!built.ok) return built;
    commands[def.event] = built.command;
  }
  return { ok: true, commands };
}

function notesFor(harness: Harness, scope: SetupScope, env: SetupEnv): string[] {
  const notes: string[] = [];
  if (harness === 'vscode') {
    notes.push(
      'Only the session primer is installed for VS Code. A search reminder is not: VS Code ignores hook matchers, ' +
        'so it would run on every tool call, and the name of its search tool is not documented.',
    );
  }
  if (env.installKind === 'source') {
    notes.push('The hook command contains a path specific to this machine; do not commit this file.');
  }
  if (env.installKind === 'local' && scope === 'project' && harness === 'vscode') {
    notes.push('The relative command node_modules/.bin/mast is unverified in VS Code: its docs do not say what directory hooks run in.');
  }
  return notes;
}

function describePlan(plan: Extract<PlanResult, { ok: true }>, existed: boolean, remove: boolean): string {
  if (remove) return plan.removedCount > 0 ? 'removed' : 'not installed';
  if (!plan.changed) return 'already up to date';
  return !existed || plan.items.every((i) => i.state === 'missing') ? 'installed' : 'updated';
}

function reportProblem(io: SetupIo, path: string, problem: string): void {
  io.err(`mast setup: cannot update ${path}: ${problem}.`);
  io.err('The file was left unchanged. Fix or delete it, then run the command again.');
}

/** Returns the process exit code: 0 done, 1 refused or failed, 2 usage error. */
export function runSetup(opts: SetupOptions, env: SetupEnv, io: SetupIo): number {
  const hookHarness = HOOK_HARNESSES.find((h) => h === opts.harness);
  const staticHarness = STATIC_HARNESSES.find((h) => h === opts.harness);
  if (hookHarness === undefined && staticHarness === undefined) {
    io.err(`mast setup: unknown harness "${opts.harness}". Supported: ${ALL_HARNESSES.join(', ')}.`);
    return 2;
  }
  if (opts.check && (opts.remove || opts.dryRun)) {
    io.err('mast setup: --check cannot be combined with --remove or --dry-run.');
    return 2;
  }
  if (staticHarness !== undefined) return runStaticSetup(staticHarness, opts, env, io);
  if (hookHarness === undefined) return 2;

  if (hookHarness === 'claude' && !opts.global) {
    const hookCode = env.isTemporary && !opts.remove ? skipHooks(io) : runHookSetup(hookHarness, opts, env, io);
    // As with the rules step below: a failure stops here, except under --check.
    if (hookCode !== 0 && !opts.check) return hookCode;
    return Math.max(hookCode, runMcpSetup(opts, env, io));
  }
  if (env.isTemporary && !opts.remove) {
    io.err(`mast setup: ${HOOKS_NEED_MAST}`);
    return 1;
  }
  const hookCode = runHookSetup(hookHarness, opts, env, io);
  if (hookHarness !== 'cursor') return hookCode;
  // A failed hooks step stops the rules step, except under --check, which reports both.
  if (hookCode !== 0 && !opts.check) return hookCode;
  const rulesCode = runCursorRules(opts, env, io);
  return hookCode !== 0 ? hookCode : rulesCode;
}

const HOOKS_NEED_MAST =
  `the hooks run \`mast\`, which npx does not leave installed. Install it (npm install -g ${PACKAGE_NAME}), then run this again.`;

function skipHooks(io: SetupIo): number {
  io.out(`Note: no hooks were written: ${HOOKS_NEED_MAST}`);
  return 0;
}

const MCP_STATUS = {
  installed: 'installed', updated: 'updated', removed: 'removed', current: 'already up to date', absent: 'not installed',
  kept: 'left as it is: its `mast` server is one mast setup did not write',
} as const;

/** The server entry in the project's `.mcp.json`. Returns the exit code, like {@link runSetup}. */
function runMcpSetup(opts: SetupOptions, env: SetupEnv, io: SetupIo): number {
  const path = mcpFilePath(opts.projectRoot);
  if (env.installKind === 'source' && !opts.remove) {
    io.out(`Note: ${path} was not touched: this mast is a source checkout, and npx may not have its version.`);
    return 0;
  }
  try {
    const raw = io.readFile(path);
    const parsed = raw === null ? { ok: true as const, value: null } : parseJson(raw);
    const plan = parsed.ok ? planMcpFile(parsed.value, env.version, opts.remove) : parsed;
    if (!plan.ok) {
      reportProblem(io, path, plan.problem);
      return 1;
    }
    const wouldWrite = plan.status === 'installed' || plan.status === 'updated' || plan.status === 'removed';
    if (opts.check) {
      io.out(`${path}: ${plan.status === 'installed' ? 'not installed' : plan.status === 'updated' ? 'out of date' : MCP_STATUS[plan.status]}`);
      return wouldWrite ? 1 : 0;
    }
    if (opts.dryRun) {
      io.out(`${path}: ${MCP_STATUS[plan.status]} (dry run, nothing written)`);
      if (wouldWrite) io.out(plan.next === null ? '(the file would be deleted)' : serialize(plan.next, raw).trimEnd());
      return 0;
    }
    if (wouldWrite) {
      if (plan.next === null) io.removeFile(path);
      else io.writeFileAtomic(path, serialize(plan.next, raw));
    }
    io.out(`${path}: ${MCP_STATUS[plan.status]}`);
    if (plan.status === 'installed') io.out('Note: commit this file, and everyone who clones the repository, and every worktree of it, gets this mast.');
    return 0;
  } catch (error) {
    io.err(`mast setup: ${path}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function runHookSetup(harness: Harness, opts: SetupOptions, env: SetupEnv, io: SetupIo): number {
  const scope: SetupScope = opts.global ? 'global' : 'project';
  const path = hookFilePath(harness, scope, opts.projectRoot, env.home);

  let mode: PlanMode = { kind: 'remove' };
  if (!opts.remove) {
    let localBin: string | undefined;
    if (env.installKind === 'local' && scope === 'project') {
      const candidates = localBinCandidates(env.cliEntry, opts.projectRoot);
      localBin = candidates.find((candidate) => io.fileExists(join(opts.projectRoot, candidate)));
      if (localBin === undefined) {
        io.err(
          `mast setup: no mast binary found for the hook command to run. Looked for: ${candidates.map((c) => join(opts.projectRoot, c)).join(', ')}. ` +
            `Add mast as a direct dependency of this project or of the package you run it from (pnpm add -D ${PACKAGE_NAME}), or install it globally.`,
        );
        return 1;
      }
    }
    const built = buildCommands(harness, scope, env, localBin);
    if (!built.ok) {
      io.err(`mast setup: ${built.problem}`);
      return 1;
    }
    mode = { kind: 'install', commands: built.commands };
  }

  try {
    const raw = io.readFile(path);
    let existing: unknown = null;
    if (raw !== null) {
      const parsed = parseJson(raw);
      if (!parsed.ok) {
        reportProblem(io, path, parsed.problem);
        return 1;
      }
      existing = parsed.value;
    }
    const plan = planFor(harness, existing, mode);
    if (!plan.ok) {
      reportProblem(io, path, plan.problem);
      return 1;
    }

    if (opts.check) {
      const stale = plan.items.filter((i) => i.state !== 'current');
      if (stale.length === 0) {
        io.out(`${path}: already up to date`);
        return 0;
      }
      // A settings file that exists but holds none of mast's hooks is "not installed",
      // the same as no file: "out of date" would send someone looking for a stale entry.
      io.out(`${path}: ${stale.length === plan.items.length && stale.every((i) => i.state === 'missing') ? 'not installed' : 'out of date'}`);
      for (const item of stale) io.out(`  ${item.state === 'missing' ? 'missing' : 'out of date'}: ${item.label}`);
      return 1;
    }

    const status = describePlan(plan, raw !== null, opts.remove);
    const willWrite = plan.changed;
    if (opts.dryRun) {
      io.out(`${path}: ${status} (dry run, nothing written)`);
      if (willWrite) io.out(plan.next === null ? '(the file would be deleted)' : serialize(plan.next, raw).trimEnd());
    } else {
      if (willWrite) {
        if (plan.next === null) io.removeFile(path);
        else io.writeFileAtomic(path, serialize(plan.next, raw));
      }
      io.out(`${path}: ${status}`);
    }
    if (!opts.remove) for (const note of notesFor(harness, scope, env)) io.out(`Note: ${note}`);
    return 0;
  } catch (error) {
    io.err(`mast setup: ${path}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

export function createNodeSetupIo(): SetupIo {
  return {
    readFile: (path) => (existsSync(path) ? readTextToChange(path) : null),
    writeFileAtomic: (path, content) => {
      // Resolve a symlinked settings file first, or the rename would replace the link
      // (a dotfiles checkout, say) with a regular file.
      const target = existsSync(path) ? realpathSync(path) : path;
      mkdirSync(dirname(target), { recursive: true });
      // Same directory, so the rename cannot cross a filesystem and stays atomic.
      const temp = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`);
      writeFileSync(temp, content);
      if (existsSync(target)) chmodSync(temp, statSync(target).mode & 0o777);
      renameSync(temp, target);
    },
    removeFile: (path) => { rmSync(path); },
    fileExists: existsSync,
    directoryExists: (path) => existsSync(path) && statSync(path).isDirectory(),
    out: (line) => { process.stdout.write(`${line}\n`); },
    err: (line) => { process.stderr.write(`${line}\n`); },
  };
}

export function registerSetupCommand(program: Command): void {
  program
    .command('setup <harness> [path]')
    .description('Install the hooks and rules files that tell an agent to use mast (claude|cursor|vscode|windsurf|zed|desktop)')
    .option('--global', 'Write the user-level file instead of the project one')
    .option('--check', 'Write nothing; exit 0 only if everything is installed and current')
    .option('--remove', 'Remove what mast installed')
    .option('--dry-run', 'Print the file that would be written, and write nothing')
    .action((harness: string, path: string | undefined, opts: { global?: boolean; check?: boolean; remove?: boolean; dryRun?: boolean }) => {
      const projectRoot = resolve(path ?? '.');
      // Writing the first file would make the folder of a mistyped path (D391).
      assertProjectRootIsDirectory({ resolved_project_root: projectRoot });
      const moduleDir = dirname(fileURLToPath(import.meta.url));
      // The home directory is resolved here, at the edge, and nowhere below.
      process.exitCode = runSetup(
        { harness, projectRoot, global: opts.global === true, check: opts.check === true, remove: opts.remove === true, dryRun: opts.dryRun === true },
        { installKind: detectInstallKind(moduleDir, projectRoot), version: CLI_VERSION, isTemporary: /[\\/](?:_npx|dlx)[\\/]/.test(moduleDir), home: homedir(), cliEntry: join(moduleDir, 'index.js'), skillText: readDoc('skill') },
        createNodeSetupIo(),
      );
    });
}
