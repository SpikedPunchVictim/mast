#!/usr/bin/env node
/**
 * What a watch holds, counted in-process (D158, step 2).
 *
 *   node count.mjs <project root> <label>
 *
 * `s1-open-files/count.mjs` counted the process's open files with `lsof`, which is
 * macOS-only and needs a second process. This counts libuv's own accounting of the
 * OS watches it holds, so it needs neither, and it reports the number the watch is
 * responsible for beside it.
 *
 * It was written when those two were the same number — one OS watch per path — and that
 * equality is what licensed `mast_status` reporting the paths rather than a descriptor
 * count. ADR 023 replaced the backend with one that runs its own FSEvents client outside
 * libuv, so `os_watches_held` is 0 and `agree` is false: measured on nest and on n8n, at
 * `count.mast.nest.out.txt` and `count.mast.n8n.out.txt`. The script still prints both
 * numbers, because the distance between them is the open question about what
 * `watched_paths` should report rather than a fault in the instrument.
 *
 * Starts the watch `mast serve` starts, from the built `dist/`, with a state
 * directory outside the project, so it indexes nothing and writes nothing in the
 * project. Read-only against the tree.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const { startWatchMode } = await import(join(REPO, 'dist', 'indexer', 'watcher.js'));
const { resolveConfig } = await import(join(REPO, 'dist', 'store', 'config.js'));

const [root, label] = process.argv.slice(2);
if (!root || !label) {
  console.error('usage: count.mjs <project root> <label>');
  process.exit(2);
}

/** libuv names the OS watch per platform: `FSEventWrap` on macOS, `FSWatcher` elsewhere. */
const osWatches = () =>
  process.getActiveResourcesInfo().filter((r) => r.endsWith('EventWrap') || r === 'FSWatcher').length;

const state = mkdtempSync(join(tmpdir(), 'mast-watch-count-'));
process.env.MAST_STATE_DIR = state;
const before = osWatches();
const warnings = [];
const ready = Promise.withResolvers();
const started = Date.now();
const handle = startWatchMode({
  config: resolveConfig({ projectRoot: resolve(root) }),
  runBatch: async () => {},
  onWarn: (message) => { warnings.push(message); },
  onReady: () => { ready.resolve(); },
});
await ready.promise;
const reported = handle.watchedPathCount();
const after = osWatches();
await handle.close();
rmSync(state, { recursive: true, force: true });

console.log(JSON.stringify({
  label,
  root: resolve(root),
  os_watches_held: after - before,
  watched_paths_reported: reported,
  agree: after - before === reported,
  start_and_settle_ms: Date.now() - started,
  warnings: warnings.length,
}, null, 1));
