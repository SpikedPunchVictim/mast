// What `mast_exports` (and the project skeleton) leave out of a file's exports without saying so.
import { project, mast, ask, show } from './lib.mjs';
const src={
 'impl.ts':'export function one() { return 1; }\nexport class Two {}\n',
 'index.ts':"export { one } from './impl';\nexport { Two as Second } from './impl';\nexport * from './more';\nexport * as ns from './impl';\n",
 'viaImport.ts':"import { one } from './impl';\nexport { one };\n",
 'more.ts':'export const LIMIT = 10, TIMEOUT = 20;\nexport const enc = () => 1, dec = () => 2;\n',
 'pattern.ts':'const o = { p: 1, q: 2 };\nexport const { p, q } = o;\n',
 'space.ts':'export namespace Geo { export const pi = 3; }\n',
 'handler.ts':'export default async function (req: unknown) { return req; }\n',
 'config.ts':"export default { name: 'zebra', run() { return 1; } };\n",
 'page.ts':"const Page = () => 1;\nexport default Page;\n",
 'store.ts':"declare const create: any;\nconst useStore = create();\nexport default useStore;\nexport { useStore as store };\n",
};
const r=project(src); mast(r,'index');
for(const f of Object.keys(src)){const e=ask(r,'mast_exports',{file_path:f});const {_stats,...rest}=e;console.log(f.padEnd(14),JSON.stringify(rest.exports.map(x=>x.name)),Object.keys(rest).filter(k=>k!=='exports'&&k!=='file_path').join())}
show('skeleton',JSON.stringify(ask(r,'mast_project_skeleton',{})).slice(0,2500));
show('signature handler',JSON.stringify(ask(r,'mast_signature',{symbol:'handler'})));
show('search handler',JSON.stringify(ask(r,'mast_search',{query:'handler'})).slice(0,500));
show('search zebra',JSON.stringify(ask(r,'mast_search',{query:'zebra'})).slice(0,500));
