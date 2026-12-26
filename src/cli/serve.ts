import type { Command } from 'commander';
import { resolveConfig, type ResolvedConfig } from '../store/config.js';
import { serve, type ServeOptions } from '../mcp/server.js';
import { checkoutOf } from '../store/worktree.js';

const isLinkedWorktree = (projectRoot: string): boolean => checkoutOf(projectRoot)?.isLinked === true;

/**
 * @param runServe Injected so the flag semantics below can be tested without
 *   standing up a real stdio MCP server (§4.4). Production passes `serve`.
 * @param isWorktree Injected for the same reason. Production reads it from the
 *   checkout's `.git`.
 */
export function registerServeCommand(
  program: Command,
  runServe: (options: ServeOptions) => Promise<void> = serve,
  isWorktree: (projectRoot: string) => boolean = isLinkedWorktree,
): void {
  program
    .command('serve')
    .description('Start the MCP server over stdio')
    .option('--state-dir <dir>', 'State directory')
    .option('--no-startup-reindex', 'Skip the startup staleness check (not recommended)')
    // Declaration order is load-bearing: with `--watch` first, commander leaves
    // the pair undefined when neither is passed, which is not a request to watch.
    // Pinned by cli/__tests__/serve-options.test.ts.
    .option('--watch', 'Watch source files and reindex on change; a question straight after an edit may miss it')
    .option('--no-watch', 'Do not watch source files; each question first brings the index up to date (the default)')
    .action(async (opts: {
      stateDir?: string;
      startupReindex: boolean;  // commander --no-startup-reindex sets to false
      watch?: boolean;          // undefined when neither flag is passed
    }) => {
      const readSettings = (): ResolvedConfig => resolveConfig({ stateDirOverride: opts.stateDir });
      const config = readSettings();
      const inWorktree = isWorktree(config.resolved_project_root);
      // M7: `--watch` cannot turn a worktree's watcher on. An MCP config that
      // passes it is committed, so shared by every worktree, and would start one
      // watcher in each.
      if (inWorktree && opts.watch === true) {
        process.stderr.write(
          '[mast] watch: off in a git worktree; each question first compares the files on disk with the index\n',
        );
      }
      await runServe({
        config,
        readSettings,
        noStartupReindex: !opts.startupReindex,
        watch: opts.watch === true && !inWorktree,
        servesIndexAsIs: opts.watch === false && !opts.startupReindex,
      });
    });
}
