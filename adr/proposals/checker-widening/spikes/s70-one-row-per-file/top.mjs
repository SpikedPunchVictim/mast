// top-level pairs of a card, and how other callers moved. usage: top.mjs <before> <after>
import { readFileSync } from 'node:fs'; import { gunzipSync } from 'node:zlib';
const [b, a] = process.argv.slice(2).map((p) => JSON.parse(gunzipSync(readFileSync(p))).items['edge: POTENTIAL_CALL']);
const top = (k) => k.includes(':<top level> > ');
for (const x of ['agree', 'wrong', 'lacks', 'extra', 'unjudged']) { const B = new Set(b[x]), A = new Set(a[x]); const gone = [...B].filter((k) => !A.has(k)), came = [...A].filter((k) => !B.has(k) && !top(k));
  console.log(x.padEnd(9), 'before', B.size, 'after', A.size, '| of them top level', [...A].filter(top).length, '| other callers: gone', gone.length, 'new', came.length); if (gone.length) console.log('   gone e.g.', gone.slice(0, 3).join('\n            ')); if (came.length) console.log('   new e.g.', came.slice(0, 3).join('\n            ')); }
const w = [...a.wrong].filter(top); console.log('wrong top level', w.length, w.slice(0, 25).join('\n   '));
const by = new Map(); for (const k of a.lacks.filter(top)) { const c = k.split(' > ')[1].split(':').pop(); by.set(c, (by.get(c) ?? 0) + 1); } console.log('lacking top level by callee:', [...by].sort((x, y) => y[1] - x[1]).slice(0, 15).map((x) => x.join(' ')).join(', '));
console.log('unjudged top e.g.', a.unjudged.filter(top).slice(0, 5));
