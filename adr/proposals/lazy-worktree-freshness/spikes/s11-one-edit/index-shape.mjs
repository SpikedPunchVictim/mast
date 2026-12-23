import { createRequire } from 'node:module'; import { copyFileSync, statSync, constants } from 'node:fs';
const D = createRequire('/Users/spikedpunchvictim/projects/mast/package.json')('better-sqlite3');
{ const d = new D('a.db'); d.pragma('wal_checkpoint(TRUNCATE)'); d.close(); }
const q = `select chunk_id,symbol_name,chunk_type,parent_symbol,file_path,language from chunks where symbol_name is not null and (lower(symbol_name)=? or lower(symbol_name) like ? escape '\\')`;
const q2 = `select chunk_id,symbol_name,chunk_type,parent_symbol,file_path,language from chunks where rowid in (select rowid from chunks where symbol_name is not null and (lower(symbol_name)=? or lower(symbol_name) like ? escape '\\'))`;
let ref;
for (const [n, ddl, sql] of [['none', '', q], ['narrow', 'create index i on chunks(symbol_name)', q], ['narrow, by rowid', 'create index i on chunks(symbol_name)', q2], ['covering', 'create index i on chunks(symbol_name,chunk_id,chunk_type,parent_symbol,file_path,language) where symbol_name is not null', q]]) {
  copyFileSync('a.db', 'b.db'); const before = statSync('b.db').size; let d = new D('b.db'); let t = performance.now(); if (ddl) d.exec(ddl); const build = performance.now() - t; d.pragma('wal_checkpoint(TRUNCATE)'); d.close();
  const size = statSync('b.db').size - before; d = new D('b.db');
  const plan = d.prepare('explain query plan ' + sql).all('execute', '%.execute').map((r) => r.detail).join(' ; ');
  const s = d.prepare(sql); const ts = []; let rows; for (let i = 0; i < 9; i++) { t = performance.now(); rows = s.all('execute', '%.execute'); ts.push(performance.now() - t); }
  const key = rows.map((r) => JSON.stringify(r)).sort().join('\n'); ref ??= key;
  console.log(n, '| build', Math.round(build), 'ms | +', (size / 1e6).toFixed(1), 'MB | first', ts[0].toFixed(1), '| median', ts.sort((a, b) => a - b)[4].toFixed(1), 'ms | rows', rows.length, 'same', key === ref, '|', plan); d.close();
}
