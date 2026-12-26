#!/usr/bin/env node
/**
 * Stage 1 of ADR 023: are the replay burst and the dropped-event errors a function of the
 * tree's AGE?
 *
 *   node aged.mjs <age seconds> <files>
 *
 * Builds a tree, waits `age` seconds, subscribes once, and counts the creates and the errors
 * the callback is handed over four seconds. One age per process, so nothing a previous
 * subscription in the same process did can suppress the effect. Measured 2026-10-17: 769
 * creates and 9 errors at age 0, none at 30 seconds.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import watcher from '@parcel/watcher';

const age = Number(process.argv[2]);
const FILES = Number(process.argv[3] ?? 20000);
const ROOT = `/tmp/aged-${String(age)}`;

let n = 0;
for (let d = 0; d < 300; d++) {
  const dir = join(ROOT, `m${d % 30}`, `s${d}`);
  mkdirSync(dir, { recursive: true });
  for (let f = 0; f < 70 && n < FILES; f++, n++) writeFileSync(join(dir, `f${f}.ts`), `export const v${f} = ${n};\n`);
}
const builtAt = Date.now();
if (age > 0) await new Promise((r) => setTimeout(r, age * 1000));

let creates = 0;
const errors = [];
const t0 = Date.now();
const sub = await watcher.subscribe(ROOT, (err, evs) => {
  if (err) { errors.push(String(err).slice(0, 50)); return; }
  for (const e of evs) if (e.type === 'create') creates++;
});
const resolvedMs = Date.now() - t0;
await new Promise((r) => setTimeout(r, 4000));
await sub.unsubscribe();
console.log(JSON.stringify({
  age_s: Math.round((Date.now() - builtAt - 4000) / 1000),
  files: n, subscribe_resolved_ms: resolvedMs, creates_seen: creates, dropped_event_errors: errors.length,
}));
