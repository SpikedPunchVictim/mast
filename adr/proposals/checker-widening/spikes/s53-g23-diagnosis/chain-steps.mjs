#!/usr/bin/env node
// Spike s53: for the G23 pairs where the extractor emitted a chain record at the first site (xs2 'through=')
// say which step of the chain has no stored type in member_types / what the chain starts at.
//   node chain-steps.mjs <g23.jsonl> <xs2.jsonl> <graph.db> <out.jsonl>
// Approximation (named): owners are matched BY NAME anywhere in the index, not placed by the caller's imports;
// a "no row" answer is therefore certain (no owner of that name has the member), a "has row" answer is not.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const D = createRequire('$R/package.json')('better-sqlite3');
const L = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const [g, xs] = [L(process.argv[2]), L(process.argv[3])];
const db = new D(process.argv[4], { readonly: true });
const kindsOf = new Map(); for (const r of db.prepare('select name, kind from symbols').all()) { (kindsOf.get(r.name) ?? kindsOf.set(r.name, new Set()).get(r.name)).add(r.kind); }
const mt = new Set(db.prepare("select o.name || '#' || m.member k from member_types m join symbols o on o.id=m.owner_id").all().map((r) => r.k));
const ct = new Set(db.prepare('select name from constant_types').all().map((r) => r.name));
const out = []; const cnt = {};
g.forEach((r, i) => {
  const x = xs[i]; const ln = Number(r.at.slice(r.at.lastIndexOf(':') + 1));
  if (!x.cls.startsWith('X1')) return;
  const ex = x.emitted.filter((e) => e.includes(' through=') && (x.cls.startsWith('X1a') || e.endsWith('@' + ln)));
  if (ex.length === 0) return;
  const m = /^(\S+) \[(\w+)\] through=(.*) @(\d+)$/.exec(ex[0]); if (!m) { cnt.unparsed = (cnt.unparsed ?? 0) + 1; return; }
  const steps = JSON.parse(m[3]); const start = m[1].slice(0, m[1].indexOf('.')); const method = m[1].slice(m[1].indexOf('.') + 1);
  const first = steps[0]?.member ?? '';
  const startKinds = [...(kindsOf.get(start) ?? [])].join('/') || 'none';
  const hasFirst = mt.has(`${start}#${first}`);
  const key = `${m[2]} | start=${startKinds} | first-step-stored(by owner name)=${hasFirst} | steps=${steps.length}`;
  cnt[key] = (cnt[key] ?? 0) + 1;
  out.push({ pair: r.pair, res: m[2], start, steps, startKinds, hasFirst, constantType: ct.has(start) });
});
fs.writeFileSync(process.argv[5], out.map((o) => JSON.stringify(o)).join('\n') + '\n');
for (const [k, v] of Object.entries(cnt).sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(5), k);
console.log(String(out.length).padStart(5), 'chain pairs');
