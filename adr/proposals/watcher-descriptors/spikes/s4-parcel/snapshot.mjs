#!/usr/bin/env node
/**
 * Stage 1 of ADR 023: does the snapshot route work, on macOS?
 *
 *   node snapshot.mjs <tree root>
 *
 * Snapshots, then creates, modifies and deletes a file, then asks what changed since. On macOS
 * the snapshot is 30 bytes — an FSEvents device id and event id — and `getEventsSince` answers
 * from the cached event stream. An earlier version of this measurement reported the route as
 * broken because it called `getEventsSince` without changing anything in between, and got the
 * right answer for that question: nothing.
 */
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import watcher from '@parcel/watcher';

const ROOT = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), 'snap-'));
const snap = join(dir, 'snapshot.txt');

let t = Date.now();
await watcher.writeSnapshot(ROOT, snap);
const t1 = Date.now() - t;
const bytes = readFileSync(snap);
console.log(`writeSnapshot: ${String(t1)} ms, ${String(bytes.length)} bytes`);
console.log(`  first 80 bytes: ${JSON.stringify(bytes.subarray(0, 80).toString('utf8'))}`);

// What changed since: one create, one modify, one delete.
writeFileSync(join(ROOT, 'snap-created.ts'), 'export const c = 1;\n');
writeFileSync(join(ROOT, 'snap-modified.ts'), 'export const m = 1;\n');
await new Promise((r) => setTimeout(r, 300));
writeFileSync(join(ROOT, 'snap-modified.ts'), 'export const m = 2;\n');
const doomed = join(ROOT, 'snap-doomed.ts');
writeFileSync(doomed, 'export const d = 1;\n');
await new Promise((r) => setTimeout(r, 300));
unlinkSync(doomed);
await new Promise((r) => setTimeout(r, 800));

t = Date.now();
const evs = await watcher.getEventsSince(ROOT, snap);
console.log(`getEventsSince: ${String(Date.now() - t)} ms, ${String(evs.length)} events`);
for (const e of evs.slice(0, 6)) console.log(`   ${e.type} ${e.path.slice(ROOT.length + 1)}`);
rmSync(dir, { recursive: true, force: true });
