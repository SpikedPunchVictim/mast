import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { buildStatus, type StatusReport } from './status.js';
import { PACKAGE_ROOT } from './docs-cmd.js';
import { compareSchemaVersions } from '../store/index-stamp.js';
import { STALE_PATHS_CAP } from '../indexer/freshness.js';

/** Absolute path of the shipped rules text; `assets` is in the package's `files`. */
export const PRIME_ASSET_PATH = join(PACKAGE_ROOT, 'assets', 'prime.md');

/**
 * Renders the session primer for one of four index states.
 *
 * The rules are printed only when the index can be trusted to answer (fresh, or
 * stale with a reindex instruction). Telling a model to use an index that does not
 * exist, or one that describes a different tree, teaches it to ignore the primer,
 * so those two states say what is wrong instead.
 *
 * Pure: `now` is a parameter so the age line is deterministic.
 */
export function renderPrime(status: StatusReport, rules: string, now: Date): string {
  if (!status.initialised) {
    return [
      `mast has no index at ${status.state_dir}.`,
      'Use ordinary search tools (grep, glob, reading files) here.',
      'Run `mast init` in the project to create an index.',
    ].join('\n') + '\n';
  }

  if (status.freshness_cause === 'root_mismatch') {
    return [
      `The mast index at ${status.state_dir} describes a different tree than ${status.project_root}.`,
      'mast results here cannot be trusted, and reindexing will not fix it.',
      'Use ordinary search tools, and check the project path and --state-dir.',
    ].join('\n') + '\n';
  }

  // The read tools refuse an index of another schema version (D138), so the
  // rules are followed by how to get one they will answer from.
  if (status.freshness_cause === 'index_version') {
    // This mast never empties an index a newer one built, and its server stops
    // before the handshake over one, so mast_reindex is no way out there (D235).
    const isNewer = status.index_schema_version !== null && compareSchemaVersions(status.index_schema_version, status.schema_version) > 0;
    return rules.trimEnd() + '\n\n' + [
      `The mast index at ${status.state_dir} was built by schema ${String(status.index_schema_version)}, ` +
        `and this mast reads schema ${status.schema_version}.`,
      isNewer
        ? 'A newer mast built it, and this one will not rebuild it. Upgrade mast, or use ordinary search tools here.'
        : 'The mast tools that read the index return an error until the two match. Call mast_reindex: it rebuilds an index an older mast built.',
    ].join('\n') + '\n';
  }

  if (status.freshness_cause === 'stamp_unreadable') {
    return rules.trimEnd() + '\n\n' + [
      `index.json could not be read at ${status.state_dir}, so the version that built this index is not known.`,
      'Call mast_reindex to rebuild it before relying on mast results.',
    ].join('\n') + '\n';
  }

  const health = [
    `mast index: ${String(status.indexed_files ?? 0)} files, last indexed ${describeAge(status.last_indexed, now)}.`,
  ];
  if (!status.index_fresh) health.push(...describeDrift(status));

  return rules.trimEnd() + '\n\n' + health.join('\n') + '\n';
}

/** How many paths of each category the primer names. It is read every session, so it stays short. */
const PRIMER_PATHS_PER_CATEGORY = 3;

/**
 * What a stale index means for the session, scoped to the files it affects.
 *
 * The earlier text was one line, "Call mast_reindex before relying on mast
 * results", for any non-zero count. An agent that read it against a count of
 * 116 stopped using mast, although none of the files it was working on were
 * among them. So this says how much of the index is affected, names the files,
 * and asks for a reindex only for the two categories mast cannot correct while
 * answering: a changed file is re-parsed or flagged on read, an unindexed or
 * deleted one is not.
 */
function describeDrift(status: StatusReport): string[] {
  const counts = status.stale_breakdown;
  const paths = status.stale_paths;
  const lines: string[] = [];
  if ((status.stale_files ?? 0) > 0) {
    lines.push(
      // Not "N of M": the stale count includes unindexed files, which the
      // indexed count cannot (D234).
      `The index (${String(status.indexed_files ?? 0)} files) is behind on ${String(status.stale_files ?? 0)} files. ` +
      'Results for every other file are current, so keep using mast.',
    );
  }
  // A separate state from the three below: these files are indexed and
  // current, and it is the edges out of them that are not.
  const waiting = status.pending_edge_repairs ?? 0;
  if (waiting > 0) {
    lines.push(
      `${String(waiting)} files have not had their call and inheritance edges brought up to date after a recent change. ` +
      'Search and signatures are unaffected; mast_callers, mast_implementors and mast_rename_impact may be incomplete. ' +
      'Call mast_reindex to finish.',
    );
  }
  if (counts === null || paths === null) return lines;

  const named = (kind: 'changed' | 'unindexed' | 'deleted'): string => {
    const shown = paths[kind].slice(0, PRIMER_PATHS_PER_CATEGORY);
    const omitted = counts[kind] - shown.length;
    return shown.join(', ') + (omitted > 0 ? ` and ${String(omitted)} more` : '');
  };
  if (counts.changed > 0) {
    lines.push(
      `Changed since indexing (${String(counts.changed)}): ${named('changed')}. ` +
      'mast re-parses one of these when you query it by file or symbol, and marks a search result from one `stale`.',
    );
  }
  if (counts.unindexed > 0) {
    lines.push(`Not indexed (${String(counts.unindexed)}): ${named('unindexed')}. mast cannot see these.`);
  }
  if (counts.deleted > 0) {
    lines.push(`Indexed but gone from disk (${String(counts.deleted)}): ${named('deleted')}.`);
  }
  if (counts.unindexed > 0 || counts.deleted > 0) {
    lines.push(`Call mast_reindex to bring those in; it only processes files that differ. \`mast status\` lists up to ${String(STALE_PATHS_CAP)} of each.`);
  }
  return lines;
}

function describeAge(lastIndexed: string | null, now: Date): string {
  if (lastIndexed === null) return 'never';
  const seconds = Math.max(0, Math.floor((now.getTime() - new Date(lastIndexed).getTime()) / 1_000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

export function registerPrimeCommand(program: Command): void {
  program
    .command('prime [path]')
    .description('Print the session primer: how to use mast here, and the live index health')
    .option('--state-dir <dir>', 'State directory')
    .action(async (projectPath: string | undefined, opts: { stateDir?: string }) => {
      // Exit 0 in every state, unlike `mast status`: this runs from a session-start
      // hook, where a non-zero exit is a failure the user sees. "No index" is a
      // state the primer reports in its text, not an error of the command.
      const status = await buildStatus({ path: projectPath, stateDir: opts.stateDir });
      const rules = readFileSync(PRIME_ASSET_PATH, 'utf8');
      process.stdout.write(renderPrime(status, rules, new Date()));
    });
}
