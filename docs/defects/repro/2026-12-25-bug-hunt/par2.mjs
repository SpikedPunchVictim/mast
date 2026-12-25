// CLI processes only, no server. args: rounds procs editDuring(0/1)
import {project,put,cfg,runIndex,BUILD,pause} from './lib.mjs';import {dump,diff} from './dump.mjs';import {spawn} from 'node:child_process';import {rmSync} from 'node:fs';import {join} from 'node:path';
const [ROUNDS,PROCS,DURING]=process.argv.slice(2).map(Number);
const N=120;const f=(i,v)=>`import { f${(i*7+1)%N}, C${(i*3+v)%N} } from './m${(i*7+1)%N}.js';\nimport { C${(i*5+v+1)%N} as P } from './m${(i*5+v+1)%N}.js';\nexport class C${i} extends P { run${v}(x: C${(i*3+v)%N}) { f${(i*7+1)%N}(); this.run${v}(x); } }\nexport function f${i}(p: P) { p.run${(v+1)%3}(null as any); p.run${v}(null as any); }\n`;
const files={};for(let i=0;i<N;i++)files[`m${i}.ts`]=f(i,0);const r=project(files);const c=cfg(r);await runIndex(c,{incremental:false});let bad=0;
const run=()=>new Promise(d=>{const p=spawn(process.execPath,[BUILD+'/dist/cli/index.js','index','--incremental'],{cwd:r,stdio:['ignore','pipe','pipe']});let o='';p.stdout.on('data',x=>o+=x);p.stderr.on('data',x=>o+=x);p.on('exit',x=>d(x+' '+o.trim().slice(0,160)))});
for(let k=0;k<ROUNDS;k++){const ed=()=>{const e={};for(let i=0;i<N;i++)if(Math.random()<.12)e[`m${i}.ts`]=f(i,Math.floor(Math.random()*3));put(r,e)};
 ed();const ps=[];for(let i=0;i<PROCS;i++){ps.push(run());await pause(Math.random()*150);if(DURING&&i===0)ed();}
 const out=await Promise.all(ps);const fin=await run();const st=join(r,'.mast-full');await runIndex(cfg(r,st),{incremental:false});const d=diff(dump(c.resolved_state_dir),dump(st));rmSync(st,{recursive:true});
 if(d.length){bad++;console.log('BAD round',k,'differences',d.length,'|',d.filter(x=>x.includes('pending ')).join(),'|',d[0].slice(0,170),'\n   runs:',out.join(' || '),'\n   then:',fin);await runIndex(c,{incremental:false});}}
console.log({PROCS,DURING,ROUNDS,bad});
