// node still-lacking-tally.mjs <why-lacking-pairs.jsonl.gz> <card.json>: the records still lacking in the card, by factory and by receiver root.
import fs from 'node:fs'; import { gunzipSync } from 'node:zlib';
const [pairs, card] = process.argv.slice(2);
const lacks = new Set(JSON.parse(fs.readFileSync(card, 'utf8')).items['edge: POTENTIAL_CALL'].lacks);
const by = { factory: new Map(), root: new Map() }; let n = 0;
for (const l of gunzipSync(fs.readFileSync(pairs)).toString().split('\n')) { if (!l) continue; const r = JSON.parse(l); if (!lacks.has(r.pair)) continue; n++;
  for (const k of ['factory', 'root']) by[k].set(r[k] ?? '(none)', (by[k].get(r[k] ?? '(none)') ?? 0) + 1); }
console.log('records still lacking in the card:', n, 'of card lacks', lacks.size);
for (const k of ['factory', 'root']) { console.log(`\nby ${k}`); for (const [a, b] of [...by[k]].sort((x, y) => y[1] - x[1]).slice(0, 22)) console.log(String(b).padStart(6), a); }
