#!/usr/bin/env node
// Spike s66: the shapes of the s52 group G07 (first-rule-wins, as s52/tally.mjs groups them) and which of its
// pairs the L4 change recovered.
//   node g07-shapes.mjs <why-lacking-pairs.jsonl.gz> <corpus-root> <recovered.json>
// recovered.json: {"rec":[pair,...]} -- the pairs that moved lacks -> agree between two scorecard runs.
// The shape of a record is read from the source line of the call: the declaration of the first name of the
// call's text, searched backwards up to 80 lines. A heuristic over text, not the compiler's answer.
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
const [pairsFile, root, recoveredFile] = process.argv.slice(2);
const rs = gunzipSync(fs.readFileSync(pairsFile)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const flag = (r, s) => r.flags.some((f) => f.startsWith(s));
const isG07 = (r) => !r.context.startsWith('inside a class') && r.context === '' && !/global of the ts lib \((set|clear)(Timeout|Interval)\)/.test(r.reason) && flag(r, 'object type literal');
const g07 = rs.filter(isG07);
const recovered = new Set(JSON.parse(fs.readFileSync(recoveredFile, 'utf8')).rec);
const kindOf = (r) => {
  const at = r.at.lastIndexOf(':');
  const file = r.at.slice(0, at);
  const line = Number(r.at.slice(at + 1));
  const first = r.text.match(/^[\w$]+/)?.[0] ?? '';
  if (first === '') return 'receiver starts at a cast or call';
  if (first === 'this') return 'this.<field>...';
  let src;
  try { src = fs.readFileSync(`${root}/${file}`, 'utf8').split('\n'); } catch { return 'source not found'; }
  const esc = first.replace(/\$/g, '\\$');
  for (let i = line - 1; i >= Math.max(0, line - 80); i--) {
    const m = src[i]?.match(new RegExp(`(?:\\b|\\()${esc}\\??\\s*:\\s*(\\{|[A-Za-z_][\\w.<]*)`));
    if (m) return m[1] === '{' ? 'name annotated with a literal written here' : 'name annotated with a named type';
    if (new RegExp(`\\b(?:const|let|var)\\s+${esc}\\b`).test(src[i] ?? '')) return 'local declared by an initializer or pattern';
  }
  return 'not found within 80 lines';
};
const tally = new Map();
for (const r of g07) {
  const k = kindOf(r);
  const t = tally.get(k) ?? { records: 0, pairs: new Set(), recovered: new Set() };
  t.records++;
  t.pairs.add(r.pair);
  if (recovered.has(r.pair)) t.recovered.add(r.pair);
  tally.set(k, t);
}
console.log(`G07 records: ${g07.length}  distinct pairs: ${new Set(g07.map((r) => r.pair)).size}  recovered pairs among them: ${new Set(g07.filter((r) => recovered.has(r.pair)).map((r) => r.pair)).size}`);
for (const [k, t] of [...tally].sort((a, b) => b[1].pairs.size - a[1].pairs.size)) console.log(String(t.pairs.size).padStart(6), String(t.recovered.size).padStart(5), k);
console.log('(columns: distinct pairs, of them recovered, shape of the call text\'s first name)');
