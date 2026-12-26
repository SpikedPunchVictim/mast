import { existsSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { resolveConfig, type ResolvedConfig } from '../store/config.js';
import { canonicalPath } from '../store/paths.js';
import { checkoutOf, isStateDirOutsideWorktree } from '../store/worktree.js';
import { UserError } from '../user-error.js';

/**
 * Which checkout a tool's `root` argument means, as the config to serve it
 * with (ADR 024, T-8). Returns `home` when it is the one the server runs in.
 *
 * `root` may be any directory of a checkout of the same repository. When the
 * server's project is a directory inside its checkout, the same directory of
 * the other checkout is meant.
 *
 * @throws UserError when `root` is no directory of this repository, or when
 * its index could not be told from another checkout's. Never answers from the
 * server's own checkout instead: that would be another branch's code.
 */
export function configForRoot(home: ResolvedConfig, root: string): ResolvedConfig {
  let asked: string;
  try {
    asked = realpathSync(resolve(home.resolved_project_root, root));
  } catch {
    throw new UserError(`root: ${root} does not exist. Pass a checkout of the repository at ${home.resolved_project_root}, or leave root out to ask about that one.`);
  }
  const homeProject = canonicalPath(home.resolved_project_root);
  if (asked === homeProject) return home;

  const homeCheckout = checkoutOf(homeProject);
  const checkout = checkoutOf(asked);
  if (homeCheckout === null || checkout === null || canonicalPath(checkout.commonDir) !== canonicalPath(homeCheckout.commonDir)) {
    throw new UserError(`root: ${root} is not a checkout of the repository at ${home.resolved_project_root}. This server answers only for that repository and its worktrees.`);
  }
  if (canonicalPath(checkout.root) === canonicalPath(homeCheckout.root)) return home;

  const project = join(canonicalPath(checkout.root), relative(canonicalPath(homeCheckout.root), homeProject));
  if (!existsSync(project)) {
    throw new UserError(`root: ${root} has no ${relative(checkout.root, project)}, the directory this server indexes.`);
  }
  const config = resolveConfig({ projectRoot: project });
  if (isStateDirOutsideWorktree(config) || canonicalPath(config.resolved_state_dir) === canonicalPath(home.resolved_state_dir)) {
    throw new UserError(
      `root: the state directory of ${project} resolved to ${config.resolved_state_dir}, which another checkout uses too. ` +
      `Its answers would mix two checkouts. The directory came from ${config.state_dir_source}: make it relative, or leave it unset.`,
    );
  }
  return config;
}
