import { project, withServer, B, put } from './lib.mjs';
const forms = {
 anonFn: `export default function () { return 2; }\n`, anonClass: `export default class { m() {} }\n`, anonObj: `export default { a: 1, run() { return 1; } };\n`, arrowDefault: `export default () => 3;\n`, callDefault: `export default defineConfig({ plugins: [] });\n`,
 namedDefault: `export default function main() {}\n`, idDefault: `const app = make();\nexport default app;\n`, asDefault: `function f1() {}\nexport { f1 as default };\n`,
 later: `const one = 1;\nfunction two() {}\nclass Three {}\ninterface Four { x: number }\ntype Five = string;\nexport { one, two, Three };\nexport type { Four, Five };\n`,
 multi: `export const a1 = 1, b1 = 2;\n`, destruct: `const o = { p: 1, q: 2 };\nexport const { p, q: renamed } = o;\nexport const [first, second] = [1, 2];\n`,
 let1: `export let count = 0;\nexport var old = 1;\n`, enum1: `export enum Color { Red }\nexport const enum Size { S }\n`, ns: `export namespace NS { export function inner() {} }\nexport declare module Mo { }\n`,
 abs: `export abstract class Base { abstract go(): void }\n`, gen: `export function* g() { yield 1; }\nexport async function* ag() { yield 1; }\n`,
 overload: `export function ov(a: string): string;\nexport function ov(a: number): number;\nexport function ov(a: any) { return a; }\n`,
 zodLike: `export const User = z.object({ id: z.string() });\nexport type User = z.infer<typeof User>;\n`,
 ifaceClass: `export interface Foo { a: number }\nexport class Foo { b() {} }\n`,
 barrelNamed: `export { fnA, fnB as fnC } from './later.js';\n`, barrelStar: `export * from './later.js';\n`, barrelNs: `export * as later from './later.js';\n`, barrelType: `export type { Four } from './later.js';\n`, mixed: `export * from './later.js';\nexport function own() {}\n`, importExport: `import { one } from './later.js';\nexport { one };\n`,
 assign: `function eq() {}\nexport = eq;\n`,
};
const files = Object.fromEntries(Object.entries(forms).map(([k, v]) => [`src/${k}.ts`, v]));
files['src/cjs.js'] = `function helper() {}\nmodule.exports = { helper };\nexports.other = function () {};\n`;
const repo = project(files);
await withServer({ build: process.env.B2 ?? B, repo }, async ({ ask }) => {
  for (const f of Object.keys(files)) { const r = await ask('mast_exports', { file_path: f }); console.log(f.padEnd(22), files[f].replace(/\n/g, ' ⏎ ').slice(0, 170), '\n      =>', r.failed ? r.text : r.body.exports.map((e) => `${e.name}[${e.kind}] ${JSON.stringify(e.signature).slice(0, 90)}`).join(' | ') || 'NOTHING', JSON.stringify({ ...r.body, exports: undefined, _stats: undefined, file_path: undefined }), r.notes.length ? r.notes : ''); }
  for (const q of ['anonFn', 'anonClass', 'arrowDefault', 'callDefault']) console.log('search', q, (await ask('mast_search', { query: q })).body.results.map((x) => x.file_path + ':' + x.symbol_name));
});
