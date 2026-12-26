import { readFileSync, readdirSync } from 'node:fs';
const d = process.argv[2]; const p = JSON.parse(readFileSync(`${d}/${readdirSync(d)[0]}`));
const self = new Map(), byId = new Map(p.nodes.map((n) => [n.id, n])), par = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) par.set(c, n.id);
const name = (n) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-2).join('/')}`;
const incl = new Map(); let tot = 0;
p.samples.forEach((id, i) => { const t = p.timeDeltas[i] / 1000; tot += t; self.set(name(byId.get(id)), (self.get(name(byId.get(id))) ?? 0) + t); const seen = new Set(); for (let x = id; x; x = par.get(x)) { const k = name(byId.get(x)); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + t); } } });
const top = (m, f) => [...m].filter(([k]) => f(k)).sort((a, b) => b[1] - a[1]).slice(0, 16).forEach(([k, v]) => console.log(`${(v / 1000).toFixed(1)}s ${(100 * v / tot).toFixed(0)}%  ${k}`));
console.log('SELF'); top(self, () => true); console.log('INCLUSIVE (mast)'); top(incl, (k) => /graph\/|indexer\/|ast\/|extractors\/|search\/|store\//.test(k));
