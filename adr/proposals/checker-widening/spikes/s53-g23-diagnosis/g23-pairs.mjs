#!/usr/bin/env node
// Spike s53: extract G23 (tally.mjs's last rule, i.e. the records no earlier rule takes) from s52's records.
//   node g23-pairs.mjs <why-lacking-pairs.jsonl.gz> <out.jsonl>
// The rule list is imported by copying tally.mjs's predicates in order; the check at the end is that the count is 4,045.
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
const rs = gunzipSync(fs.readFileSync(process.argv[2])).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const has = (r, s) => r.links.some((l) => l.includes(s));
const flag = (r, s) => r.flags.some((f) => f.startsWith(s));
const rules = [
  (r) => r.context.startsWith('inside a class'),
  (r) => r.context.startsWith('in the initializer'),
  (r) => r.context !== '',
  (r) => /global of the ts lib \((set|clear)(Timeout|Interval)\)/.test(r.reason),
  (r) => /^(own|INHERITED) field un-annotated$/.test(r.root) && r.detail.startsWith('= call of a function'),
  (r) => r.root.startsWith('top-level const of the file') && !r.root.includes('reached') && r.detail.startsWith('= new X()'),
  (r) => r.card_shape.includes('f()') && r.root.startsWith('top-level const of the file') && r.detail.startsWith('= other.member'),
  (r) => flag(r, 'object type literal'),
  (r) => flag(r, 'union of types'),
  (r) => has(r, 'namespace import'),
  (r) => has(r, 'generic interface'),
  (r) => r.links.length > 0,
  (r) => r.reason.startsWith('un-annotated parameter of a callback'),
  (r) => r.reason.startsWith('call whose declared return type is its own type parameter'),
  (r) => r.reason.startsWith('conditional or binary'),
  (r) => r.reason.startsWith('type parameter with no constraint'),
  (r) => /^(global of the ts lib|lib type|member of an array)/.test(r.reason),
  (r) => /^(field with no annotation|getter with an inferred|accessor)/.test(r.reason),
  (r) => r.reason.startsWith('call whose callee has an INFERRED'),
  (r) => /destructur/.test(r.reason),
  (r) => r.reason.startsWith('member not found'),
  (r) => r.verdict === 'needs inference',
  (r) => r.verdict === 'declarations lead elsewhere',
];
const g = rs.filter((r) => !rules.some((f) => f(r)));
console.log(`records ${rs.length}, G23 ${g.length}, distinct pairs ${new Set(g.map((r) => r.pair)).size}`);
fs.writeFileSync(process.argv[3], g.map((r) => JSON.stringify(r)).join('\n') + '\n');
