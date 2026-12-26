const { createRequire } = require('node:module'); const [,, mast, repo, step] = process.argv; const req = createRequire(mast + '/package.json'); const Parser = req('tree-sitter'); const TS = req('tree-sitter-typescript').typescript;
const { execFileSync } = require('node:child_process'); const { readFileSync } = require('node:fs');
const files = execFileSync('git', ['-C', repo, 'ls-files', 'src/**/*.ts'], { maxBuffer: 1e9 }).toString().split('\n').filter(Boolean).filter((_, i) => i % Number(step) === 0).map((f) => readFileSync(repo + '/' + f, 'utf8')); const p = new Parser(); p.setLanguage(TS); const kb = files.reduce((a, t) => a + t.length, 0) / 1024;
const parse = (t) => p.parse((i) => t.slice(i, i + 32768));
class N { constructor(type, start, end, field, parent) { this.type = type; this.startIndex = start; this.endIndex = end; this.field = field; this.parent = parent; this.children = []; } }
let nodes = 0;
function copy(tree) { const c = tree.walk(); const root = new N(c.nodeType, c.startIndex, c.endIndex, null, null); nodes++; let at = root; if (!c.gotoFirstChild()) return root;
  for (;;) { const n = new N(c.nodeType, c.startIndex, c.endIndex, c.currentFieldName, at); nodes++; at.children.push(n); if (c.gotoFirstChild()) { at = n; continue; } while (!c.gotoNextSibling()) { if (at === root) return root; c.gotoParent(); at = at.parent; } } }
for (const run of [0, 1]) { let a = 0, b = 0; nodes = 0; for (const t of files) { let s = performance.now(); const tree = parse(t); a += performance.now() - s; s = performance.now(); copy(tree); b += performance.now() - s; } console.log(files.length, 'files', Math.round(kb), 'KB', nodes, 'nodes: parse', (a / kb).toFixed(3), 'copy', (b / kb).toFixed(3), 'ms/KB', (b * 1000 / nodes).toFixed(2), 'us/node'); }
