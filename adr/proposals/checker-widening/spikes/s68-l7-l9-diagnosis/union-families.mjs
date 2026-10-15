#!/usr/bin/env node
// s68: cluster G08 pairs by call site (the `at` of each pair) and by the set of owner classes the site's pairs reach
// (one pair per union member). node union-families.mjs <g08.jsonl>
import fs from 'node:fs';
const rs = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const owner = (r) => { const t = r.pair.split(' > ')[1]; const n = t.slice(t.indexOf(':') + 1).replace(/@\d+$/, ''); return n.slice(0, n.lastIndexOf('.')) + '#' + n.slice(n.lastIndexOf('.') + 1); };
const bySite = new Map(); for (const r of rs) { const k = r.at + ' | ' + r.pair.split(' > ')[0]; (bySite.get(k) ?? bySite.set(k, []).get(k)).push(r); }
console.log(`pairs ${rs.length}; distinct (first site, caller) ${bySite.size}; distinct first sites ${new Set(rs.map((r) => r.at)).size}`);
const fam = new Map();
for (const [, g] of bySite) { const key = g.map(owner).sort().join(',').slice(0, 110) + (g.length > 6 ? ' (' + g.length + ')' : ''); const o = fam.get(key) ?? fam.set(key, { sites: 0, pairs: 0 }).get(key); o.sites++; o.pairs += g.length; }
const rows = [...fam].sort((a, b) => b[1].pairs - a[1].pairs);
console.log('families by pair count (key = owner#method set of the pairs reaching the same first site and caller):');
for (const [k, v] of rows.slice(0, 22)) console.log(String(v.pairs).padStart(6), String(v.sites).padStart(5), k);
const sizes = new Map(); for (const [, g] of bySite) sizes.set(g.length, (sizes.get(g.length) ?? 0) + g.length);
console.log('pairs by number of pairs the same (site, caller) has:', [...sizes].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(' '));
