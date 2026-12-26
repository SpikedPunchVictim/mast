import type { Command } from 'commander';
import { assertProjectRootIsDirectory, resolveConfig, withLeadingDot, writeStateConfig } from '../store/config.js';
import { initLockMarkers } from '../store/lock.js';
import { isStateDirOutsideWorktree, StateDirOutsideWorktreeError } from '../store/worktree.js';
import { runIndex, BUILD_COMMIT_AFTER_MS } from '../indexer/index.js';
import { DEFAULT_FILE_EXTENSIONS } from '../store/defaults.js';

/**
 * The entries of a comma-separated flag, trimmed, empty ones dropped. A comma
 * inside braces belongs to a glob: `*.{gen,snap}.ts` is one entry (D385).
 */
function parseCommaSeparatedList(raw: string): readonly string[] {
  return raw
    .split(/,(?![^{}]*\})/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Parses `mast init --extensions <ext,...>` into `resolveConfig`'s `extensions` override.
 * Returns `undefined` when the flag is absent, so flag absence keeps `resolveConfig`'s
 * default-priority behavior byte-identical (F9, Stage 3.5).
 */
export function parseExtensionsFlag(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  return parseCommaSeparatedList(raw).map(withLeadingDot);
}

/**
 * Parses `mast init --exclude <pattern,...>` into `resolveConfig`'s `excludePatterns` override.
 * Returns `undefined` when the flag is absent, same rationale as `parseExtensionsFlag`.
 */
export function parseExcludeFlag(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  return parseCommaSeparatedList(raw);
}

export function registerInitCommand(program: Command): void {
  program
    .command('init [path]')
    .description('Initialise mast for a project and run the initial index')
    .option('--state-dir <dir>', 'Where to write index state (default: <path>/.mast)')
    .option('--extensions <ext,...>', `Comma-separated file extensions to index (default: ${DEFAULT_FILE_EXTENSIONS.join(',')})`)
    .option('--exclude <pattern,...>', 'Comma-separated glob patterns to exclude')
    .option('--no-index', 'Create config only; skip initial indexing')
    .action(async (projectPath: string | undefined, opts: {
      stateDir?: string;
      extensions?: string;
      exclude?: string;
      index: boolean;   // commander --no-index sets this to false
    }) => {
      const config = resolveConfig({
        projectRoot: projectPath,
        stateDirOverride: opts.stateDir,
        extensions: parseExtensionsFlag(opts.extensions),
        excludePatterns: parseExcludeFlag(opts.exclude),
      });
      assertProjectRootIsDirectory(config);
      // The same predicate `runIndex` applies (D279), and it has to be here as
      // well: init writes the config and the lock marker below, before that call,
      // and `--no-index` never reaches it (D291). Everything downstream assumes
      // those two files belong to the checkout mast was pointed at.
      if (isStateDirOutsideWorktree(config)) throw new StateDirOutsideWorktreeError(config);

      initLockMarkers(config.resolved_state_dir);
      writeStateConfig(config.resolved_state_dir, config);
      process.stdout.write(`Initialised ${config.resolved_state_dir}\n`);

      if (opts.index) {
        const result = await runIndex(config, { incremental: false, commitAfterMs: BUILD_COMMIT_AFTER_MS });
        process.stdout.write(
          `Indexed ${result.filesIndexed} files, ${result.chunksAdded} chunks in ${result.durationMs}ms` +
          (result.parseErrors > 0 ? ` (${result.parseErrors} parse errors — check stderr)` : '') +
          (result.writeErrors > 0 ? ` (${result.writeErrors} files not written — check stderr)` : '') +
          '\n',
        );
        // As `mast index` does: a file missing from the index must not look like success (D389).
        if (result.writeErrors > 0) process.exitCode = 1;
      }
    });
}
