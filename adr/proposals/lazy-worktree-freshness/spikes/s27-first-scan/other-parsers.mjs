// usage: other-parsers.mjs <folder with oxc-parser and @swc-next/core installed> <built mast> <vscode checkout>
// How fast are other parsers on the same files, tree walked, and what is left of a file with a syntax error?
import { createRequire } from 'node:module'; import { pathToFileURL } from 'node:url'; import { readFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process';
const [pkg, mast, repo] = process.argv.slice(2); const r = createRequire(pkg + '/package.json');
const load = async (n) => { try { return await import(pathToFileURL(r.resolve(n)).href); } catch (e) { console.log(n, 'does not load:', e.message.slice(0, 160)); } };
const oxc = await load('oxc-parser'), swc = await load('@swc-next/core'); const { parseSource } = await import(mast + '/dist/ast/parser.js'); const { extractFile } = await import(mast + '/dist/ast/extract.js');
const files = execFileSync('git', ['-C', repo, 'ls-files', 'src/vs/*.ts'], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim().split('\n').filter((_, i) => i % 40 === 0);
const src = files.map((f) => [f, readFileSync(repo + '/' + f, 'utf8')]); const kb = src.reduce((n, [, s]) => n + s.length, 0) / 1024;
let sink = 0; const walk = (n) => { if (n && typeof n === 'object') { sink++; for (const k in n) walk(n[k]); } }; const walkTs = (n) => { sink++; for (const c of n.children) walkTs(c); };
const ways = { 'tree-sitter + copy, walked': (f, s) => walkTs(parseSource(s, '.ts').rootNode), 'mast extraction, whole': (f) => extractFile(repo + '/' + f, repo, 3, 200, 3) };
if (oxc) { ways['oxc, walked'] = (f, s) => walk(oxc.parseSync(f, s).program); if (oxc.rawTransferSupported?.()) ways['oxc raw transfer, walked'] = (f, s) => walk(oxc.parseSync(f, s, { rawTransfer: true }).program); }
if (swc) ways['swc-next, walked'] = (f, s) => walk(swc.parseSync(s, { filename: f }).program);
console.log(files.length, 'files', kb.toFixed(0), 'KB'); const t = {};
for (let k = 0; k < 6; k++) for (const [n, w] of k % 2 ? Object.entries(ways).reverse() : Object.entries(ways)) { const a = performance.now(); try { for (const [f, s] of src) w(f, s); } catch (e) { t[n] = [NaN]; console.log(n, e.message.slice(0, 120)); delete ways[n]; continue; } if (k) (t[n] ??= []).push(performance.now() - a); }
for (const [n, a] of Object.entries(t)) console.log(n.padEnd(30), (a.sort((x, y) => x - y)[a.length >> 1] / kb).toFixed(3), 'ms/KB');
const broken = { 'unfinished call': 'export function a() { return 1; }\nexport function b() { a( }\nexport function c() { return a(); }\n', 'missing brace': 'export function a() { return 1; }\nexport function b() { if (x) { a();\n}\nexport function c() { return a(); }\n', 'half a member': 'class K { m() { return this. } n() { return 2; } }\nexport const z = new K();\n', 'const with no value': 'export const q = ;\nexport function d() { return 3; }\n' };
for (const [n, s] of Object.entries(broken)) { const top = (p) => p?.program?.body?.length ?? 'none';
  const at = (f) => { try { return f(); } catch (e) { return 'throws ' + e.message.slice(0, 40); } };
  console.log(n.padEnd(20), 'top-level statements: tree-sitter', parseSource(s, '.ts').rootNode.namedChildren.length, '| oxc', oxc && at(() => top(oxc.parseSync('a.ts', s))), '| swc-next', swc && at(() => top(swc.parseSync(s, { filename: 'a.ts' })))); }
