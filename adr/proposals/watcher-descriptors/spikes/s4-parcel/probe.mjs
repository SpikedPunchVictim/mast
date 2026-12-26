#!/usr/bin/env node
/**
 * What a watch holds: the watcher mast ships, and `@parcel/watcher` on its own.
 *
 *   node probe.mjs <project root> mast   <label>   the shipped watcher, from `dist/`
 *   node probe.mjs <project root> parcel <label>   the module alone, with mast's rules off
 *
 * Read-only against the tree; the mast watcher's state directory is a temp dir.
 * Counts this process's open files with `lsof`, which is the instrument that can see a
 * native addon's handles — `process.getActiveResourcesInfo()` only sees libuv's, so it
 * reports nothing at all for a backend that runs its own FSEvents client (D158).
 *
 * `chokidar` is *refused*, not ignored. Until ADR 023 stage 3 this arm built a chokidar
 * watch; the dependency is gone and `startWatchMode` no longer reads a backend name, so
 * accepting the word would run this backend and print it under a label that has measured
 * something else entirely. The chokidar figures its arm produced are in
 * `proposals/watcher-descriptors/PROPOSAL.md`, which is where a comparison with them is
 * to be read from.
 *
 * Needs `@parcel/watcher` resolvable from where it runs. The numbers in the proposal were
 * produced that way, with `@parcel/watcher` 2.6.0; the module is a dependency of mast now,
 * so running from the repo resolves it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const MAST = resolve(process.env.MAST_REPO ?? join(import.meta.dirname, '..', '..', '..', '..', '..'));
const [root, library, label] = process.argv.slice(2);
if (!root || !library || !label) {
  console.error('usage: probe.mjs <project root> mast|parcel <label>');
  process.exit(2);
}
if (library === 'chokidar') {
  console.error(
    'probe.mjs: chokidar was deleted in ADR 023 stage 3 commit 1. This arm cannot reproduce its\n' +
    'figures, and running it would label a parcel measurement as chokidar. The comparison is in\n' +
    'proposals/watcher-descriptors/PROPOSAL.md; use `mast` to measure what ships now.',
  );
  process.exit(2);
}
if (library !== 'mast' && library !== 'parcel') {
  console.error(`probe.mjs: unknown arm '${library}'; use mast or parcel`);
  process.exit(2);
}
// Resolved, so the labels this prints are comparable with lsof's own and with each other.
const abs = realpathSync(resolve(root));

function fdsByType() {
  const out = execFileSync('lsof', ['-n', '-p', String(process.pid)], { encoding: 'utf8', maxBuffer: 1 << 30 });
  const counts = {};
  for (const line of out.split('\n').slice(1)) {
    const type = line.trim().split(/\s+/)[4];
    if (type) counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}
const delta = (before, after) => Object.fromEntries(
  [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    .map((t) => [t, (after[t] ?? 0) - (before[t] ?? 0)]).filter(([, n]) => n !== 0));

const treeStats = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((acc, e) => {
  if (e.isDirectory()) {
    const sub = treeStats(join(dir, e.name));
    return { files: acc.files + sub.files, dirs: acc.dirs + sub.dirs + 1 };
  }
  return e.isFile() ? { files: acc.files + 1, dirs: acc.dirs } : acc;
}, { files: 0, dirs: 0 });

const before = fdsByType();
const started = Date.now();
let held = null;
let stop = async () => {};

if (library === 'mast') {
  const state = mkdtempSync(join(tmpdir(), 'mast-probe-'));
  process.env.MAST_STATE_DIR = state;
  const { startWatchMode } = await import(join(MAST, 'dist', 'indexer', 'watcher.js'));
  const { resolveConfig } = await import(join(MAST, 'dist', 'store', 'config.js'));
  const ready = Promise.withResolvers();
  const handle = startWatchMode({
    config: resolveConfig({ projectRoot: abs }),
    runBatch: async () => {},
    onWarn: () => {},
    onReady: () => { ready.resolve(); },
  });
  await ready.promise;
  held = handle.watchedPathCount();
  stop = async () => { await handle.close(); rmSync(state, { recursive: true, force: true }); };
} else {
  const watcher = (await import('@parcel/watcher')).default;
  // No ignore patterns: an upper bound on what this tree costs parcel, since mast's own
  // rule would prune subtrees and this prunes none.
  const subscription = await watcher.subscribe(abs, () => {});
  await new Promise((r) => setTimeout(r, 2000));
  stop = async () => { await subscription.unsubscribe(); };
}

const after = fdsByType();
const stats = treeStats(abs);
await stop();

console.log(JSON.stringify({
  label, library, root: abs,
  tree_files: stats.files, tree_dirs: stats.dirs,
  fds_held: delta(before, after),
  watched_paths_reported: held,
  to_ready_ms: Date.now() - started,
}, null, 1));
