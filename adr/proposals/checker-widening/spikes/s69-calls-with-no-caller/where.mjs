#!/usr/bin/env node
// Spike s69 (R-15): what holds the calls that have no caller row in mast, and how many name something the repo declares.
//   node where.mjs <root> <graph.db> [path prefix]
// Syntax only (TypeScript's parser, no checker). "names a symbol" = the called name, or the class of `new X()`, is the
// name of a function/class/method row somewhere in the index: an UPPER BOUND on edges, not a count of them.
import { createRequire } from 'node:module'; import { readFileSync } from 'node:fs'; import { join } from 'node:path';
const require = createRequire(new URL('../../../../../package.json', import.meta.url)); const ts = require('typescript'); const Database = require('better-sqlite3');
const [, , root, dbPath, prefix = ''] = process.argv; const db = new Database(dbPath, { fileMustExist: true });
const files = db.prepare('select id, path from files').all().filter((f) => /\.[cm]?tsx?$/.test(f.path) && f.path.startsWith(prefix));
const names = new Set(db.prepare("select name from symbols where kind in ('function','class','method')").all().map((r) => r.name.split('.').pop()));
const rows = new Map(); const isTest = (p) => /(^|\/)(tests?|__tests__)\/|\.(test|spec)\./.test(p);
const isFn = (n) => n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
const holder = (st) => {
  if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) return null;
  if (ts.isVariableStatement(st)) return st.declarationList.declarations.some((d) => isFn(d.initializer)) ? null : st.declarationList.declarations.every((d) => ts.isIdentifier(d.name)) ? 'top-level variable, named' : 'top-level variable, destructured';
  if (ts.isExpressionStatement(st)) return 'expression statement';
  if (ts.isExportAssignment(st)) return 'export default <expression>';
  if (ts.isModuleDeclaration(st)) return 'namespace or module block';
  return 'other statement (if, for, enum ...)';
};
for (const f of files) {
  let text; try { text = readFileSync(join(root, f.path), 'utf8'); } catch { continue; }
  const sf = ts.createSourceFile(f.path, text, ts.ScriptTarget.Latest, false, f.path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  for (const st of sf.statements) {
    const h = holder(st); if (h === null) continue; const key = `${h}${isTest(f.path) ? ' | test file' : ''}`;
    const r = rows.get(key) ?? { statements: 0, calls: 0, named: 0, top: new Map() }; rows.set(key, r); r.statements++;
    const visit = (n) => {
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) { r.calls++; const e = n.expression; const name = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null;
        if (name !== null && names.has(name)) { r.named++; r.top.set(name, (r.top.get(name) ?? 0) + 1); } }
      ts.forEachChild(n, visit); };
    visit(st);
  }
}
console.log(`${files.length} TypeScript files`);
for (const [k, r] of [...rows].sort((a, b) => b[1].calls - a[1].calls)) console.log(`${String(r.calls).padStart(7)} calls ${String(r.named).padStart(7)} name a symbol ${String(r.statements).padStart(6)} statements  ${k}\n${' '.repeat(12)}${[...r.top].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, c]) => `${n} ${c}`).join(', ')}`);
