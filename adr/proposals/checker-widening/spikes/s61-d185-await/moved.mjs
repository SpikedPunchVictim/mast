#!/usr/bin/env node
// Spike s61: which POTENTIAL_CALL pairs change bucket between two scorecards.
//   node moved.mjs <before.json> <after.json>
import fs from 'node:fs';
const [beforeFile, afterFile] = process.argv.slice(2);
const load = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).items['edge: POTENTIAL_CALL'];
const A = load(beforeFile), B = load(afterFile);
const kinds = ['agree', 'wrong', 'lacks', 'extra', 'unjudged'];
const where = (card) => {
  const m = new Map();
  for (const k of kinds) for (const p of card[k] ?? []) m.set(p, k);
  return m;
};
const a = where(A), b = where(B);
const moves = {};
const moved = [];
for (const p of new Set([...a.keys(), ...b.keys()])) {
  const from = a.get(p) ?? 'absent', to = b.get(p) ?? 'absent';
  if (from === to) continue;
  moves[`${from} -> ${to}`] = (moves[`${from} -> ${to}`] ?? 0) + 1;
  moved.push(`${from} -> ${to}  ${p}`);
}
console.log('pairs per bucket, before:', Object.fromEntries(kinds.map((k) => [k, (A[k] ?? []).length])));
console.log('pairs per bucket, after: ', Object.fromEntries(kinds.map((k) => [k, (B[k] ?? []).length])));
console.log('pairs that changed bucket:', moved.length, moves);
for (const line of moved.slice(0, 60)) console.log(line);
