import { project, mast, ask, show } from './lib.mjs';
const cases={
 consts:'export const a = 1, b = 2;\nexport const f = () => 1, g = () => 2;\nexport let x, y;\n',
 destr:'const o = { p: 1, q: [1] };\nexport const { p, q: [r] } = o;\n',
 ns:'export namespace N { export const z = 1 }\nexport enum E { A }\nexport declare namespace Q {}\nexport import P = N.z;\n',
 defaults:'export default { a: 1 };\n', defaultfn:'export default function () {}\n', defaultarrow:'export default () => 1;\n', defaultcls:'export default class { m() {} }\n',
 defname:'const k = 1; export default k;\n', aliasdef:'function k() {}\nexport { k as default };\n', aliasconst:'const k = 1, j = 2; class T {}\nexport { k as kk, j, T };\n',
 cjs:'exports.a = function () {};\nmodule.exports.b = 1;\nmodule.exports = { c() {} };\n',
 reexp:"export { u as v } from './consts';\nexport * from './ns';\nexport * as all from './destr';\nimport { a } from './consts'; export { a };\nimport * as nn from './ns'; export { nn };\nimport dd from './defaults'; export { dd };\n",
 types:'type A = 1; interface B {}\nexport type { A, B };\nexport abstract class C { protected m() {} private n() {} static s() {} }\n',
 eq:'function k() {}\nexport = k;\n', str:"export default './consts';\n",
};
const r=project(Object.fromEntries(Object.entries(cases).map(([k,v])=>[k+(k==='cjs'?'.js':'.ts'),v])));
mast(r,'index');
for(const k of Object.keys(cases)){const f=k+(k==='cjs'?'.js':'.ts');const e=ask(r,'mast_exports',{file_path:f});console.log(k.padEnd(12),typeof e==='string'?e.slice(0,300):JSON.stringify(e.exports.map(x=>x.name??x.symbol)),JSON.stringify({...e,exports:undefined}))}
