// Stored lines and text against the file, for BOM, CRLF, lone CR, U+2028, emoji, long lines, big files.
import { project, mast, ask } from './lib.mjs'; import { createRequire } from 'node:module'; import { readFileSync } from 'node:fs';
const DB=createRequire(process.env.H+'/build/package.json')('better-sqlite3');
const body=(nl)=>['// 😀 héllo 日本語','export function alpha() { return "😀"; }','','/** doc 😀 */','export class Beta {','  // ü','  gamma() { alpha(); }','  delta = "😀😀";','}','export const eps = () => alpha();','export interface Zed { m(): void }',''].join(nl);
const files={
 'lf.ts':body('\n'),'crlf.ts':body('\r\n'),'bom.ts':'\ufeff'+body('\n'),'bomcrlf.ts':'\ufeff'+body('\r\n'),'cr.ts':body('\r'),
 'ls.ts':'export const s = `a\u2028b\u2029c`;\n'+body('\n'),'ff.ts':'\f\n\v\n'+body('\n'),'nbsp.ts':'\u00a0\n'+body('\n'),
 'long.ts':'export const blob = "'+'x'.repeat(200000)+'";\n'+body('\n'),'longemoji.ts':'export const blob = "'+'😀'.repeat(40000)+'";\n'+body('\n'),
 'big.ts':Array.from({length:3000},(_,i)=>`export function big${i}() { return ${i}; } // 😀`).join('\n')+'\n'+body('\n'),
 'hash.ts':'#!/usr/bin/env node\n'+body('\n'),'nul.ts':'// \0 nul\n'+body('\n'),'surrogate.ts':'export const q = "\\ud800";\n'+body('\n'),
 'nofinal.ts':body('\n').trimEnd(),'space.ts':'\n\n\n'+body('\n'),
};
const r=project(files); console.log(mast(r,'index').trim()); console.log(JSON.stringify(ask(r,'mast_status',{}).parse_errors));
const db=new DB(r+'/.mast/graph.db',{readonly:true});
const want={alpha:'function alpha',Beta:'class Beta','Beta.gamma':'gamma()',eps:'eps =',Zed:'interface Zed','Zed.m':'m(): void'};
for(const f of Object.keys(files)){const lines=readFileSync(r+'/'+f,'utf8').split('\n');
 const syms=db.prepare('select s.name,s.line from symbols s join files f on f.id=s.file_id where f.path=?').all(f);const bad=[];
 for(const [n,t] of Object.entries(want)){const s=syms.filter(x=>x.name===n);if(s.length!==1){bad.push(`${n}: ${s.length} rows`);continue}if(!(lines[s[0].line-1]??'').includes(t))bad.push(`${n}: line ${s[0].line} is ${JSON.stringify((lines[s[0].line-1]??'').slice(0,50))}`)}
 for(const c of db.prepare('select * from chunks where file_path=?').all(f)){const t=want[c.symbol_name];if(t&&!c.content.includes(t))bad.push(`chunk ${c.symbol_name} content ${JSON.stringify(c.content.slice(0,60))}`)}
 const e=db.prepare("select a.name,e.call_line,e.context from edges e join symbols a on a.id=e.from_id join files f on f.id=a.file_id where f.path=? and e.edge_type='POTENTIAL_CALL'").all(f);
 if(e.length!==2)bad.push('edges '+JSON.stringify(e));for(const x of e)if(!(lines[x.call_line-1]??'').includes('alpha()'))bad.push(`edge ${x.name} line ${x.call_line} ${x.context}`);
 console.log(bad.length?'BAD':'ok ',f,bad.join(' | ').slice(0,500))}
