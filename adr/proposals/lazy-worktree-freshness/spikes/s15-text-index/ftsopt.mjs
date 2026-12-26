// usage: node ftsopt.mjs <mast root> <graph.db> <new db> : rebuilds both text indexes with and without their own copy of the text
import { createRequire } from 'node:module'; import { performance } from 'node:perf_hooks';
const D = createRequire(process.argv[2] + '/package.json')('better-sqlite3'); const d = new D(process.argv[4]); d.pragma('journal_mode = WAL'); d.pragma('synchronous = NORMAL');
d.exec(`attach '${process.argv[3]}' as src`);
const slim = ", content='', contentless_delete=1, contentless_unindexed=1"; const uni = `tokenize = "unicode61 separators '.-_/()[]{}<>:;,=+*&|!?'"`;
for (const [n, o] of [['full', ''], ['slim', slim]]) d.exec(`create virtual table c_${n} using fts5(content, symbol_name unindexed, chunk_id unindexed, file_path unindexed, tokenize='trigram'${o}); create virtual table i_${n} using fts5(identifiers, chunk_id unindexed, file_path unindexed, ${uni}${o})`);
const c = d.prepare('select rowid r, content, symbol_name s, chunk_id k, file_path p from src.chunk_fts order by rowid').all(); const i = d.prepare('select rowid r, identifiers t, chunk_id k, file_path p from src.identifier_fts order by rowid').all();
console.log('chunk rows', c.length, 'identifier rows', i.length);
const files = new Map(); for (const x of c) { if (!files.has(x.p)) files.set(x.p, [[], []]); files.get(x.p)[0].push(x); } for (const x of i) { if (!files.has(x.p)) files.set(x.p, [[], []]); files.get(x.p)[1].push(x); }
for (const n of ['full', 'slim', 'full', 'slim']) {
  d.exec(`delete from c_${n}; delete from i_${n}`); d.pragma('wal_checkpoint(TRUNCATE)');
  const a = d.prepare(`insert into c_${n}(rowid,content,symbol_name,chunk_id,file_path) values (?,?,?,?,?)`), b = d.prepare(`insert into i_${n}(rowid,identifiers,chunk_id,file_path) values (?,?,?,?)`);
  const u = process.cpuUsage(), t = performance.now(); for (const [cs, is] of files.values()) { d.exec('begin immediate'); for (const x of cs) a.run(x.r, x.content, x.s, x.k, x.p); for (const x of is) b.run(x.r, x.t, x.k, x.p); d.exec('commit'); }
  const v = process.cpuUsage(u); const dl = d.prepare(`delete from c_${n} where rowid between ? and ?`); const some = [...files.values()].filter((f) => f[0].length).slice(0, 300); const w = performance.now() ; const t1 = w - t; d.exec('begin'); for (const [cs] of some) dl.run(cs[0].r, cs.at(-1).r); const t2 = performance.now() - w; d.exec('rollback');
  console.log(n, 'write', t1.toFixed(0), 'ms  user', (v.user / 1000).toFixed(0), 'sys', (v.system / 1000).toFixed(0), ' delete 300 files', t2.toFixed(0), 'ms');
}
for (const p of ['c_full', 'c_slim', 'i_full', 'i_slim']) console.log(p, (d.prepare("select sum(pgsize) b from dbstat where name like ?").get(p + '%').b / 1048576).toFixed(1), 'MB');
let bad = 0, qn = 0; const ms = { full: 0, slim: 0 }; for (const x of c.filter((r) => r.s && r.s.length > 3).filter((_, j) => j % 400 === 0)) { qn++; const r = {}; for (const n of ['full', 'slim']) { const t = performance.now(); r[n] = JSON.stringify(d.prepare(`select rowid, chunk_id, file_path, symbol_name, bm25(c_${n}) b from c_${n} where c_${n} match ? order by b, rowid limit 50`).all('"' + x.s.replaceAll('"', '""') + '"')); ms[n] += performance.now() - t; } if (r.full !== r.slim) bad++; }
console.log('queries', qn, 'different', bad, 'ms each full', (ms.full / qn).toFixed(1), 'slim', (ms.slim / qn).toFixed(1));
