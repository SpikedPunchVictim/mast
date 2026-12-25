import {project,put,cfg,runIndex} from './lib.mjs';import {dump} from './dump.mjs';
const box=`import { Base } from './base.js';\nexport class Box extends Base {}\n`;
const F={'base.ts':'export class Base { run() {} }\n','aug.ts':`export {};\ndeclare module './box.js' { interface Box { run(): void } }\n`,'use.ts':`import { Box } from './box.js';\nexport function go(b: Box) { b.run(); }\n`};
const show=async(t,root,c)=>{const d=dump(c.resolved_state_dir);console.log(t,d.filter(x=>/^module_aug|POTENTIAL_CALL/.test(x)))};
for(const [n,files,edit] of [['class file added after the block',F,{'box.ts':box}],['block re-pointed: box.ts deleted, box/index.ts stays',{...F,'aug.ts':F['aug.ts'].replace('./box.js','./box'),'use.ts':F['use.ts'].replace('./box.js','./box'),'box.ts':'export class Other {}\n','box/index.ts':box.replace('./base','../base')},{'box.ts':null}]]){
 const root=project(files);const c=cfg(root);await runIndex(c,{incremental:false});put(root,edit);await runIndex(c,{incremental:true});await show(n+'\n  incremental',root,c);await runIndex(c,{incremental:false});await show('  full',root,c);}
