#!/usr/bin/env node
// Spike s52: counts the per-pair records of why-lacking.mjs (s20) in the groups of s39 (V1-V6) and in
// mutually exclusive groups (first rule that matches wins), so the groups add up to the card's lacks.
//   node tally.mjs <why-lacking-pairs.jsonl[.gz]>
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
const raw = fs.readFileSync(process.argv[2]);
const text = process.argv[2].endsWith('.gz') ? gunzipSync(raw).toString() : raw.toString();
const rs = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
const callee = (r) => r.pair.split(' > ')[1];
const meth = (r) => callee(r).split(':').pop().split('.').pop();
const has = (r, s) => r.links.some((l) => l.includes(s));
const flag = (r, s) => r.flags.some((f) => f.startsWith(s));
console.log(`records: ${rs.length}  (distinct pairs: ${new Set(rs.map((r) => r.pair)).size})\n`);

console.log('== s39 groups, as s39 counted them (overlapping)');
const ov = (label, f) => console.log(String(rs.filter(f).length).padStart(7), label);
ov('V1a receiver set from this._register(…) [factory, needs inference]', (r) => r.factory === 'this._register');
ov('V1b receiver set from a call written ….add(…) [factory]', (r) => r.factory !== null && /\.add$/.test(r.factory));
ov('V1c  needs inference: call whose declared return type is its own type parameter (any receiver)', (r) => r.reason.startsWith('call whose declared return type is its own type parameter'));
ov('V2  inside a class that is not top-level', (r) => r.context.startsWith('inside a class'));
ov('V3  in the initializer of a top-level constant that is not a function', (r) => r.context.startsWith('in the initializer'));
ov('V4a a link of the declared walk is a namespace import', (r) => r.links.some((l) => l.includes('namespace import')));
ov('V4b  ... of those, context nowhere special', (r) => r.context === '' && r.links.some((l) => l.includes('namespace import')));
ov('V6  rule_seems_to_apply', (r) => r.rule_seems_to_apply);
ov('V6a   of those: link through a namespace import', (r) => r.rule_seems_to_apply && has(r, 'namespace import'));
ov('V6b   of those: top-level const `= new X()` root', (r) => r.rule_seems_to_apply && !has(r, 'namespace import') && r.root.startsWith('top-level const') && r.detail.startsWith('= new X()'));
ov('V6c   of those: call of a function declared in the file', (r) => r.rule_seems_to_apply && !has(r, 'namespace import') && r.root === 'function declared in the file');
ov('V6d   of those: other', (r) => r.rule_seems_to_apply && !has(r, 'namespace import') && !(r.root.startsWith('top-level const') && r.detail.startsWith('= new X()')) && r.root !== 'function declared in the file');

