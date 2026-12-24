import { readFileSync, readdirSync } from 'node:fs'; import { join } from 'node:path';
for (const f of readdirSync(process.argv[2]).filter((x) => x.endsWith('.cpuprofile'))) {
  const p = JSON.parse(readFileSync(join(process.argv[2], f), 'utf8')); const by = new Map(p.nodes.map((n) => [n.id, n])); const self = new Map(); const par = new Map();
  for (const n of p.nodes) for (const c of n.children ?? []) par.set(c, n.id);
  p.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + p.timeDeltas[i] / 1000));
  const S = {}, T = {}; let total = 0;
  for (const [id, ms] of self) { const name = (n) => n.callFrame.functionName + ' ' + n.callFrame.url.split('/').slice(-2).join('/'); total += ms; S[name(by.get(id))] = (S[name(by.get(id))] ?? 0) + ms; const seen = new Set(); for (let x = id; x !== undefined; x = par.get(x)) { const k = name(by.get(x)); if (!seen.has(k)) { seen.add(k); T[k] = (T[k] ?? 0) + ms; } } }
  const show = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => Math.round(v) + ' ' + k).join('\n  ');
  console.log(f.slice(-28), Math.round(total), 'ms\n self\n  ' + show(S, 16) + '\n total in mast\n  ' + show(Object.fromEntries(Object.entries(T).filter(([k]) => /graph\/|indexer\/|mcp\//.test(k))), 24)); }
