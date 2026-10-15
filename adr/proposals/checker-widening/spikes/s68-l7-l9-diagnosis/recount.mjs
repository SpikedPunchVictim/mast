#!/usr/bin/env node
// s68: re-count s52's exclusive groups against the CURRENT lacks of a scorecard.
//   node --max-old-space-size=8000 recount.mjs <s52 why-lacking-pairs.jsonl.gz> <vscode card json> <out dir>
// Writes <out dir>/cur-pairs.jsonl (s52 records whose pair still lacks, with their s52 group) and
// <out dir>/new-lacks.txt (current lacks that have no s52 record). Prints per-group still-lacking counts.
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
const [, , recPath, cardPath, outDir] = process.argv;
const rs = gunzipSync(fs.readFileSync(recPath)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
const lacks = card.items['edge: POTENTIAL_CALL'].lacks;
const cur = new Set(lacks);
const has = (r, s) => r.links.some((l) => l.includes(s));
const flag = (r, s) => r.flags.some((f) => f.startsWith(s));
const rules = [
  ['G01', (r) => r.context.startsWith('inside a class')],
  ['G02', (r) => r.context.startsWith('in the initializer')],
  ['G03', (r) => r.context !== '']  ,
  ['G04', (r) => /global of the ts lib \((set|clear)(Timeout|Interval)\)/.test(r.reason)],
  ['G05', (r) => /^(own|INHERITED) field un-annotated$/.test(r.root) && r.detail.startsWith('= call of a function')],
  ['G06', (r) => r.root.startsWith('top-level const of the file') && !r.root.includes('reached') && r.detail.startsWith('= new X()')],
  ['G06b', (r) => r.card_shape.includes('f()') && r.root.startsWith('top-level const of the file') && r.detail.startsWith('= other.member')],
  ['G07', (r) => flag(r, 'object type literal')],
  ['G08', (r) => flag(r, 'union of types')],
  ['G09', (r) => has(r, 'namespace import')],
  ['G10', (r) => has(r, 'generic interface')],
  ['G11', (r) => r.links.length > 0],
  ['G12', (r) => r.reason.startsWith('un-annotated parameter of a callback')],
  ['G13', (r) => r.reason.startsWith('call whose declared return type is its own type parameter')],
  ['G14', (r) => r.reason.startsWith('conditional or binary')],
  ['G15', (r) => r.reason.startsWith('type parameter with no constraint')],
  ['G16', (r) => /^(global of the ts lib|lib type|member of an array)/.test(r.reason)],
  ['G17', (r) => /^(field with no annotation|getter with an inferred|accessor)/.test(r.reason)],
  ['G18', (r) => r.reason.startsWith('call whose callee has an INFERRED')],
  ['G19', (r) => /destructur/.test(r.reason)],
  ['G20', (r) => r.reason.startsWith('member not found')],
  ['G21', (r) => r.verdict === 'needs inference'],
  ['G22', (r) => r.verdict === 'declarations lead elsewhere'],
  ['G23', () => true],
];
const tot = new Map(), still = new Map(); const keep = [];
for (const r of rs) {
  const g = rules.find(([, f]) => f(r))[0];
  r.group = g; tot.set(g, (tot.get(g) ?? 0) + 1);
  if (cur.has(r.pair)) { still.set(g, (still.get(g) ?? 0) + 1); keep.push(r); }
}
console.log(`s52 records ${rs.length}; current lacks ${lacks.length} (distinct ${cur.size}); s52 records still lacking ${keep.length}`);
const known = new Set(rs.map((r) => r.pair));
const fresh = lacks.filter((p) => !known.has(p));
console.log(`current lacks with no s52 record: ${fresh.length}`);
for (const [g] of rules) console.log(g.padEnd(5), String(tot.get(g) ?? 0).padStart(6), String(still.get(g) ?? 0).padStart(6));
fs.writeFileSync(`${outDir}/cur-pairs.jsonl`, keep.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(`${outDir}/new-lacks.txt`, fresh.join('\n') + '\n');
