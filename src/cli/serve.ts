import type { Command } from 'commander';
import { resolveConfig } from '../store/config.js';
import { serve, type ServeOptions } from '../mcp/server.js';
import { checkoutOf } from '../store/worktree.js';

/** Where a project root is: a repository's main checkout, one of its linked worktrees, or outside git. */
export type ProjectPlace = 'repository' | 'worktree' | 'no-repository';

function placeOf(projectRoot: string): ProjectPlace {
  const checkout = checkoutOf(projectRoot);
  if (checkout === null) return 'no-repository';
  return checkout.isLinked ? 'worktree' : 'repository';
}

/**
 * @param runServe Injected so the flag semantics below can be tested without
 *   standing up a real stdio MCP server (§4.4). Production passes `serve`.
 * @param placeOfRoot Injected for the same reason. Production reads it from the
 *   checkout's `.git`.
 */
export function registerServeCommand(
  program: Command,
  runServe: (options: ServeOptions) => Promise<void> = serve,
  placeOfRoot: (projectRoot: string) => ProjectPlace = placeOf,
): void {
  program
    .command('serve')
    .description('Start the MCP server over stdio')
    .option('--state-dir <dir>', 'State directory')
    .option('--no-startup-reindex', 'Skip the startup staleness check (not recommended)')
    // Declaration order is load-bearing: with `--watch` first, commander leaves
    // the pair undefined when neither is passed, and the default depends on
    // where the project is. Pinned by cli/__tests__/serve-options.test.ts.
    .option('--watch', 'Watch source files and reindex on change (the default only outside a git repository)')
    .option('--no-watch', 'Do not watch source files; each question first brings the index up to date (the default in a git repository)')
    .action(async (opts: {
      stateDir?: string;
      startupReindex: boolean;  // commander --no-startup-reindex sets to false
      watch?: boolean;          // undefined when neither flag is passed
    }) => {
      const config = resolveConfig({ stateDirOverride: opts.stateDir });
      const place = placeOfRoot(config.resolved_project_root);
      // M7: `--watch` cannot turn a worktree's watcher on. An MCP config that
      // passes it is committed, so shared by every worktree, and would start one
      // watcher in each.
      if (place === 'worktree' && opts.watch === true) {
        process.stderr.write(
          '[mast] watch: off in a git worktree; each question first compares the files on disk with the index\n',
        );
      }
      await runServe({
        config,
        noStartupReindex: !opts.startupReindex,
        watch: place === 'worktree' ? false : opts.watch ?? place === 'no-repository',
        servesIndexAsIs: opts.watch === false && !opts.startupReindex,
      });
    });
}
