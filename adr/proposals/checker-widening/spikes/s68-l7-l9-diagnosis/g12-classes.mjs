#!/usr/bin/env node
// s68: assign each G12 pair a "how the type would have to be found" class from callback-classify + outer-decls output.
//   node g12-classes.mjs <g12.jsonl> <outer-decls.json> <out.jsonl>
import fs from 'node:fs';
const recs = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const od = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const LIBARR = new Set(['map','forEach','filter','find','flatMap','some','every','reduce','sort','findIndex','findLast','reduceRight','toSorted','sortBy']);
const out = [];
for (const o of recs) {
  let c;
  if (o.kind !== 'ok') c = 'Z unresolved site (' + o.kind + ')';
  else if (o.declKind === 'variable') c = 'V receiver is a local variable with no annotation (initializer, not a callback parameter itself)';
  else if (o.annotated) c = 'Y parameter annotated';
  else if (o.outerForm === 'object-literal') c = 'O callback is a property/method of an object literal argument (type from the parameter type of the function it is passed to)';
  else if (o.outerForm === 'new X(cb)') { const d = od[o.outerName]; c = d && d.concrete > 0 && !d.generic ? 'N new X(cb), constructor declares a concrete callback parameter type' : 'N2 new X(cb), generic or not found'; }
  else if (o.outerForm === 'a.m(cb)' || o.outerForm === 'f(cb)') {
    const d = od[o.outerName]; const lib = LIBARR.has(o.outerName) || o.outerName === 'then' || o.outerName === 'catch';
    if (lib && (!d || d.decls === 0 || d.generic > 0 || true)) c = (o.outerName === 'then' ? 'P Promise.then (value type of the awaited receiver)' : 'A array-style method map/forEach/filter/find... (element type of the receiver; lib generic)');
    else if (!d || d.decls === 0) c = 'U outer callee declaration not found in the source (lib or external)';
    else if (d.forms.includes('Event property') && d.generic === 0) c = 'E Event<X> property listener (type argument of an Event-typed property)';
    else if (d.generic === 0 && d.concrete > 0) c = 'D outer callee declares a concrete callback parameter type (' + (o.outerForm === 'f(cb)' ? 'function' : 'method') + ')';
    else if (d.generic > 0 && d.concrete > 0) c = 'M declarations of that name: some generic some concrete';
    else if (d.generic > 0) c = 'G outer callee declares a callback parameter type that is a type parameter (needs inference from other arguments / receiver)';
    else c = 'U2 declarations found but no function-typed parameter';
  } else c = 'X other (' + o.outerForm + ')';
  out.push({ ...o, cls: c });
}
fs.writeFileSync(process.argv[4], out.map((o) => JSON.stringify(o)).join('\n') + '\n');
const m = new Map(); for (const o of out) m.set(o.cls, (m.get(o.cls) ?? 0) + 1);
let t = 0; for (const [k, v] of [...m].sort((a, b) => a[0].localeCompare(b[0]))) { console.log(String(v).padStart(6), k); t += v; } console.log(String(t).padStart(6), 'total');
