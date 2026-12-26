// real server: edit, ask, compare with a fresh index
import {project,put,mast,withServer,pause,BUILD} from './lib.mjs';
const strip=b=>{const {_stats,...r}=b;return JSON.stringify(r,null,0)};
const T=`export class Tool {\n  execute(x: number) { return x; }\n}\nexport const tool: Tool = new Tool();\n`;
const cases={
 bound:{files:{'tool.ts':T+`export const run = tool.execute.bind(tool);\n`,'use.ts':`import { run } from './tool.js';\nexport function go() { return run(1); }\n`},
  edit:{'tool.ts':(T+`export const run = tool.execute.bind(tool);\n`).replace('x: number','x: string')},ask:['mast_callers',{symbol:'Tool.execute'}]},
 star:{files:{'barrel.ts':`export * from './b.js';\n`,'use.ts':`import { foo } from './barrel.js';\nexport function go() { return foo(); }\n`,'z.ts':'export const z=1;\n'},
  edit:{'b.ts':`export function foo() { return 1; }\n`},ask:['mast_callers',{symbol:'foo'}]},
 starRename:{files:{'barrel.ts':`export * from './b.js';\n`,'use.ts':`import { foo } from './barrel.js';\nexport function go() { return foo(); }\n`},
  edit:{'b.ts':`export function foo() { return 1; }\n`},ask:['mast_rename_impact',{symbol:'foo'}]},
 deps:{files:{'use.ts':`import { foo } from './b.js';\nexport function go() { return foo(); }\n`,'z.ts':'export const z=1;\n'},
  edit:{'b.ts':`export function foo() { return 1; }\n`},ask:['mast_dependencies',{file_path:'use.ts'}]},
 depsDeleted:{files:{'b.ts':`export function foo() { return 1; }\n`,'use.ts':`import { foo } from './b.js';\nexport function go() { return foo(); }\n`,'z.ts':'export const z=1;\n'},
  edit:{'b.ts':null},ask:['mast_dependencies',{file_path:'use.ts'}]},
 sig:{files:{'types.ts':`export interface Opt { a: number }\n`,'use.ts':`import { Opt } from './types.js';\nexport function go(o: Opt) { return o; }\n`},
  edit:{'types.ts':`export interface Opt { a: number; b: string }\n`},ask:['mast_signature',{symbol:'go'}]},
 sigNew:{files:{'z.ts':'export const z=1;\n','use.ts':`import { Opt } from './types.js';\nexport function go(o: Opt) { return o; }\n`},
  edit:{'types.ts':`export interface Opt { a: number; b: string }\n`},ask:['mast_signature',{symbol:'go'}]},
};
const only=process.argv.slice(2);
for(const [n,c] of Object.entries(cases)){ if(only.length&&!only.includes(n))continue;
 const root=project(c.files);mast(root,'index');
 await withServer({build:BUILD,repo:root},async s=>{
  await s.ask(...c.ask);await pause(300);put(root,c.edit);
  const r=await s.ask(...c.ask);console.log(`\n== ${n}\nedited:`,r.failed?r.text:strip(r.body),r.notes.length?r.notes:'');
  await pause(4000);const r2=await s.ask(...c.ask);console.log('4s later:',r2.failed?r2.text:strip(r2.body));
  await s.ask('mast_reindex',{full:true});const r3=await s.ask(...c.ask);console.log('full:  ',strip(r3.body));
 });
}
