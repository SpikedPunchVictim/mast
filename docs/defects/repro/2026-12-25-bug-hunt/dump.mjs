import Database from 'better-sqlite3';
import {join} from 'node:path';
export function dump(state){
 const d=new Database(join(state,'graph.db'),{readonly:true});
 const F=new Map(d.prepare('select id,path from files').all().map(r=>[r.id,r.path]));
 const S=new Map(d.prepare('select id,name,line,kind,file_id from symbols').all().map(r=>[r.id,`${F.get(r.file_id)}:${r.name}@${r.line}`]));
 const out=[];const t=(n,cols)=>{for(const r of d.prepare(`select * from ${n}`).all()){out.push(n+' '+cols.map(([c,k])=>`${c}=${k==='f'?F.get(r[c])??r[c]:k==='s'?S.get(r[c])??r[c]:r[c]}`).join(' '))}};
 const auto=n=>{const cols=d.prepare(`pragma table_info(${n})`).all().map(c=>c.name).filter(c=>c!=='id'||false);
  const fk=new Map(d.prepare(`pragma foreign_key_list(${n})`).all().map(k=>[k.from,k.table]));
  t(n,cols.filter(c=>!['mtime','ctime','written_by','ident_fts_lo','ident_fts_hi'].includes(c)).map(c=>[c,fk.get(c)==='files'?'f':fk.get(c)==='symbols'?'s':'']));};
 for(const n of ['files','symbols','imports','edges','re_export_files','reexport_aliases','member_types','constant_types','made_constants','bound_constants','chain_reads','module_augmentations'])auto(n);
 const pend=d.prepare('select count(*) c from edge_repair_pending').get().c;
 out.push('pending '+pend);
 d.close();return [...new Set(out)].sort();
}
export function diff(a,b){const A=new Set(a),B=new Set(b);return [...a.filter(x=>!B.has(x)).map(x=>'- '+x),...b.filter(x=>!A.has(x)).map(x=>'+ '+x)];}
