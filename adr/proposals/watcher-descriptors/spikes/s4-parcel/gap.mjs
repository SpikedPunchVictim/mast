#!/usr/bin/env node
/**
 * Stage 1 of ADR 023: the FSEvents client's two behaviours a swap inherits.
 *
 *   node gap.mjs <tree root> [fresh]
 *
 * `fresh` rebuilds a 20,000-file tree first. Against a tree written seconds ago the
 * subscription answers with a burst of `create` events for files nothing changed, and with
 * `Events were dropped by the FSEvents client. File system must be re-scanned.` errors; against
 * a tree written twenty minutes ago it does neither. Run it both ways.
 *
 * Reports how many of the five files it writes come back, and every error the callback is
 * handed. The count is of ALL creates, so on a fresh tree it is dominated by the replay.
 */
// Does a FRESH large tree lose events on first ingest, and where does the error surface?
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import watcher from '@parcel/watcher';

const ROOT = process.argv[2];
const fresh = process.argv[3] === 'fresh';
if (fresh) {
  rmSync(ROOT, { recursive: true, force: true });
  let n = 0;
  for (let d = 0; d < 300; d++) {
    const dir = join(ROOT, `m${d % 30}`, `s${d}`);
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < 70 && n < 20000; f++, n++) writeFileSync(join(dir, `f${f}.ts`), `export const v${f} = ${n};\n`);
  }
  console.log(`built a fresh tree of ${n} files`);
}

const t0 = Date.now();
const errors = [];
const created = [];
const sub = await watcher.subscribe(ROOT, (err, evs) => {
  if (err) { errors.push(String(err).slice(0, 80)); return; }
  for (const e of evs) if (e.type === 'create') created.push(e.path.slice(ROOT.length + 1));
});
console.log(`subscribe resolved at +${Date.now() - t0}ms`);
await new Promise((r) => setTimeout(r, 500));
for (let i = 0; i < 5; i++) {
  writeFileSync(join(ROOT, `probe-${i}.ts`), 'export const p = 1;\n');
  await new Promise((r) => setTimeout(r, 250));
}
await new Promise((r) => setTimeout(r, 2500));
console.log(`creates seen by the callback : ${created.length}/${5} ${created.slice(0, 3).join(', ')}`);
console.log(`errors delivered to callback: ${errors.length ? errors.join(' | ') : 'none'}`);
await sub.unsubscribe();
console.log('unsubscribed without the process dying');
