#!/usr/bin/env node
// Spike s67: of the lacking pairs in sites.jsonl, which does a fresh index of the same tree (main dist, HEAD) still lack?
//   MAST_ROOT=<repo> node present.mjs <sites.jsonl> <graph.db> <out.jsonl>
import fs from 'node:fs';
import { createRequire } from 'node:module';
const D = createRequire(process.env.MAST_ROOT + '/package.json')('better-sqlite3');
const db = new D(process.argv[3], { readonly: true });
const q = db.prepare(`select count(*) c from edges e join symbols s on s.id=e.from_id join files f on f.id=s.file_id join symbols t on t.id=e.to_id join files tf on tf.id=t.file_id
  where e.edge_type='POTENTIAL_CALL' and f.path=? and s.name=? and tf.path=? and t.name=?`);
const rs = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
let has = 0;
const out = rs.map((r) => {
  const [c, t] = r.pair.split(' > '); const ci = c.indexOf(':'); const ti = t.indexOf(':');
  const n = q.get(c.slice(0, ci), c.slice(ci + 1), t.slice(0, ti), t.slice(ti + 1)).c;
  if (n > 0) has++;
  return { ...r, edgePresent: n > 0 };
});
fs.writeFileSync(process.argv[4], out.map((o) => JSON.stringify(o)).join('\n') + '\n');
console.log('pairs', rs.length, 'with an edge in this index', has);
