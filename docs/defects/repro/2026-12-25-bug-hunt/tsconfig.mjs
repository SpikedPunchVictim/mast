import {project,put,mast,git,withServer,pause,BUILD,cfg,runIndex} from './lib.mjs';import {dump,diff} from './dump.mjs';import {mkdtempSync,realpathSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
const strip=b=>{const {_stats,...r}=b;return JSON.stringify(r)};
const F={'tsconfig.json':'{"compilerOptions":{"paths":{"@app/*":["./old/*"]}}}','old/m.ts':'export function foo() { return 1; }\n','new/m.ts':'export function foo() { return 2; }\n','use.ts':`import { foo } from '@app/m';\nexport function go() { return foo(); }\n`};
const T2='{"compilerOptions":{"paths":{"@app/*":["./new/*"]}}}';
const ask=s=>async()=>strip((await s.ask('mast_callers',{symbol:'foo',file_path:'new/m.ts',include_potential:false})).body);
{ // A: CLI, tsconfig changes, incremental index
 const r=project(F);mast(r,'index');put(r,{'tsconfig.json':T2});console.log('A incremental:',mast(r,'index','--incremental').trim().split('\n').pop());
 await withServer({build:BUILD,repo:r},async s=>{const q=ask(s);console.log('A new server:',await q());
  await s.ask('mast_reindex',{});console.log('A after mast_reindex:',await q());await s.ask('mast_reindex',{full:true});console.log('A after full:',await q());});
}
{ // B: server running while tsconfig changes, then a full reindex and a new file
 const r=project(F);mast(r,'index');
 await withServer({build:BUILD,repo:r},async s=>{const q=ask(s);await q();put(r,{'tsconfig.json':T2});console.log('B asked after edit:',await q());
  put(r,{'use2.ts':F['use.ts']});console.log('B new importing file:',await q());
  await s.ask('mast_reindex',{full:true});console.log('B after full reindex in the same server:',await q());});
 mast(r,'index','--full');mast(r,'index');await withServer({build:BUILD,repo:r},async s=>console.log('B fresh process full index:',await ask(s)()));
}
{ // C: seeded worktree on a branch with other tsconfig
 const r=project(F);mast(r,'index');const w=r+'-wt';git(r,'worktree','add','-q','-b','br',w);put(w,{'tsconfig.json':T2});git(w,'commit','-qam','t');
 console.log('C index worktree:',mast(w,'index','--incremental').trim().split('\n').slice(-3).join(' | '));
 await withServer({build:BUILD,repo:w},async s=>console.log('C worktree server:',await ask(s)()));
 await withServer({build:BUILD,repo:r},async s=>{const x=await s.ask('mast_callers',{symbol:'foo',file_path:'new/m.ts',include_potential:false,root:w});console.log('C via root:',x.failed?x.text:strip(x.body),x.notes)});
}
{ // D: a workspace package gains an entry
 const r=project({'package.json':'{"name":"root"}','pnpm-workspace.yaml':'packages:\n  - packages/*\n','packages/a/package.json':'{"name":"@x/a","main":"src/one.ts"}','packages/a/src/one.ts':'export function foo() { return 1; }\n','packages/a/src/two.ts':'export function foo() { return 2; }\n','packages/b/package.json':'{"name":"@x/b"}','packages/b/use.ts':`import { foo } from '@x/a';\nexport function go() { return foo(); }\n`});
 mast(r,'index');const show=async t=>{await withServer({build:BUILD,repo:r},async s=>console.log(t,strip((await s.ask('mast_dependencies',{file_path:'packages/b/use.ts'})).body)))};await show('D start');
 put(r,{'packages/a/package.json':'{"name":"@x/a","main":"src/two.ts"}'});mast(r,'index','--incremental');await show('D incremental');mast(r,'index');await show('D full');
}
