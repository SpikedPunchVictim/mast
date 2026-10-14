// usage: node edges.mjs <state-dir> [fromFileSubstr]   (prints every edge from files matching)
import { createRequire } from 'node:module';
const D = createRequire('$R/package.json')('better-sqlite3');
const db = new D(process.argv[2] + '/graph.db', { readonly: true });
const sub = process.argv[3] ?? '';
const rows = db.prepare(`select ff.path fp, f.name fn, f.line fl, e.edge_type t, e.resolution r, e.call_line cl, tf.path tp, t.name tn, t.line tl from edges e join symbols f on f.id=e.from_id join files ff on ff.id=f.file_id join symbols t on t.id=e.to_id join files tf on tf.id=t.file_id where ff.path like ? and e.edge_type='POTENTIAL_CALL' order by ff.path, f.line, e.call_line`).all('%' + sub + '%');
for (const r of rows) console.log(`${r.fp}:${r.fn} -> ${r.tp}:${r.tn} [${r.r}] @${r.cl}`);
