#!/usr/bin/env node
// Spike s53: how many G23 pairs have a callee whose owning class row carries a wildcard marker in `fields`
// ("[]" = a member under a computed name that is not a string or Symbol.x; "*" = unlisted members).
//   node marker-rule.mjs <g23.jsonl> <graph.db> <nm.jsonl> <xs.jsonl>
import fs from 'node:fs';
import { createRequire } from 'node:module';
const D = createRequire('$R/package.json')('better-sqlite3');
const L = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const [g, nm, xs] = [L(process.argv[2]), L(process.argv[4]), L(process.argv[5])];
const db = new D(process.argv[3], { readonly: true });
const rows = db.prepare('select s.name, s.kind, s.line, s.fields, f.path from symbols s join files f on f.id=s.file_id').all();
const byKey = new Map(); for (const r of rows) { const k = `${r.path}:${r.name}`; (byKey.get(k) ?? byKey.set(k, []).get(k)).push(r); }
const flagsOf = (r) => { try { const f = JSON.parse(r.fields ?? 'null'); return f?.class_fields ?? f ?? {}; } catch { return {}; } };
const has = (rs, m) => rs.some((r) => { const f = flagsOf(r); return [...(f.instance ?? []), ...(f.static ?? [])].includes(m); });
let n = { '[]': 0, '*': 0 }; const per = [];
const sub = {};
g.forEach((r, i) => {
  const tk = r.pair.split(' > ')[1].replace(/@\d+$/, '');
  const c = tk.indexOf(':'); const path = tk.slice(0, c); const name = tk.slice(c + 1);
  const dot = name.lastIndexOf('.');
  const owner = dot === -1 ? [] : byKey.get(`${path}:${name.slice(0, dot)}`) ?? [];
  const m = has(owner, '[]') ? '[]' : has(owner, '*') ? '*' : null;
  if (m) { n[m]++; const k = `${m} ${xs[i].cls.slice(0, 3)} ${nm[i].bucket[0]}`; sub[k] = (sub[k] ?? 0) + 1; per.push({ i, owner: name.slice(0, dot), m }); }
});
console.log(n); console.log(sub);
const o = new Map(); for (const p of per) o.set(p.owner, (o.get(p.owner) ?? 0) + 1);
console.log([...o].sort((a, b) => b[1] - a[1]).slice(0, 15));
fs.writeFileSync(process.argv[6] ?? '/dev/null', per.map((p) => g[p.i].pair).join('\n'));
