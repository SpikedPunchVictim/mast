#!/usr/bin/env node
// s68: final sub-cause table for the still-lacking G23 pairs (L9). Joins l9-cascade.mjs (cause) with site-shape.mjs (receiver shape read
// from source) and names, for each pair, the first of these rules that matches. A label ending [P] was reproduced on probe-l9 (the plain
// form has no edge and its control has); [D] = the same form is a documented limit in MAST_SPEC.md; [U] = no probe, no documented limit.
//   node l9-explain.mjs <g23c.jsonl> <g23-shape.jsonl> <out.jsonl>
import fs from 'node:fs';
const L = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const c = L(process.argv[2]); const sh = new Map(L(process.argv[3]).map((o) => [o.pair, o]));
const rules = [
  ['A1/A2 near miss: caller already has an edge of this bare name (agree 178, wrong 12) [U: a scoring-identity question, not probed]', (r) => r.cause.startsWith('A ')],
  ['NS-T  receiver annotated with a qualified type `ns.T` (param, field, ctor property) [P n1 N2 N3 n4; D "annotation ns.T"]', (r) => /namespace import, then a member/.test(r.detail)],
  ['NS-H  chain whose head is a namespace import (`ns.Class.s()`, `ns.obj.m()`, `ns.Class.inst.m()`), and `new ns.X()` [P c4 n5; D namespace imports]', (r, s) => s.rd === 'import * as ns' || /root: namespace import|namespace import of a module/.test(r.detail + ' ' + r.root) || (s.init === 'new' && /new X/.test(r.detail) && /\bnew\s+[\w$]+\.[\w$]+/.test(r.text + (s.initText ?? '')))],
  ['NSC   chain starting at a namespace of constants `Ns.flag.m()` [P n6; D "through a namespace"]', (r) => r.cause.startsWith('B2~')],
  ['THIS  `const that = this` read inside a function with its own `this` (object-literal method, getter, function expression/declaration) [P use2.ts t4 t5 t6 t8 t9; E5 and its chain variants]', (r, s) => r.cause.startsWith('E5') || (s.init === 'this' && s.rd === 'const un-annotated')],
  ['CAST  const initialised with `e as Class` (also `(await e) as C`, `as C | undefined`) [P c1 c2 c3; D "a cast"]', (r, s) => (s.init ?? '').startsWith('as')],
  ['ELEM  receiver is (or chains from) an element of an array: `a[i].m()`, `const x = a[i]; x.p.m()` [P c10 c12; D element access]', (r) => r.cause.startsWith('E3') || /\[i\]|a\[i\]/.test(r.root), ],
  ['ELEM2 const initialised with an element access, then used (any chain) [P c10 c12]', (r, s) => s.init === 'elem'],
  ['FOROF receiver is a for-of/for-in variable, bare or with a chain [P c11; D omission from list of receiver forms]', (r, s) => r.cause.startsWith('E2') || s.rd === 'for-of var' || s.rd === 'for-in var'],
  ['LETVAR receiver is a let/var (annotated or not), bare or with a chain [D "No edge is stored through a let or a var"; probe k in s53]', (r, s) => r.cause.startsWith('E1') || /^let\/var/.test(s.rd ?? '') || /^destructured let/.test(s.rd ?? '')],
  ['ANNOTCONST receiver is a const with an annotation, bare or with a chain [D "through a constant that is annotated"]', (r, s) => r.cause.startsWith('E4') || /^const annotated/.test(s.rd ?? '')],
  ['CASTRCV receiver written with a cast / non-null / optional chain `(a as T).m()`, `a!.m()`, `a?.b.m()` [mixed: s53 k_bang and k_param_union have edges]', (r) => r.cause.startsWith('E8')],
  ['B4~   chain whose first step is a call of a member (Event-typed property, or any member call) [P e1; s53 B4]', (r) => r.cause.startsWith('B4~')],
  ['C0    record at the site, no chain, not stored: top-level const of the caller file used from a function [P s53 probe m; D top-level const]', (r) => r.cause.startsWith('C0')],
  ['B3~   this.<field>... chain with a record written but no stored type for a step (s53 B3: call-initialised field, qualified annotation) [P s53 probe n; partly NS-T above]', (r) => r.cause.startsWith('B3')],
  ['B5~   other chain lost in the store [U: s53 B5-b, no single cause]', (r) => r.cause.startsWith('B5')],
  ['D0    records of the name exist in the caller, none at the first site [U]', (r) => r.cause.startsWith('D0')],
  ['CONSTCALL const initialised by a call/prop/ident, no annotation (E9 residue: `const f = this.svc.createInstance(C, ..)`, `const x = a.b`) [U: the plain forms have edges (probe c5 c6 c7, C8, C9)]', (r) => r.cause.startsWith('E9')],
  ['E10-U residual E10 (parameter default, super, destructured, head not found, anything else) [U]', (r) => r.cause.startsWith('E10')],
  ['OTHER', () => true],
];
const tally = new Map(); const out = [];
for (const r of c) { const s = sh.get(r.pair) ?? {}; const rule = rules.find(([, f]) => f(r, s)); tally.set(rule[0], (tally.get(rule[0]) ?? 0) + 1); out.push({ ...r, label: rule[0] }); }
let tot = 0; for (const [, f] of rules) {} for (const [k] of rules) { const v = tally.get(k) ?? 0; tot += v; console.log(String(v).padStart(5), k); } console.log(String(tot).padStart(5), 'total');
fs.writeFileSync(process.argv[4], out.map((o) => JSON.stringify(o)).join('\n') + '\n');
