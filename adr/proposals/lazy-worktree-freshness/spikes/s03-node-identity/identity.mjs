// Extract every file twice: with the binding's wrapper cache, and with it off, so that no two reads of a node return one object.
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
const [m, root, label, shard = '0/1'] = process.argv.slice(2); const [k, n] = shard.split('/').map(Number);
const { extractFile } = await import(m + '/dist/ast/extract.js'); const Parser = createRequire(m + '/package.json')('tree-sitter');
const proto = Parser.Tree?.prototype ?? Object.getPrototypeOf(new Parser().constructor.Tree ?? {}); const on = [proto._cacheNode, proto._cacheNodes]; if (!on[0]) throw new Error('no cache hook');
const off = () => { proto._cacheNode = () => {}; proto._cacheNodes = () => {}; }; const restore = () => { [proto._cacheNode, proto._cacheNodes] = on; };
const files = execFileSync('find', [root, '-name', '*.ts', '-not', '-path', '*/node_modules/*', '-not', '-path', '*/dist/*', '-size', '-400k']).toString().trim().split('\n').sort().filter((_, i) => i % n === k);
let done = 0, differ = 0, lost = 0, gained = 0; const shown = []; const end = Date.now() + 55000;
const read = (f) => { try { return extractFile(f, root, 3, 100, 3); } catch (e) { return { edges: [], err: String(e.message).slice(0, 80) }; } };
for (const f of files) { if (Date.now() > end) break; restore(); const a = read(f); off(); const b = read(f); done++;
  if (JSON.stringify(a) !== JSON.stringify(b)) { differ++; const A = new Set(a.edges.map((e) => JSON.stringify(e))), B = new Set(b.edges.map((e) => JSON.stringify(e))); const l = [...A].filter((x) => !B.has(x)), g = [...B].filter((x) => !A.has(x)); lost += l.length; gained += g.length; if (shown.length < 3) shown.push(`${f.slice(root.length)} -${l.length} +${g.length} ${(l[0] ?? g[0] ?? 'not edges').slice(0, 230)}`); } }
console.log(`${label} ${shard}: ${done}/${files.length} files, ${differ} differ, edges lost ${lost} gained ${gained}`); for (const s of shown) console.log('   ', s);
