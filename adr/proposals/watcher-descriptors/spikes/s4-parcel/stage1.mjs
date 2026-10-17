#!/usr/bin/env node
/**
 * Stage 1 of ADR 023: what replaces `getWatched()`.
 *
 *   node stage1.mjs <tree root> <label>
 *
 * Two questions, both by measurement, neither answered by reading the library:
 *
 * 1. THE GAP. D067's reconciliation exists because chokidar's `ready` fires before its OS
 *    watch delivers, so a file created in that window produces no event and is never
 *    indexed. Does `@parcel/watcher` have the same window? A file is written at four
 *    moments: before subscribing, in the same tick as the subscribe call, in the same tick
 *    as it resolves, and well after. The window's width is the tree's subscribe time, so
 *    this is run against a tree big enough for that to be a real interval.
 *
 * 2. THE SNAPSHOT ROUND TRIP. Parcel's `writeSnapshot` / `getEventsSince` pair is the
 *    obvious candidate to replace the reconcile walk. What it costs on a real tree is
 *    compared against a plain recursive readdir of the same tree, which is what mast's own
 *    walk costs.
 *
 * Writes only inside the root it is given, and only files named for this probe.
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import watcher from '@parcel/watcher';

const [rootArg, label] = process.argv.slice(2);
if (!rootArg || !label) {
  console.error('usage: stage1.mjs <tree root> <label>');
  process.exit(2);
}
const ROOT = realpathSync(rootArg);

// ── 1. the gap ───────────────────────────────────────────────────────────────
const seen = new Map();
const events = [];
const sub = await watcher.subscribe(ROOT, (err, evs) => {
  if (err) { events.push(`ERROR ${String(err)}`); return; }
  for (const e of evs) { seen.set(e.path, `${e.type}@${String(Date.now() - t0)}ms`); events.push(e.path); }
});

const t0 = Date.now();
const write = (name) => {
  const p = join(ROOT, name);
  writeFileSync(p, 'export const probe = 1;\n');
  return p;
};

const before = write('probe-before-subscribe.ts');   // written before the call below: no event expected
await new Promise((r) => setTimeout(r, 150));
const duringCall = write('probe-during-subscribe.ts'); // same tick as the call, inside the window
await sub.unsubscribe();
const resolvedAt = Date.now() - t0;
const resub = await watcher.subscribe(ROOT, (err, evs) => {
  if (!err) for (const e of evs) seen.set(e.path, `${e.type}@${String(Date.now() - t0)}ms`);
});
const sameTick = write('probe-same-tick-as-resolve.ts');
await new Promise((r) => setTimeout(r, 1200));
const after = write('probe-well-after.ts');
await new Promise((r) => setTimeout(r, 1200));
await resub.unsubscribe();

const verdict = (p) => (seen.has(p) ? `EVENT ${seen.get(p)}` : 'NO EVENT');
console.log(`\n=== ${label} (${ROOT})`);
console.log(`subscribe resolved at +${String(resolvedAt)}ms`);
console.log(`  written before subscribing      : ${verdict(before)}   (expected: none; the index walk owns this)`);
console.log(`  written during subscribe        : ${verdict(duringCall)}`);
console.log(`  written same tick as resolve    : ${verdict(sameTick)}`);
console.log(`  written well after              : ${verdict(after)}`);

// ── 2. the snapshot round trip ────────────────────────────────────────────────
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, e) => {
  if (e.isDirectory()) return n + 1 + walk(join(dir, e.name));
  return n + 1;
}, 0);

const snapDir = mkdtempSync(join(tmpdir(), 'parcel-snap-'));
const snap = join(snapDir, 'snapshot.txt');
let t = Date.now();
await watcher.writeSnapshot(ROOT, snap, { ignore: [] });
const writeMs = Date.now() - t;
const snapBytes = statSync(snap).size;
t = Date.now();
const changes = await watcher.getEventsSince(ROOT, snap, { ignore: [] });
const sinceMs = Date.now() - t;
t = Date.now();
const walked = walk(ROOT);
const walkMs = Date.now() - t;
rmSync(snapDir, { recursive: true, force: true });

console.log(`  writeSnapshot()                 : ${String(writeMs)} ms  (${String(snapBytes)} bytes)`);
console.log(`  getEventsSince()                : ${String(sinceMs)} ms  (${String(changes.length)} events)`);
console.log(`  a plain recursive readdir walk  : ${String(walkMs)} ms  (${String(walked)} entries)\n`);
