#!/usr/bin/env node
/**
 * What spelling does a subscription report paths in — the one it was given, or the
 * canonical one (ADR 023 stage 2)?
 *
 *   node path-spelling.mjs
 *
 * This matters for one line of mast and for the whole watch: `shouldWatchPath`
 * decides whether an event is in scope by taking `relative(projectRoot, path)` and
 * rejecting anything that leaves the root, so a backend that reports a *resolved*
 * path where mast configured an unresolved one has every event rejected — a watch
 * that announces itself and then delivers nothing at all.
 *
 * On macOS `/var` is a symlink to `/private/var` and `tmpdir()` is under it, which
 * is how the same class of bug reached mast before (D279, where a worktree's own
 * state directory read as outside the worktree for exactly this reason).
 *
 * Needs `@parcel/watcher` resolvable from where it runs.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import watcher from '@parcel/watcher';

const GIVEN = mkdtempSync(join(tmpdir(), 'parcel-spelling-'));
const CANONICAL = realpathSync(GIVEN);
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`configured root : ${GIVEN}`);
console.log(`canonical root  : ${CANONICAL}`);
console.log(`they differ     : ${GIVEN !== CANONICAL}`);
console.log('');

async function probe(label, dir) {
  const seen = [];
  const sub = await watcher.subscribe(dir, (err, events) => {
    if (err) seen.push(`ERROR ${String(err)}`);
    else for (const e of events) seen.push(e.path);
  });
  await settle(700);
  writeFileSync(join(GIVEN, `${label}.ts`), 'export const x = 1;\n');
  await settle(900);
  await sub.unsubscribe();

  const first = seen[0] ?? '(nothing delivered)';
  console.log(`${label.padEnd(12)} subscribed to ${dir === GIVEN ? 'the given path    ' : 'the canonical path'}`);
  console.log(`             delivered   ${first}`);
  if (seen.length > 0) {
    console.log(`             relative(configured, delivered) = ${relative(GIVEN, first)}`);
    console.log(`             in scope by mast's rule          = ${!relative(GIVEN, first).startsWith('..')}`);
  }
}

await probe('given', GIVEN);
await probe('canonical', CANONICAL);

rmSync(GIVEN, { recursive: true, force: true });
