#!/usr/bin/env node
/**
 * Stage 1 of ADR 023: the same snapshot route on Linux, where the README says the query
 * backend is brute-force `fts` rather than cached event ids.
 *
 *   docker run --rm -v $PWD:/work -w /work/deps node:24-slim node snap-linux.mjs 5000
 *
 * Measured 2026-10-17: a snapshot of 5,111 files is 258,392 bytes and takes 15 ms to write and
 * 21 ms to query, against 3 ms for a plain recursive readdir of the same tree. So on Linux the
 * snapshot *is* the traversal, and it is the traversal mast already does.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import watcher from '@parcel/watcher';

const ROOT = '/tmp/snaptree';
const FILES = Number(process.argv[2] ?? 5000);
rmSync(ROOT, { recursive: true, force: true });
let n = 0;
for (let d = 0; d < 100; d++) {
  const dir = join(ROOT, `m${d % 10}`, `s${d}`);
  mkdirSync(dir, { recursive: true });
  for (let f = 0; f < 60 && n < FILES; f++, n++) writeFileSync(join(dir, `f${f}.ts`), `export const v${f} = ${n};\n`);
}

const snap = '/tmp/snapshot.txt';
let t = Date.now();
await watcher.writeSnapshot(ROOT, snap);
const writeMs = Date.now() - t;
const bytes = readFileSync(snap);
console.log(`tree ${String(n)} files: writeSnapshot ${String(writeMs)} ms, ${String(bytes.length)} bytes`);
console.log(`  first 60 bytes: ${JSON.stringify(bytes.subarray(0, 60).toString('utf8'))}`);

writeFileSync(join(ROOT, 'snap-created.ts'), 'export const c = 1;\n');
await new Promise((r) => setTimeout(r, 400));
t = Date.now();
const evs = await watcher.getEventsSince(ROOT, snap);
console.log(`getEventsSince ${String(Date.now() - t)} ms, ${String(evs.length)} events: ${evs.map((e) => e.type).join(', ')}`);

t = Date.now();
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((a, e) => a + 1 + (e.isDirectory() ? walk(join(dir, e.name)) : 0), 0);
const walked = walk(ROOT);
console.log(`a plain recursive readdir walk: ${String(Date.now() - t)} ms (${String(walked)} entries)`);
