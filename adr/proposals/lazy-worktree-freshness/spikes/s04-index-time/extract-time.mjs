import { execFileSync } from 'node:child_process'; import { createHash } from 'node:crypto'; import { createRequire } from 'node:module';
const [m, root, props = '', field = ''] = process.argv.slice(2); const { extractFile } = await import(m + '/dist/ast/extract.js'); const P = createRequire(m + '/package.json')('tree-sitter');
for (const p of props.split(',').filter(Boolean)) { const d = Object.getOwnPropertyDescriptor(P.SyntaxNode.prototype, p); const k = Symbol(p); Object.defineProperty(P.SyntaxNode.prototype, p, { configurable: true, get() { const v = this[k]; if (v !== undefined) return v; return (this[k] = d.get.call(this)); } }); }
const fs = execFileSync('find', [root, '-name', '*.ts']).toString().trim().split('\n').sort(); const h = createHash('sha1'); let t = 0, bad = 0;
for (const f of fs) { const a = performance.now(); let r; try { r = extractFile(f, root, 3, 100, 3); } catch (e) { bad++; r = String(e.message); } t += performance.now() - a; h.update(JSON.stringify(r)); }
console.log(`${(t / 1000).toFixed(1)}s errors=${bad} out=${h.digest('hex').slice(0, 10)} rss=${(process.memoryUsage().rss / 1e6).toFixed(0)}MB memo=[${props}]`);
