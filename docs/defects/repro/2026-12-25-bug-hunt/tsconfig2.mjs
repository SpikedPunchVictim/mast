import {project,put,mast,withServer,BUILD} from './lib.mjs';
const strip=b=>{const {_stats,...r}=b;return JSON.stringify(r)};
const F={'tsconfig.json':'{"compilerOptions":{"paths":{"@app/*":["./old/*"]}}}','old/m.ts':'export function foo() { return 1; }\n','new/m.ts':'export function foo() { return 2; }\n','use.ts':`import { foo } from '@app/m';\nexport function go() { return foo(); }\n`};
const T2='{"compilerOptions":{"paths":{"@app/*":["./new/*"]}}}';
const r=project(F);mast(r,'index');
await withServer({build:BUILD,repo:r},async s=>{const q=async()=>strip((await s.ask('mast_callers',{symbol:'foo',file_path:'new/m.ts',include_potential:false})).body.verified_callers);
 await q();put(r,{'warm.ts':`import { foo } from '@app/m';\nfoo();\n`});await q(); // the server resolves an import once
 put(r,{'tsconfig.json':T2,'use.ts':F['use.ts']+'// edited too\n','use2.ts':F['use.ts']});
 console.log('importers edited after tsconfig:',await q());
 await s.ask('mast_reindex',{});console.log('mast_reindex:',await q());
 await s.ask('mast_reindex',{full:true});console.log('mast_reindex full:',await q());});
console.log(mast(r,'index').trim().split('\n').pop());
await withServer({build:BUILD,repo:r},async s=>console.log('mast index in a new process:',strip((await s.ask('mast_callers',{symbol:'foo',file_path:'new/m.ts',include_potential:false})).body.verified_callers)));
