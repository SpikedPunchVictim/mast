// Random scope/type programs for oracle.mjs. node gen.mjs seed files > cases/rN.txt
let seed=+process.argv[2]||1;const N=+process.argv[3]||60;const js=process.argv[4]==='js';
const rnd=n=>{seed=(Math.imul(seed,1103515245)+12345)&0x7fffffff;return (seed>>>8)%n};const pick=a=>a[rnd(a.length)];
const lib=`export class A { m(): B { return new B() } k(): this { return this } static s(): A { return new A() } b: B = new B(); bs: B[] = []; pb: Promise<B> = null as any; on(cb: (b: B, a: A) => void): void {} }
export class B { m(): A { return new A() } k(): B { return this } static s(): B { return new B() } a: A = new A(); as: A[] = []; pa: Promise<A> = null as any; on(cb: (a: A) => void): void {} }
export class C extends A { m(): B { return super.m() } c: C[] = [] }
export function f(): A { return new A() }
export function g(cb: (a: A, b: B) => void): B { return new B() }
export async function h(): Promise<A> { return new A() }
export function p(o: { cb: (b: B) => void; dep: A }): C { return new C() }
export const va: A = new A();
export const vb = new B();
`;
const T=['A','B','C','A[]','B[]','Promise<A>','Promise<B>','any','A | B','B | undefined','typeof A','() => B','(a: A) => void','{ a: A; f: () => B }','Partial<B>','Map<string, A>','T','Readonly<A>'];
const V=['a','b','c','f','g','va','vb','x'];const M=['m','k','m','on'];const ty=()=>js?'':': '+pick(T);
const inScope=()=>pick([...V,'A','B','this']);
function expr(d){const r=rnd(20);const e=()=>d>2?pick(V):expr(d+1);
 switch(r){case 0:case 1:return `new ${pick(['A','B','C'])}()`;case 2:return `f()`;case 3:return `${pick(['A','B','C'])}.s()`;case 4:return `${pick(V)}.${pick(['b','a','bs','as'])}`;case 5:return `${pick(V)}.${pick(['m','k'])}()`;
 case 6:return js?`(${e()})`:`(${e()} as ${pick(['A','B','any'])})`;case 7:return `await ${pick(['h()','x','a',e()])}`;case 8:return `g((${pick(V)}, ${'q'}) => { ${call(d+1)} })`;case 9:return `${e()} ?? ${e()}`;case 10:return `c ? ${e()} : ${e()}`;case 11:return `(${pick(V)}${rnd(2)?ty():''}) => ${callE(d+1)}`;case 12:return `{ ${pick(['a','b'])}: ${e()}, ${pick(['f','m'])}() { ${call(d+1)} } }`;case 13:return `[${e()}, ${e()}]`;case 14:return 'this';case 15:return `${pick(V)}[0]`;
 default:return pick(V)}}
function callE(d){const r=rnd(12);const v=pick([...V,...V,'this','A','B']);switch(r){case 0:return `${v}.${pick(['b','a'])}.${pick(['m','k'])}()`;case 1:return `${v}?.${pick(['m','k'])}()`;case 2:return `${v}.${pick(['m','k'])}().${pick(['m','k'])}()`;case 3:return `f().${pick(['m','k'])}()`;case 4:return `f()`;case 5:return `${v}.on((${pick(V)}) => { ${call(d+1)} })`;case 6:return `${v}.${pick(['bs','as'])}.${pick(['forEach','map','find'])}((${pick(V)}) => { ${call(d+1)} })`;case 7:return `p({ cb: (${pick(V)}) => { ${call(d+1)} }, dep: ${pick(V)} })`;case 8:return `${v}.${pick(['pa','pb'])}.then((${pick(V)}) => ${v}.m())`;default:return `${v}.${pick(['m','k'])}()`}}
function call(d){return d>4?`${pick(V)}.m();`:callE(d)+';'}
function stmt(d){const r=rnd(24);const v=pick(V);const kw=pick(['const','const','let','var']);const blk=()=>`{ ${block(d+1)} }`;if(d>4)return call(d);
 switch(r){case 0:case 1:case 2:return `${kw} ${v}${rnd(3)?'':ty()} = ${expr(d)};`;case 3:return `const { ${pick(['a','b'])}${rnd(2)?': '+v:''} } = ${expr(d)};`;case 4:return `const [${v}] = ${expr(d)};`;case 5:return `for (const ${v} of ${pick(V)}.${pick(['bs','as'])}) ${blk()}`;case 6:return blk();case 7:return `if (${pick(V)} instanceof ${pick(['A','B'])}) ${blk()}`;case 8:return `function ${pick(['f','g','x'])}(${v}${ty()}) ${blk()}`;case 9:return `try ${blk()} catch (${v}) ${blk()}`;case 10:return `${v} = ${expr(d)};`;case 11:return `class ${pick(['A','B','x'])} { m() ${blk()} k() { this.m(); } }`;case 12:return `(function (${v}${ty()}) ${blk()})(${expr(d)});`;case 13:return `const ${v} = (${pick(V)}${rnd(2)?ty():''}) => ${blk()};`;case 14:return `switch (1 as any) { case 1: ${stmt(d+1)} default: ${call(d)} }`.replace(js?/ as any/:/$^/,'');case 15:return `let ${v}${ty()};`;
 default:return call(d)}}
function block(d){return Array.from({length:1+rnd(4)},()=>stmt(d)).join(' ')}
const out=[`=== rand${process.argv[2]}`,`--- lib.ts`,lib];
for(let i=0;i<N;i++){const gen=!js&&rnd(4)===0?`<${pick(['T','A','T extends B'])}>`:'';const ps=[...new Set([pick(V),pick(V)])].map(v=>v+ty()).join(', ');out.push(`--- u${i}.${js?'js':'ts'}`,"import { A, B, C, f, g, h, p, va, vb } from './lib';",...(rnd(3)?[]:[`const ${pick(['a','b','c','x'])}${ty()} = ${expr(1)};`]),`export async function t1${gen}(${ps}) {\n${block(0).replace(/; /g,';\n')}\n}`,`export class K extends ${pick(['A','B','Object'])} {\n  ${rnd(2)?`x${ty()} = ${expr(1)};`:''}\n  constructor(${js?'':pick(['private ','public ',''])}q${js?'':': '+pick(['A','B','C'])}) {\n super(); }\n  async t2${gen}(${ps}) {\n${block(0).replace(/; /g,';\n')}\nthis.x.m();\nthis.q.m();\n}\n}`)}
console.log(out.join('\n'));
