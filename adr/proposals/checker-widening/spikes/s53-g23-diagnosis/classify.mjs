#!/usr/bin/env node
// Spike s53: exclusive cause cascade over the 4,045 G23 pairs (first rule that matches wins; rows sum to the pairs).
//   node classify.mjs <g23.jsonl> <nm.jsonl> <xs2.jsonl> <chain.jsonl> <marker-pairs.txt> <out.jsonl>
// Every input is a file this directory's other scripts wrote from graph.db / dist/ / s52's records.
import fs from 'node:fs';
const L = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const [g, nm, xs] = [L(process.argv[2]), L(process.argv[3]), L(process.argv[4])];
const chain = new Map(L(process.argv[5]).map((c) => [c.pair, c]));
const marker = new Set(fs.readFileSync(process.argv[6], 'utf8').split('\n').filter(Boolean));
const rows = []; const tally = new Map();
g.forEach((r, i) => {
  const x = xs[i]; const n = nm[i]; const c = chain.get(r.pair);
  const k = x.cls.slice(0, 3); const form = `${r.card_shape.replace('call written as ', '')} | ${r.root}${r.detail ? ' | ' + r.detail.slice(0, 40) : ''}`;
  let cause;
  if (n.bucket[0] === '3') {
    const global = n.relation === 'other file' && /\[same_file\]/.test(n.named[0]) && r.callee.kind === 'function';
    cause = global ? 'A1 scorer: compiler counts a global function declared in another script file; mast stored the same-file one'
      : 'A2 scorer: edge stored to the same method name on another row (interface/class/overload/repeated row)';
  } else if ((k === 'X1a' || k === 'X1b') && c !== undefined && marker.has(r.pair)) cause = 'B1 chain lost: callee class has a computed-name method (fields marker "[]")';
  else if (c !== undefined && c.startKinds === 'none' && c.res === 'static_method') cause = 'B2 chain lost: starts at a name with no symbol row (namespace of constants)';
  else if (c !== undefined && c.res === 'this_method' && c.steps.length >= 1 && !c.hasFirst && c.steps[0].called !== true) cause = 'B3 chain lost: this.<field>... , the field has no stored type';
  else if (c !== undefined && c.steps.some((s) => s.called) && !c.hasFirst) cause = 'B4 chain lost: first step is a call of a member with no stored type (function-typed property, e.g. Event)';
  else if (c !== undefined) cause = 'B5 chain lost: other (later step, inherited member, return type, ...)';
  else if (k === 'X1a' || k === 'X1b') cause = 'C0 record at the site, no chain, not stored';
  else if (k === 'X3') cause = 'D0 records of the name exist, none at the first site';
  else {
    const t = r.root + ' ' + r.detail;
    cause = /let\/var/.test(r.root) ? 'E1 extractor: receiver is a let/var'
      : /for-of/.test(r.root) ? 'E2 extractor: receiver is a for-of/for-in variable'
      : /element access|\[i\]/.test(t) ? 'E3 extractor: receiver is an element access'
      : /const, annotated|const of the file, annotated/.test(r.root) ? 'E4 extractor: receiver is an annotated constant'
      : /= this$|= this\b/.test(r.detail) ? 'E5 extractor: const that = this'
      : /top-level const of the file/.test(r.root) ? 'E6 extractor: receiver is a top-level const of the caller file'
      : /own (field|getter|constructor)/.test(r.root) ? 'E7 extractor: this.field.m(), field-kind ' + r.root
      : /\bas T\b|\(a|\(await|!$|\?\./.test(r.root) ? 'E8 extractor: receiver is a cast / non-null / optional expression'
      : /local const, un-annotated/.test(r.root) ? 'E9 extractor: un-annotated local const, ' + r.detail.slice(0, 30)
      : 'E10 extractor: other root ' + r.root;
  }
  rows.push({ pair: r.pair, cause, form });
  tally.set(cause, (tally.get(cause) ?? 0) + 1);
});
fs.writeFileSync(process.argv[7], rows.map((o) => JSON.stringify(o)).join('\n') + '\n');
let tot = 0; for (const [k, v] of [...tally].sort((a, b) => a[0].localeCompare(b[0]))) { console.log(String(v).padStart(5), k); tot += v; }
console.log(String(tot).padStart(5), 'total');
