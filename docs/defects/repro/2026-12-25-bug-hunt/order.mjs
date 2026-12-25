// Two `index --incremental` runs, their order fixed by signal files (build dist-order = HEAD plus three pause points)
import {spawn} from 'node:child_process';import {project,put,cfg,runIndex,withDb,callers,HUNT} from './lib.mjs';
const r=project({'base.ts':'export class Base { run(): void {} }\n','mid.ts':"import { Base } from './base.js';\nexport class Mid extends Base { a = 1; }\n",'use.ts':"import { Mid } from './mid.js';\nexport function go(m: Mid): void { m.run(); m.stop(); }\n"});
const c=cfg(r);const ask=()=>withDb(c,db=>callers(db,'Base.run'));
await runIndex(c,{incremental:false});console.log('start      ',await ask());
put(r,{'mid.ts':"import { Base } from './base.js';\nexport class Mid extends Base { a = 1; stop(): void {} }\n"});
const child=w=>new Promise(d=>spawn(process.execPath,[HUNT+'/order-child.mjs',r,w],{stdio:'inherit',env:process.env}).on('exit',d));
console.log('exit codes ',await Promise.all([child('A'),child('B')]));
console.log('after both ',await ask());
await runIndex(c,{incremental:true});console.log('incremental',await ask(),'waiting',await withDb(c,db=>db.selectFrom('edge_repair_pending').selectAll().execute()));
await runIndex(c,{incremental:false});console.log('full       ',await ask());
