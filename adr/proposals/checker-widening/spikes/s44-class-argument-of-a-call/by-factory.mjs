// node by-factory.mjs <why-lacking-pairs.jsonl.gz> <card.json> <factory>: the records still lacking in the card whose factory is the one given, grouped.
import fs from 'node:fs'; import { gunzipSync } from 'node:zlib';
const [pairs, card, factory] = process.argv.slice(2);
const lacks = new Set(JSON.parse(fs.readFileSync(card, 'utf8')).items['edge: POTENTIAL_CALL'].lacks);
const m = new Map(); const ex = [];
for (const l of gunzipSync(fs.readFileSync(pairs)).toString().split('\n')) { if (!l) continue; const r = JSON.parse(l); if (!lacks.has(r.pair) || r.factory !== factory) continue;
  const k = `${r.verdict} | ${r.root} | ${r.detail.slice(0, 70)} | ${r.reason.slice(0, 70)} | -> ${r.pair.split(' > ')[1].split(':').pop()}`; m.set(k, (m.get(k) ?? 0) + 1); if (ex.length < 4) ex.push(r); }
for (const [a, b] of [...m].sort((x, y) => y[1] - x[1]).slice(0, 14)) console.log(String(b).padStart(5), a);
for (const r of ex) console.log(JSON.stringify({ at: r.at, text: r.text.slice(0, 90), context: r.context.slice(0, 160), links: r.links }));
