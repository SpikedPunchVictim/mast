#!/usr/bin/env node
/**
 * Does `writeSnapshot` / `getEventsSince` recover the D067 window — a write that lands
 * between the snapshot and the subscription going live (ADR 023 stage 2)?
 *
 *   node catchup.mjs
 *
 * This is the load-bearing claim of the parcel backend's reconciliation: the window is not
 * recoverable from the events themselves, so if it is not recoverable from the snapshot
 * pair either, the catch-up is decoration and the index leans on JIT staleness alone.
 *
 * Needs `@parcel/watcher` resolvable from where it runs.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import watcher from '@parcel/watcher';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'parcel-catchup-')));
const SNAP = join(ROOT, 'snapshot.txt');
const rel = (p) => p.slice(ROOT.length + 1);
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(join(ROOT, 'src'), { recursive: true });
writeFileSync(join(ROOT, 'src', 'before.ts'), 'export const b = 1;\n');

// Order is the whole experiment, and it is the order mast would use: snapshot, then a write
// that no subscription is yet listening for, then subscribe, then a write it should deliver.
await watcher.writeSnapshot(ROOT, SNAP);
writeFileSync(join(ROOT, 'src', 'in-the-window.ts'), 'export const w = 1;\n');
await settle(200);

const delivered = [];
const sub = await watcher.subscribe(ROOT, (err, events) => {
  if (err) delivered.push(`ERROR ${String(err)}`);
  else for (const e of events) delivered.push(`${e.type} ${rel(e.path)}`);
});
await settle(800);
writeFileSync(join(ROOT, 'src', 'after-live.ts'), 'export const a = 1;\n');
await settle(800);

const since = await watcher.getEventsSince(ROOT, SNAP);
await sub.unsubscribe();

console.log('delivered by the subscription:');
for (const d of delivered) console.log(`  ${d}`);
console.log('reported by getEventsSince:');
for (const e of since) console.log(`  ${e.type} ${rel(e.path)}`);

const recovered = since.map((e) => rel(e.path));
console.log('');
console.log(
  `the window is ${recovered.includes('src/in-the-window.ts') ? 'RECOVERABLE' : 'LOST'} from the snapshot, ` +
    `and the delivered set ${delivered.some((d) => d.includes('in-the-window')) ? 'also had it' : 'did not have it'}`,
);

rmSync(ROOT, { recursive: true, force: true });