console.log('\n== exclusive groups (first rule that matches wins; they sum to the records)');
const rules = [
  ['G01 caller inside a class that is not top-level [probe t8: no edge]', (r) => r.context.startsWith('inside a class')],
  ['G02 call is in the initializer of a top-level non-function constant, createDecorator<I>(..) and kin [probe decor.ts: no edge]', (r) => r.context.startsWith('in the initializer')],
  ['G03 other where-the-call-sits parse cases (prefix-op generics, typeof import(), extends clause, decorator)', (r) => r.context !== ''],
  ['G04 setTimeout/clearTimeout/setInterval/clearInterval (compiler picks a .d.ts typings declaration) [not probed]', (r) => /global of the ts lib \((set|clear)(Timeout|Interval)\)/.test(r.reason)],
  ['G05 this.field set from a call of a FUNCTION (field has no annotation) [probe use2.ts H2: no edge, generic or not]', (r) => /^(own|INHERITED) field un-annotated$/.test(r.root) && r.detail.startsWith('= call of a function')],
  ['G06 top-level const of the CALLER file set by `new X()`, used from a function [probe use3.ts v5: no edge]', (r) => r.root.startsWith('top-level const of the file') && !r.root.includes('reached') && r.detail.startsWith('= new X()')],
  ['G06b f() where f is a top-level const set to another module\'s member, `const $ = dom.$` [probe use4.ts: see findings]', (r) => r.card_shape.includes('f()') && r.root.startsWith('top-level const of the file') && r.detail.startsWith('= other.member')],
  ['G07 receiver walk passes through an object type literal (`{a: T}`) [probe use3.ts v3, use2.ts u3: no edge]', (r) => flag(r, 'object type literal')],
  ['G08 receiver is a union (every member tried) [probe: param typed by union alias HAS edges; union behind a property has none]', (r) => flag(r, 'union of types')],
  ['G09 declared walk goes through `extends ns.X` (namespace import) [probe use.ts t7: no edge]', (r) => has(r, 'namespace import')],
  ['G10 declared walk goes through an interface extending a generic interface [not probed apart from G05]', (r) => has(r, 'generic interface')],
  ['G11 declared walk goes through another extends link (class/interface, relative import or same file) [not probed]', (r) => r.links.length > 0],
  ['G12 needs inference: un-annotated parameter of a callback (contextual type)', (r) => r.reason.startsWith('un-annotated parameter of a callback')],
  ['G13 needs inference: call whose declared return type is its own type parameter', (r) => r.reason.startsWith('call whose declared return type is its own type parameter')],
  ['G14 needs inference: conditional or binary expression (a ?? b, c ? a : b)', (r) => r.reason.startsWith('conditional or binary')],
  ['G15 needs inference: type parameter with no constraint', (r) => r.reason.startsWith('type parameter with no constraint')],
  ['G16 needs inference: lib globals/types (Map, Set, array lib method)', (r) => /^(global of the ts lib|lib type|member of an array)/.test(r.reason)],
  ['G17 needs inference: field/getter/accessor with no annotation (assigned elsewhere or inferred)', (r) => /^(field with no annotation|getter with an inferred|accessor)/.test(r.reason)],
  ['G18 needs inference: callee with an inferred return type', (r) => r.reason.startsWith('call whose callee has an INFERRED')],
  ['G19 needs inference: destructuring', (r) => /destructur/.test(r.reason)],
  ['G20 needs inference: member not found on the declared type', (r) => r.reason.startsWith('member not found')],
  ['G21 needs inference: any other', (r) => r.verdict === 'needs inference'],
  ['G22 declarations lead elsewhere (compiler narrowed, inferred or overloaded)', (r) => r.verdict === 'declarations lead elsewhere'],
  ['G23 declared (incl. plus a generic step), nowhere special: the walk ends on the compiler\'s target, cause not found', (r) => true],
];
const groups = new Map(rules.map(([n]) => [n, []]));
for (const r of rs) for (const [n, f] of rules) if (f(r)) { groups.get(n).push(r); break; }
let tot = 0;
for (const [n, g] of groups) { tot += g.length; console.log(String(g.length).padStart(7), n); }
console.log(String(tot).padStart(7), 'total');

const G = (id) => [...groups].find(([n]) => n.startsWith(id + ' '))[1];
const top = (g, f, k = 12) => { const m = new Map(); for (const r of g) { const x = f(r); m.set(x, (m.get(x) ?? 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]).slice(0, k); };
const show = (title, g, f, k) => { console.log(`\n-- ${title}`); for (const [x, n] of top(g, f, k)) console.log(String(n).padStart(6), x); };
const g20 = G('G23');
show('G23 by how the call is written | what the receiver is', g20, (r) => `${r.card_shape.replace('call written as ', '')} | ${r.root}`, 20);
show('G23 by callee name', g20, meth, 15);
show('G23 by callee', g20, callee, 12);
show('G05 by callee', G('G05'), callee, 6);
show('G06 by callee', G('G06'), callee, 5);
show('G06b by callee', G('G06b'), callee, 3);
show('G07 by callee', G('G07'), callee, 6);
show('G04 by callee', G('G04'), callee, 4);
show('G11 by callee', G('G11'), callee, 6);
show('G11 by links', G('G11'), (r) => r.links.join(' -> ').slice(0, 90), 6);
show('G23 by reason', g20, (r) => `${r.verdict} | ${r.reason}`, 8);
show('G08 by callee', G('G08'), callee, 12);
show('G08 by how the call is written | root', G('G08'), (r) => `${r.card_shape.replace('call written as ', '')} | ${r.root}`, 8);
show('G02 by callee', G('G02'), callee, 5);
show('G10 by callee', G('G10'), callee, 8);
show('G09 by callee', G('G09'), callee, 8);
show('G12 by shape | root', G('G12'), (r) => `${r.card_shape.replace('call written as ', '')} | ${r.root}`, 8);
show('G13 by factory', G('G13'), (r) => r.factory ?? '(none)', 12);
show('G14 by shape | root', G('G14'), (r) => `${r.card_shape.replace('call written as ', '')} | ${r.root}`, 6);
show('G17 by reason', G('G17'), (r) => r.reason, 5);
show('G01 by shape', G('G01'), (r) => r.card_shape, 6);
