#!/usr/bin/env node
// Spike s57: where the 891 G05 pairs of s52 stand in two scorecards.
//   node g05-moved.mjs <why-lacking-pairs.jsonl.gz> <before.json> <after.json>
// G05 is s52 tally.mjs's rule, applied after the four rules that come before it (G01-G04: first match wins).
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
const [pairsFile, beforeFile, afterFile] = process.argv.slice(2);
const rs = gunzipSync(fs.readFileSync(pairsFile)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const earlier = [
  (r) => r.context.startsWith('inside a class'),
  (r) => r.context.startsWith('in the initializer'),
  (r) => r.context !== '',
  (r) => /global of the ts lib \((set|clear)(Timeout|Interval)\)/.test(r.reason),
];
const isG05 = (r) => /^(own|INHERITED) field un-annotated$/.test(r.root) && r.detail.startsWith('= call of a function');
const g05 = rs.filter((r) => !earlier.some((f) => f(r)) && isG05(r));
const pairs = [...new Set(g05.map((r) => r.pair))];
console.log(`G05 records ${g05.length}, distinct pairs ${pairs.length}`);

const load = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).items['edge: POTENTIAL_CALL'];
const A = load(beforeFile), B = load(afterFile);
const sets = new Map();
const has = (card, k, p) => {
  let m = sets.get(card);
  if (!m) sets.set(card, (m = {}));
  return (m[k] ??= new Set(card[k] ?? [])).has(p);
};
const kinds = ['agree', 'wrong', 'lacks', 'extra', 'unjudged'];
const st = (card, p) => kinds.find((k) => has(card, k, p)) ?? 'absent';
const moves = {};
for (const p of pairs) { const k = `${st(A, p)} -> ${st(B, p)}`; moves[k] = (moves[k] ?? 0) + 1; }
console.log('G05 pairs, before -> after:', moves);
const callee = (p) => p.split(' > ')[1];
const byCallee = {};
for (const p of pairs) if (st(B, p) === 'agree' && st(A, p) === 'lacks') byCallee[callee(p)] = (byCallee[callee(p)] ?? 0) + 1;
console.log('moved to agree, by callee:', Object.entries(byCallee).sort((a, b) => b[1] - a[1]).slice(0, 8));
const left = {};
for (const p of pairs) if (st(B, p) === 'lacks') left[callee(p)] = (left[callee(p)] ?? 0) + 1;
console.log('still lacking, by callee:', Object.entries(left).sort((a, b) => b[1] - a[1]).slice(0, 8));
const all = {};
for (const k of kinds) for (const p of new Set(B[k] ?? [])) if (st(A, p) !== k) { const kk = `${st(A, p)} -> ${k}`; all[kk] = (all[kk] ?? 0) + 1; }
console.log('all moves between buckets, whole card:', all);
const newWrong = [...new Set(B.wrong ?? [])].filter((p) => !has(A, 'wrong', p));
console.log('newly wrong:', newWrong.length, newWrong);
const lost = [...new Set(A.agree ?? [])].filter((p) => !has(B, 'agree', p));
console.log('agree lost:', lost.length, lost.slice(0, 10));
const movedAll = [...new Set(B.agree ?? [])].filter((p) => has(A, 'lacks', p));
console.log('lacks -> agree, whole card:', movedAll.length, ' of them not in G05:', movedAll.filter((p) => !pairs.includes(p)).length);
