#!/usr/bin/env node
// Spike s57: the lacks -> agree pairs that are not in s52's G05, with the s52 record where there is one.
//   node outside-g05.mjs <why-lacking-pairs.jsonl.gz> <before.json> <after.json>
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
const [pf, bf, af] = process.argv.slice(2);
const recs = new Map();
for (const l of gunzipSync(fs.readFileSync(pf)).toString().split('\n').filter(Boolean)) { const r = JSON.parse(l); recs.set(r.pair, r); }
const load = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).items['edge: POTENTIAL_CALL'];
const A = new Set(load(bf).lacks), B = new Set(load(af).agree);
const moved = [...B].filter((p) => A.has(p));
const g05 = (r) => r !== undefined && /^(own|INHERITED) field un-annotated$/.test(r.root) && r.detail.startsWith('= call of a function');
const out = moved.filter((p) => !g05(recs.get(p)));
console.log(`moved ${moved.length}, outside G05 ${out.length}`);
const tally = {};
for (const p of out) { const r = recs.get(p); const k = r ? `${r.root} | ${r.detail.slice(0, 40)} | ${r.context}` : '(no s52 record)'; tally[k] = (tally[k] ?? 0) + 1; }
console.log(tally);
