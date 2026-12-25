import {project,put,cfg,runIndex,withDb,callers,helpers,q} from './lib.mjs';
const p=async db=>(await db.selectFrom('edge_repair_pending as p').innerJoin('files as f','f.id','p.file_id').select('f.path').execute()).map(x=>x.path);
const use=`import { foo } from './barrel.js';\nexport function go() { return foo(); }\n`;
const cases={
 newStar:{files:{'barrel.ts':`export * from './b.js';\n`,'use.ts':use},edit:{'b.ts':'export function foo() { return 1; }\n'}},
 newStar2:{files:{'barrel.ts':`export * from './mid.js';\n`,'mid.ts':`export * from './b.js';\n`,'use.ts':use},edit:{'b.ts':'export function foo() { return 1; }\n'}},
 starEdit:{files:{'barrel.ts':`export * from './b.js';\n`,'b.ts':'export function foo() { return 1; }\n','use.ts':use},edit:{'b.ts':'export function foo(x: number) { return x; }\n'}},
 starGain:{files:{'barrel.ts':`export * from './b.js';\n`,'b.ts':'export function bar() { return 1; }\n','use.ts':use},edit:{'b.ts':'export function foo(x: number) { return x; }\n'}},
 indexGain:{files:{'barrel.ts':`export * from './b';\n`,'use.ts':use,'b/index.ts':'export function foo() { return 1; }\n'},edit:{'b.ts':'export function foo() { return 1; }\n'}},
 del:{files:{'barrel.ts':`export * from './b';\n`,'use.ts':use,'b/index.ts':'export function foo() { return 1; }\n','b.ts':'export function foo() { return 1; }\n'},edit:{'b.ts':null}},
 rename:{files:{'barrel.ts':`export { bar as foo } from './b.js';\n`,'use.ts':use,'b.ts':'export function bar() { return 1; }\n'},edit:{'b.ts':'export function bar(x: number) { return x; }\n'},sym:'bar'},
 nsStar:{files:{'barrel.ts':`export * as ns from './b.js';\n`,'use.ts':`import { ns } from './barrel.js';\nexport function go() { return ns.foo(); }\n`},edit:{'b.ts':'export function foo() { return 1; }\n'}},
 inherited:{sym:'Base.run',files:{'base.ts':'export class Base { run() {} }\n','mid.ts':`import { Base } from './base.js';\nexport class Mid extends Base {}\n`,'use.ts':`import { Mid } from './mid.js';\nexport function go(m: Mid) { m.run(); }\n`},edit:{'base.ts':'export class Base { run(x: number) { return x; } }\n'}},
 inheritedNew:{sym:'Base.run',files:{'mid.ts':`import { Base } from './base.js';\nexport class Mid extends Base {}\n`,'use.ts':`import { Mid } from './mid.js';\nexport function go(m: Mid) { m.run(); }\n`},edit:{'base.ts':'export class Base { run(x: number) { return x; } }\n'}},
 chain:{sym:'Ctx.send',files:{'mid.ts':`import { Ctx } from './ctx.js';\nexport class App { get ctx(): Ctx { return null as never; } make(): Ctx { return null as never; } }\n`,'use.ts':`import { App } from './mid.js';\nexport function go(a: App) { a.make().send(); }\n`},edit:{'ctx.ts':'export class Ctx { send(x: number) { return x; } }\n'}},
 impl:{sym:'I',ask:'impl',files:{'mid.ts':`export * from './i.js';\n`,'use.ts':`import { I } from './mid.js';\nexport class C implements I { a() {} }\n`},edit:{'i.ts':'export interface I { a(): void }\n'}},
 defStar:{sym:'foo',files:{'mid.ts':`export { default } from './b.js';\n`,'use.ts':`import zed from './mid.js';\nexport function go() { zed(); }\n`},edit:{'b.ts':'export default function foo() { return 1; }\n'}},
 defAs:{sym:'foo',files:{'mid.ts':`export { default as zed } from './b.js';\n`,'use.ts':`import { zed } from './mid.js';\nexport function go() { zed(); }\n`},edit:{'b.ts':'export default function foo() { return 1; }\n'}},
 defVia:{sym:'foo',files:{'mid.ts':`export { zed as default } from './b.js';\n`,'use.ts':`import q from './mid.js';\nexport function go() { q(); }\n`},edit:{'b.ts':'function foo() { return 1; }\nexport { foo as zed };\n'}},
 defObj:{sym:'foo',files:{'use.ts':`import q from './b.js';\nexport function go() { q(); }\n`},edit:{'b.ts':'function foo() { return 1; }\nexport default foo;\n'}},
 defObjE:{sym:'foo',files:{'use.ts':`import q from './b.js';\nexport function go() { q(); }\n`,'b.ts':'function foo() { return 1; }\nexport default foo;\n'},edit:{'b.ts':'function foo(x: number) { return x; }\nexport default foo;\n'}},
 newDef:{sym:'Foo',files:{'use.ts':`import Q from './b.js';\nexport function go() { new Q(); }\n`,'b.ts':'export default class Foo { constructor() { console.log(1); } }\n'},edit:{'b.ts':'export default class Foo { constructor(x: number) { console.log(x); } }\n'}},
 newDefC:{sym:'Foo.constructor',files:{'use.ts':`import Q from './b.js';\nexport function go() { new Q(); }\n`,'b.ts':'export default class Foo { constructor() { console.log(1); } }\n'},edit:{'b.ts':'export default class Foo { constructor(x: number) { console.log(x); } }\n'}},
 require:{sym:'foo',files:{'use.js':`const q = require('./b');\nfunction go() { q(); }\n`,'b.js':'function foo() { return 1; }\nmodule.exports = foo;\n'},edit:{'b.js':'function foo(x) { return x; }\nmodule.exports = foo;\n'}},
};
const B='export class Base { run() {} }\n',M=`import { Base } from './base.js';\nexport class Mid extends Base {}\n`,U=`import { Mid } from './mid.js';\nexport function go(m: Mid) { m.run(); }\n`;
Object.assign(cases,{
 baseHeader:{sym:'Base.run',files:{'base.ts':B,'mid.ts':M,'use.ts':U},edit:{'base.ts':'export class Base<T = string> { run() {} }\n'}},
 baseHeader2:{sym:'Base.run',files:{'root.ts':'export class Root {}\n','base.ts':B,'mid.ts':M,'use.ts':U},edit:{'base.ts':`import { Root } from './root.js';\nexport class Base extends Root { run() {} }\n`}},
 baseHeaderSig:{sym:'Base.run',files:{'base.ts':B,'mid.ts':M,'use.ts':U},edit:{'base.ts':'export class Base { x = 1; run(a: string) {} }\n'}},
 baseMoved:{sym:'Base.run',files:{'base.ts':B,'mid.ts':M,'use.ts':U},edit:{'base.ts':`export { Base } from './base2.js';\n`,'base2.ts':B}},
 baseMovedStar:{sym:'Base.run',files:{'base.ts':B,'mid.ts':M,'use.ts':U},edit:{'base.ts':`export * from './base2.js';\n`,'base2.ts':B}},
 methodMovedUp:{sym:'Root.run',files:{'root.ts':'export class Root {}\n','base.ts':`import { Root } from './root.js';\nexport class Base extends Root { run() {} }\n`,'mid.ts':M,'use.ts':U},edit:{'root.ts':B.replace('Base','Root'),'base.ts':`import { Root } from './root.js';\nexport class Base extends Root { }\n`}},
 methodAddedUp:{sym:'Root.run',files:{'root.ts':'export class Root {}\n','base.ts':`import { Root } from './root.js';\nexport class Base extends Root { }\n`,'mid.ts':M,'use.ts':U},edit:{'root.ts':B.replace('Base','Root')}},
 midExt:{sym:'Base.run',files:{'base.ts':B,'mid.ts':`export class Mid {}\n`,'use.ts':U},edit:{'mid.ts':M}},
 midExt2:{sym:'Base.run',files:{'base.ts':B,'mid.ts':`export class Mid {}\n`,'mid2.ts':`import { Mid } from './mid.js';\nexport class Mid2 extends Mid {}\n`,'use.ts':U.replace(/Mid/g,'Mid2').replace('mid.js','mid2.js')},edit:{'mid.ts':M}},
 mapRenamed:{sym:'Ctx.send',files:{'ctx.ts':'export class Ctx { send() {} }\n','mid.ts':`import { Ctx } from './ctx.js';\nexport class App { make(): Ctx { return null as never; } }\n`,'use.ts':`import { App } from './mid.js';\nexport function go(a: App) { a.make().send(); }\n`},edit:{'ctx.ts':'export class Ctx<T = 1> { send() {} }\n'}},
 made:{sym:'Ctx.send',files:{'ctx.ts':'export class Ctx { send() {} }\n','mid.ts':`import { Ctx } from './ctx.js';\nexport const inst: Ctx = new Ctx();\n`,'use.ts':`import { inst } from './mid.js';\nexport function go() { inst.send(); }\n`},edit:{'ctx.ts':'export class Ctx<T = 1> { send() {} }\n'}},
 madeNew:{sym:'Ctx.send',files:{'mid.ts':`import { Ctx } from './ctx.js';\nexport const inst: Ctx = new Ctx();\n`,'use.ts':`import { inst } from './mid.js';\nexport function go() { inst.send(); }\n`},edit:{'ctx.ts':'export class Ctx<T = 1> { send() {} }\n'}},
 implAbove:{sym:'I',ask:'impl',files:{'i.ts':'export interface I { a(): void }\n','use.ts':`import { I as K } from './i.js';\nexport class C implements K { a() {} }\n`},edit:{'i.ts':'export interface I<T = 1> { a(): void }\n'}},
});
const only=process.argv.slice(2);let bad=0;
for(const [n,{files,edit,sym='foo',ask}] of Object.entries(cases)){if(only.length&&!only.includes(n))continue;
 const root=project(files);const c=cfg(root);await runIndex(c,{incremental:false});put(root,edit);
 const get=async db=>ask==='impl'?(await q.queryImplementors(db,sym)).map(x=>x.file_path):callers(db,sym);
 await runIndex(c,{incremental:true,edgeRepairBudgetMs:0});
 let a,w,pend;await withDb(c,async db=>{pend=await p(db);w=await helpers.resolveWaitingFilesFor({db,config:c},sym);a=await get(db);w=await helpers.pendingEdgeRepairsField({db,config:c},w)});
 await runIndex(c,{incremental:true});let inc;await withDb(c,async db=>inc=await get(db));
 await runIndex(c,{incremental:false});let f;await withDb(c,async db=>f=await get(db));
 const same=String(a)===String(f),s2=String(inc)===String(f);
 console.log(same&&s2?'ok ':'BAD',n,'pending',pend,same?'':JSON.stringify({asked:a,fields:w,full:f}),s2?'':'INC:'+JSON.stringify(inc)+JSON.stringify(f));
}
