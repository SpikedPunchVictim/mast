#!/usr/bin/env node
/**
 * What each watcher holds on Linux (D158 — the reserve option's other platform).
 *
 *   docker run --rm -v $PWD:/work -w /work node:24-slim sh -c "\
 *     npm install --prefix /work/deps --no-fund --no-audit chokidar@^5.0.0 @parcel/watcher@2.6.0 && \
 *     DEPS=/work/deps/node_modules TREE=/tmp/tree FILES=32760 DIRS=7154 node /work/probe/linux-probe.mjs"
 *
 * Generates its tree inside the container, so nothing outside it is touched, and measures with
 * /proc/self/fdinfo rather than lsof: every inotify watch is one `inotify wd:` line on the
 * instance's fd, so the lines count watches and the fds carrying them count instances. Inotify
 * is not recursive, so a per-directory watcher needs one watch per directory and a per-file
 * watcher one per file — which is the difference being measured.
 *
 * `ready_ms` is time to the watcher's own readiness signal, never the settle sleep this script
 * takes afterwards; charging that to the watcher would be measuring the script.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEPS = process.env.DEPS ?? '/work/deps/node_modules';
const ROOT = process.env.TREE ?? '/tmp/tree';
const FILES = Number(process.env.FILES ?? 2000);
const DIRS = Number(process.env.DIRS ?? 200);

function buildTree() {
  const started = Date.now();
  const perDir = Math.ceil(FILES / DIRS);
  let made = 0;
  for (let d = 0; d < DIRS; d++) {
    const dir = join(ROOT, `mod${String(d % 50)}`, `sub${String(d)}`);
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < perDir && made < FILES; f++, made++) {
      writeFileSync(join(dir, `f${String(f)}.ts`), `export const v${String(f)} = ${String(f)};\n`);
    }
  }
  return { builtMs: Date.now() - started, files: made, dirs: 50 + DIRS };
}

function state() {
  let fds = 0, instances = 0, watches = 0;
  for (const fd of readdirSync('/proc/self/fd')) {
    fds++;
    try {
      const lines = readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8').match(/^inotify/gm);
      if (lines) { instances++; watches += lines.length; }
    } catch { /* fd closed under us */ }
  }
  return { open_fds: fds, inotify_instances: instances, inotify_watches: watches };
}

const limits = Object.fromEntries(
  ['max_user_watches', 'max_user_instances', 'max_queued_events']
    .map((k) => [k, readFileSync(`/proc/sys/fs/inotify/${k}`, 'utf8').trim()]),
);

const built = buildTree();
const before = state();
const results = [];

async function run(name, start, stop) {
  const t0 = Date.now();
  const started = await start();
  const mid = state();
  results.push({
    watcher: name,
    ready_ms: started.readyMs,
    measured_at_ms: Date.now() - t0,
    inotify_watches: mid.inotify_watches - before.inotify_watches,
    inotify_instances: mid.inotify_instances - before.inotify_instances,
    open_fds_held: mid.open_fds - before.open_fds,
    warnings: started.warnings ?? 0,
  });
  await stop(started);
}

// chokidar, the library mast watches with (pinned to mast's range).
await run('chokidar@5', async () => {
  const chokidar = (await import(join(DEPS, 'chokidar', 'index.js'))).default;
  const warnings = [];
  const t0 = Date.now();
  const w = chokidar.watch(ROOT, { ignoreInitial: true });
  w.on('error', (e) => warnings.push(String(e).slice(0, 60)));
  await new Promise((r) => w.on('ready', r));
  return { warnings: warnings.length, w, readyMs: Date.now() - t0 };
}, async ({ w }) => { await w.close(); });

// @parcel/watcher, the reserve option.
await run('@parcel/watcher@2.6', async () => {
  const watcher = (await import(join(DEPS, '@parcel', 'watcher', 'index.js'))).default;
  const t0 = Date.now();
  const sub = await watcher.subscribe(ROOT, () => {});
  // The settle is not part of the readiness measurement: the two watchers signal readiness at
  // different moments and the sleep is the same either way, so charging it to parcel would be
  // measuring this script.
  const readyMs = Date.now() - t0;
  await new Promise((r) => setTimeout(r, 1500));
  return { sub, readyMs };
}, async ({ sub }) => { await sub.unsubscribe(); });

console.log(JSON.stringify({ tree: { files: built.files, dirs: built.dirs, buildMs: built.buildMs }, limits, results }, null, 1));
