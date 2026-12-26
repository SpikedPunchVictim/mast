#!/usr/bin/env node
/**
 * What the *walk* does with a symbolic link (ADR 023 stage 3, commit 3).
 *
 *   node walk-links.mjs <dir given to symlink-fixture.sh>
 *
 * `drive-links.mjs` asks whether a link starts a batch; this asks the question underneath
 * it — whether the walk behind the gap recovery reports a link at all, and whether it
 * descends into one. It is deliberately independent of `isIgnoredPath`'s signature so the
 * same script measures before and after that rule moves: the only mast symbol it uses is
 * `findFilesInScope`, and the two arms differ in the `isIgnored` closed over it.
 *
 *   arm 1  nothing is out of scope      — what does the walk itself do with a link?
 *   arm 2  the caller excludes links    — what did the guard buy?
 *
 * Compare with `mast index` on the same fixture: the indexer's rule is the one the
 * recovery has to agree with, and it is measured, not assumed.
 */
import { lstatSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const R = new URL('../../../../../', import.meta.url).pathname;
const { findFilesInScope } = await import(join(R, 'dist/indexer/watcher.js'));

const proj = join(resolve(process.argv[2] ?? '.'), 'proj');
const listDirectory = async (directory) =>
  (await readdir(directory, { withFileTypes: true })).map((e) => ({
    name: e.name,
    isDirectory: e.isDirectory(),
    isFile: e.isFile(),
    isSymbolicLink: e.isSymbolicLink(),
  }));

const shows = (files) => files.map((f) => f.slice(proj.length + 1)).sort();

// What `readdir` itself says about the fixture's links: the fact the decision turns on.
// If `isSymbolicLink()` were false here, the rule would have nothing to read and the
// entries below it would be treated as files — which is the harmless direction.
for (const dir of [proj, join(proj, 'src')]) {
  for (const e of await listDirectory(dir)) {
    if (!e.isSymbolicLink) continue;
    console.log(`readdir: ${join(dir, e.name).slice(proj.length + 1)} isSymbolicLink=true isFile=${e.isFile} isDirectory=${e.isDirectory}`);
  }
}

for (const [label, isIgnored] of [
  ['nothing out of scope', () => false],
  ['the caller excludes links', (abs) => { try { return lstatSync(abs).isSymbolicLink(); } catch { return false; } }],
]) {
  const found = await findFilesInScope({ projectRoot: proj, listDirectory, isIgnored });
  console.log(`${label.padEnd(26)} -> ${shows(found.files).join(', ') || '(nothing)'}`);
}
