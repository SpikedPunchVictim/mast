// The state directory is deleted (git clean -xdf, rm -rf .mast) while the server runs
import {project,put,mast,withServer,BUILD,pause} from './lib.mjs';import {rmSync,existsSync} from 'node:fs';import {join} from 'node:path';
const r=project({'a.ts':'export function foo() {}\n','use.ts':`import { foo } from './a.js';\nexport function one() { foo(); }\n`});mast(r,'index');
const U=n=>`import { foo } from './a.js';\nexport function ${n}() { foo(); }\n`;
await withServer({build:BUILD,repo:r},async s=>{
 const q=async()=>{const x=await s.ask('mast_callers',{symbol:'foo',include_potential:false});if(x.failed)return x.text.slice(0,200);const{_stats,summary,...o}=x.body;return JSON.stringify({...o,verified_callers:o.verified_callers.map(c=>c.file_path)})+x.notes};
 console.log('start            ',await q());
 put(r,{'use2.ts':U('two')});await q();await pause(1500);console.log('control: new file',await q());
 console.log('git clean -xdf removes .mast');rmSync(join(r,'.mast'),{recursive:true});put(r,{'use3.ts':U('three'),'use.ts':null});await pause(1500);
 console.log('asked            ',await q());await pause(3000);console.log('3 s later        ',await q(),'graph.db on disk:',existsSync(join(r,'.mast/graph.db')));
 console.log('mast_reindex     ',(await s.ask('mast_reindex',{})).text.slice(0,160));console.log('asked            ',await q());
 console.log('reindex full     ',(await s.ask('mast_reindex',{full:true})).text.slice(0,160));console.log('asked            ',await q());
 const st=await s.ask('mast_status',{});console.log('status',st.text.slice(0,500));});
await withServer({build:BUILD,repo:r},async s=>console.log('a new server     ',JSON.stringify((await s.ask('mast_callers',{symbol:'foo'})).body.verified_callers.map(c=>c.file_path))));
