import {project,put,mast,git,withServer,BUILD} from './lib.mjs';import {rmSync,existsSync} from 'node:fs';import {join} from 'node:path';
const v=x=>x.failed?'ERR '+x.text.slice(0,300):JSON.stringify(x.body.verified_callers?.map(c=>c.file_path+':'+c.line)??x.body.results?.map(r=>r.file_path+':'+r.symbol_name))+' '+x.notes.join('|').slice(0,200);
const r=project({'a.ts':'export function foo() {}\n','use.ts':`import { foo } from './a.js';\nexport function one() { foo(); }\n`});mast(r,'index');
git(r,'checkout','-qb','other');put(r,{'use2.ts':`import { foo } from './a.js';\nexport function two() { foo(); }\n`,'use.ts':null});git(r,'add','-A');git(r,'commit','-qm','o');git(r,'checkout','-q','main');mast(r,'index');
const w=r+'-wt';git(r,'worktree','add','-q','--detach',w,'main');
await withServer({build:BUILD,repo:r},async s=>{
 const q=()=>s.ask('mast_callers',{symbol:'foo',root:w});
 console.log('first',v(await q()));
 git(r,'worktree','remove','--force',w);git(r,'worktree','add','-q','--detach',w,'other');
 console.log('recreated on other branch',v(await q()),existsSync(join(w,'.mast/graph.db')));console.log('again',v(await q()));
 put(w,{'use3.ts':`import { foo } from './a.js';\nexport function three() { foo(); }\n`});console.log('after new file',v(await q()));
 console.log('index on disk',existsSync(join(w,'.mast/graph.db')));
 git(r,'worktree','remove','--force',w);console.log('removed',v(await q()));
 // state directory of a served root deleted
 git(r,'worktree','add','-q','--detach',w,'main');console.log('back',v(await q()));rmSync(join(w,'.mast'),{recursive:true});put(w,{'use3.ts':`import { foo } from './a.js';\nexport function three() { foo(); }\n`});console.log('.mast deleted + new file',v(await q()));console.log('again',v(await q()));
 rmSync(join(r,'.mast'),{recursive:true});put(r,{'use3.ts':`import { foo } from './a.js';\nexport function three() { foo(); }\n`});const m=()=>s.ask('mast_callers',{symbol:'foo'});console.log('main .mast deleted',v(await m()));console.log('again',v(await m()));
});
