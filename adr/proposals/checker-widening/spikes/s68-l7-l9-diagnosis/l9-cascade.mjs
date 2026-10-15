#!/usr/bin/env node
// s68: s53's cause cascade (classify.mjs) re-expressed WITHOUT the graph.db, over the still-lacking G23 pairs (l9-split.mjs output).
// Rows that s53 derived from the db (B2..B5 store-side chain loss) are approximated syntactically from the extractor's chain record:
//   B2~ chain starting at a name declared as a `namespace` somewhere in the source; B4~ first step is a called member; B3~ this-rooted chain;
//   B5a~ chain with an awaited step; B5~ other chain.  The E rows are s53's, from s52's `root`/`detail` text.
//   node l9-cascade.mjs <g23s.jsonl> <namespaces.txt> <out.jsonl>
import fs from 'node:fs';
const rs = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const ns = new Set(fs.readFileSync(process.argv[3], 'utf8').split('\n').filter(Boolean));
const out = []; const tally = new Map();
for (const r of rs) {
  let c;
  const t = r.root + ' ' + r.detail;
  if (r.cardSame !== 'none') c = 'A  near miss: the caller already has an edge of this bare method name (' + (r.cardSame.includes('WRONG') ? 'wrong' : 'agree') + ')';
  else if (r.x === 'X1' && r.steps >= 1) {
    if (r.res === 'static_method' && ns.has(r.start)) c = 'B2~ chain starts at a namespace of constants';
    else if (r.firstCalled) c = 'B4~ chain whose first step is a call of a member';
    else if (r.res === 'this_method') c = r.awaited ? 'B3a~ this.<field>... chain with an awaited step' : 'B3~ this.<field>... chain';
    else if (r.awaited) c = 'B5a~ chain with an awaited step';
    else c = 'B5~ other chain (' + r.res + ')';
  } else if (r.x === 'X1') c = 'C0 record at the site, no chain, not stored (' + r.res + ')';
  else if (r.x === 'X3') c = 'D0 records of the name exist, none at the first site';
  else {
    c = /let\/var/.test(r.root) ? 'E1 receiver is a let/var'
      : /for-of/.test(r.root) ? 'E2 receiver is a for-of/for-in variable'
      : /element access|\[i\]/.test(t) ? 'E3 receiver is an element access'
      : /const, annotated|const of the file, annotated/.test(r.root) ? 'E4 receiver is an annotated constant'
      : /= this$|= this\b/.test(r.detail) ? 'E5 const that = this'
      : /top-level const of the file/.test(r.root) ? 'E6 top-level const of the caller file'
      : /own (field|getter|constructor)/.test(r.root) ? 'E7 this.field.m()'
      : /\bas T\b|\(a|\(await|!$|\?\./.test(r.root) ? 'E8 cast / non-null / optional'
      : /local const, un-annotated/.test(r.root) ? 'E9 un-annotated local const'
      : 'E10 other root';
  }
  out.push({ ...r, cause: c });
  tally.set(c, (tally.get(c) ?? 0) + 1);
}
fs.writeFileSync(process.argv[4], out.map((o) => JSON.stringify(o)).join('\n') + '\n');
let tot = 0; for (const [k, v] of [...tally].sort((a, b) => a[0].localeCompare(b[0]))) { console.log(String(v).padStart(5), k); tot += v; } console.log(String(tot).padStart(5), 'total');
