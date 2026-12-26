#!/usr/bin/env node
/**
 * Which `ignore` entries prune a directory subtree, and which leave the files under it
 * watched (ADR 023 stage 2).
 *
 *   node prune-map.mjs
 *
 * The stakes are asymmetric, and that is the point of measuring rather than assuming:
 * mast's own rules are applied to the events a subscription delivers, so an entry that
 * fails to prune costs a discarded event, while an entry that prunes a directory mast
 * needed costs a *missed* event — an index that is quietly stale. So each form is tested
 * for the thing mast would ask of it: does a write INSIDE a pruned directory still arrive?
 *
 * Read from `@parcel/watcher` 2.6.0, whose `wrapper.js` is the primary source for what the
 * forms mean before the native matcher sees them: a RegExp becomes an `ignoreGlob` (and
 * throws here if it carries flags), a glob becomes a picomatch regex, and any other string
 * is resolved against the watched directory into an absolute `ignorePath`.
 *
 * Needs `@parcel/watcher` resolvable from where it runs.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import watcher from '@parcel/watcher';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'parcel-prune-')));

// The tree every probe runs against: one nested copy of each shape mast cares about.
const SHAPES = [
  'plain/inside.ts', // a directory that must never be pruned
  'node_modules/dep/inside.ts', // the exclude every monorepo has
  '.git/objects/inside.ts', // churn, pruned unless named
  '.agents/notes/inside.ts', // a dot directory `include_dot_dirs` may name
  'src/icons.png/inside.ts', // a *directory* whose name has an unindexed extension
  'mast-state/index.json', // the state directory, below the root
];

function build() {
  for (const rel of SHAPES) {
    mkdirSync(join(ROOT, rel, '..'), { recursive: true });
    writeFileSync(join(ROOT, rel), 'export const x = 1;\n');
  }
}

/** Which of the shapes still deliver an event when written to, under `ignore`. */
async function probe(label, ignore) {
  const delivered = [];
  let error = null;
  let sub;
  try {
    sub = await watcher.subscribe(ROOT, (err, events) => {
      if (err) error = String(err);
      else for (const e of events) delivered.push(e.path.slice(ROOT.length + 1));
    }, { ignore });
  } catch (err) {
    console.log(`${label.padEnd(38)} -> THREW ${String(err).split('\n')[0]}`);
    return;
  }
  await new Promise((r) => setTimeout(r, 800));
  for (const rel of SHAPES) writeFileSync(join(ROOT, rel), 'export const x = 2;\n');
  await new Promise((r) => setTimeout(r, 1200));
  await sub.unsubscribe();

  const missed = SHAPES.filter((s) => !delivered.includes(s));
  console.log(
    `${label.padEnd(38)} -> delivered ${delivered.length}/${SHAPES.length}` +
      (missed.length ? `  MISSED ${missed.join(' ')}` : '  nothing missed') +
      (error ? `  ERR ${error}` : ''),
  );
}

rmSync(ROOT, { recursive: true, force: true });
build();

await probe('no ignore (control)', undefined);
// The three forms, each aimed at `node_modules`.
await probe('**/node_modules  (glob, subtree)', ['**/node_modules']);
await probe('**/node_modules/** (glob)', ['**/node_modules/**']);
await probe('node_modules  (bare string)', ['node_modules']);
await probe(join(ROOT, 'node_modules') + '  (absolute)', [join(ROOT, 'node_modules')]);
// The shapes mast's own rules decide on, as the candidates for the mapping.
await probe('absolute state dir', [join(ROOT, 'mast-state')]);
await probe('**/*.png  (directory-named bug?)', ['**/*.png']);
await probe('**/.git  (dot directory)', ['**/.git']);
await probe('a RegExp (no flags)', [/\/mast-state\//]);
// Throws rather than matching, and `probe` catches that itself — which is the
// finding: a flag on a RegExp ignore entry is rejected outright by the wrapper.
await probe('a RegExp with /i', [/MAST-STATE/i]);

rmSync(ROOT, { recursive: true, force: true });
