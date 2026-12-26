// usage: node ftsdiff.mjs <mast root> <graph.db> <new db> : where rankings differ, on fresh tables and after files are deleted and written again
import { createRequire } from 'node:module'; const D = createRequire(process.argv[2] + '/package.json')('better-sqlite3'); const d = new D(process.argv[4]); d.pragma('journal_mode = WAL'); d.pragma('synchronous = NORMAL');
d.exec(`attach '${process.argv[3]}' as src`); const slim = ", content='', contentless_delete=1, contentless_unindexed=1";
for (const [n, o] of [['full', ''], ['slim', slim]]) d.exec(`create virtual table c_${n} using fts5(content, symbol_name unindexed, chunk_id unindexed, file_path unindexed, tokenize='trigram'${o})`);
const c = d.prepare('select rowid r, content, symbol_name s, chunk_id k, file_path p from src.chunk_fts order by rowid limit 15000').all();
const by = new Map(); for (const x of c) by.set(x.p, [...(by.get(x.p) ?? []), x]);
const put = (n, rows, at) => { const a = d.prepare(`insert into c_${n}(rowid,content,symbol_name,chunk_id,file_path) values (?,?,?,?,?)`); let r = at; d.exec('begin'); for (const x of rows) a.run(at === undefined ? x.r : r++, x.content, x.s, x.k, x.p); d.exec('commit'); };
const names = [...new Set(c.filter((x) => x.s && x.s.length > 3).map((x) => x.s))].filter((_, j) => j % 40 === 0);
const compare = (label) => { let score = 0, order = 0, set = 0, eg; for (const s of names) { const q = (n) => d.prepare(`select chunk_id k, bm25(c_${n}) b from c_${n} where c_${n} match ? order by b, chunk_id`).all('"' + s.replaceAll('"', '""') + '"'); const a = q('full'), b = q('slim'); if (a.map((x) => x.b).join() !== b.map((x) => x.b).join()) { score++; eg ??= [s, a.length, b.length, a[0], b[0]]; } if (a.map((x) => x.k).join() !== b.map((x) => x.k).join()) order++; if (a.map((x) => x.k).sort().join() !== b.map((x) => x.k).sort().join()) set++; }
  console.log(label, '| queries', names.length, 'scores differ', score, 'order differs', order, 'rows differ', set, JSON.stringify(eg ?? null), 'averages', ['full', 'slim'].map((n) => d.prepare(`select hex(block) h from c_${n}_data where id = 1`).get().h.slice(0, 24)).join(' ')); };
put('full', c); put('slim', c); compare('fresh, same rowids');
const again = [...by.values()].filter((_, j) => j % 10 === 0); let next = c.at(-1).r + 1;
for (const rows of again) { for (const n of ['full', 'slim']) { d.prepare(`delete from c_${n} where rowid between ? and ?`).run(rows[0].r, rows.at(-1).r); put(n, rows, next); } next += rows.length; }
compare('a tenth of files written again at new rowids');
for (const n of ['full', 'slim']) d.exec(`insert into c_${n}(c_${n}) values('optimize')`); compare('after optimize');
for (const n of ['full', 'slim']) try { d.exec(`insert into c_${n}(c_${n}) values('integrity-check')`); console.log(n, 'integrity ok'); } catch (e) { console.log(n, String(e)); }
