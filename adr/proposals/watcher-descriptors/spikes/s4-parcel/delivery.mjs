#!/usr/bin/env node
/**
 * What a `@parcel/watcher` subscription delivers, and what its `ignore` option suppresses
 * (D158, the reserve option).
 *
 *   node delivery.mjs
 *
 * Scratch tree in a temp dir — the corpora this is sized against are read-only. Prints one
 * line per step: the events that arrived, or `NO EVENT`.
 *
 * Needs `@parcel/watcher` resolvable from where it runs; the results in the proposal are
 * from 2.6.0 on macOS, whose default backend is `fs-events`.
 */
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import watcher from '@parcel/watcher';

// Realpath'd: on macOS `tmpdir()` is under /var, which is a symlink to /private/var, and the
// events come back spelled the other way — so a label sliced by the unresolved path is
// mangled for every event.
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'parcel-delivery-')));
const rel = (p) => p.slice(ROOT.length + 1);

// ── what it delivers ────────────────────────────────────────────────────────
{
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(join(ROOT, 'a'), { recursive: true });
  writeFileSync(join(ROOT, 'a', 'keep.ts'), 'export const keep = 1;\n');

  const seen = [];
  const sub = await watcher.subscribe(ROOT, (err, events) => {
    if (err) seen.push(`ERROR ${String(err)}`);
    else for (const e of events) seen.push(`${e.type} ${rel(e.path)}`);
  });

  const step = async (name, fn) => {
    seen.length = 0;
    fn();
    await new Promise((r) => setTimeout(r, 900));
    console.log(`${name.padEnd(30)} -> ${seen.length ? [...seen].sort().join(', ') : 'NO EVENT'}`);
  };

  await new Promise((r) => setTimeout(r, 900));
  await step('create a new file', () => writeFileSync(join(ROOT, 'a', 'new.ts'), 'export const n = 1;\n'));
  await step('modify a file', () => writeFileSync(join(ROOT, 'a', 'new.ts'), 'export const n = 2;\n'));
  await step('rename a file', () => renameSync(join(ROOT, 'a', 'new.ts'), join(ROOT, 'a', 'renamed.ts')));
  await step('delete a file', () => rmSync(join(ROOT, 'a', 'renamed.ts')));
  await step('create a directory two deep', () => {
    mkdirSync(join(ROOT, 'x', 'y'), { recursive: true });
    writeFileSync(join(ROOT, 'x', 'y', 'deep.ts'), 'export const d = 1;\n');
  });
  await step('write in the new deep dir', () => writeFileSync(join(ROOT, 'x', 'y', 'deep.ts'), 'export const d = 2;\n'));
  await sub.unsubscribe();
}

// ── what `ignore` suppresses ─────────────────────────────────────────────────
{
  const IG = realpathSync(mkdtempSync(join(tmpdir(), 'parcel-ignore-')));
  rmSync(IG, { recursive: true, force: true });
  mkdirSync(join(IG, 'sub'), { recursive: true });
  const files = ['skipme.ts', 'other.ts', 'sub/skipme.ts', 'sub/other.ts'];
  for (const f of files) writeFileSync(join(IG, f), 'export const x = 1;\n');

  const probe = async (label, ignore) => {
    const hits = [];
    const sub = await watcher.subscribe(IG, (err, events) => {
      if (!err) for (const e of events) hits.push(e.path.slice(IG.length + 1));
    }, { ignore });
    await new Promise((r) => setTimeout(r, 700));
    for (const f of files) writeFileSync(join(IG, f), 'export const x = 2;\n');
    await new Promise((r) => setTimeout(r, 1000));
    await sub.unsubscribe();
    console.log(`${label.padEnd(30)} -> ${[...new Set(hits)].sort().join(', ') || 'NOTHING'}`);
  };

  console.log('');
  await probe('control (no ignore)', []);
  await probe('["other.ts"] a file', ['other.ts']);
  await probe('["sub"] a directory', ['sub']);
  await probe('["**/*.ts"] a glob', ['**/*.ts']);
  await probe('[/skipme\\.ts$/] a RegExp', [/skipme\.ts$/]);
  await probe('absolute file path', [join(IG, 'other.ts')]);
  rmSync(IG, { recursive: true, force: true });
}
