#!/usr/bin/env node
// s68: for G12 callbacks passed to a.m(cb), what is the OUTER receiver (`items` in items.map(x => x.m()))
// and does it carry a written type? Syntax only; first call site `at` of each pair.
//   node outer-recv.mjs <g12c.jsonl> <vscode root> <mast repo root> <out.jsonl>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const [, , inPath, root, repo, outPath] = process.argv;
const ts = createRequire(path.join(repo, 'package.json'))('typescript');
const recs = fs.readFileSync(inPath, 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter((o) => o.kind === 'ok' && o.declKind === 'parameter' && o.outerForm === 'a.m(cb)');
const cache = new Map();
const sf = (f) => { if (!cache.has(f)) cache.set(f, ts.createSourceFile(f, fs.readFileSync(path.join(root, f), 'utf8'), ts.ScriptTarget.Latest, true)); return cache.get(f); };
const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isConstructorDeclaration(n);
const lookup = (from, name) => {
  for (let n = from.parent; n; n = n.parent) {
    if (isFn(n)) { const p = n.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === name); if (p) return { k: 'param', d: p }; }
    if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n)) for (const st of n.statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return { k: 'var', d };
  }
  return null;
};
const describe = (e, at) => {
  const t = (x) => x.getText().replace(/\s+/g, ' ').slice(0, 50);
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  if (ts.isAsExpression(e)) return { kind: 'cast', ann: t(e.type) };
  if (ts.isIdentifier(e)) { const l = lookup(at, e.text); if (!l) return { kind: 'ident, declaration not found' }; if (l.d.type) return { kind: l.k + ' annotated', ann: t(l.d.type) }; return { kind: l.k + ' un-annotated', init: l.d.initializer ? ts.SyntaxKind[l.d.initializer.kind] + ': ' + t(l.d.initializer) : 'none' }; }
  if (ts.isPropertyAccessExpression(e)) {
    if (e.expression.kind === ts.SyntaxKind.ThisKeyword) {
      const cls = (() => { for (let n = at; n; n = n.parent) if (ts.isClassLike(n)) return n; })();
      const m = cls?.members.find((m) => (ts.isPropertyDeclaration(m) || ts.isGetAccessor(m)) && m.name.getText() === e.name.text) ?? cls?.members.find((m) => ts.isConstructorDeclaration(m))?.parameters.find((p) => p.name.getText() === e.name.text);
      if (!m) return { kind: 'this.field, member not found in the class (inherited?)' };
      return m.type ? { kind: 'this.field annotated', ann: t(m.type) } : { kind: 'this.field un-annotated', init: m.initializer ? t(m.initializer) : 'none' };
    }
    return { kind: 'a.b (property of another value)', text: t(e) };
  }
  if (ts.isCallExpression(e)) return { kind: 'call result', text: t(e) };
  return { kind: ts.SyntaxKind[e.kind], text: t(e) };
};
const out = [];
for (const o of recs) {
  const file = o.at.slice(0, o.at.lastIndexOf(':')); const line = Number(o.at.slice(o.at.lastIndexOf(':') + 1));
  const s = sf(file); let found = null;
  const prefix = o.text.replace(/\s+/g, '').slice(0, 24);
  const visit = (n) => { if (found) return; if (ts.isCallExpression(n) && n.getText().replace(/\s+/g, '').startsWith(prefix) && Math.abs(s.getLineAndCharacterOfPosition(n.getStart()).line + 1 - line) <= 1) { found = n; return; } ts.forEachChild(n, visit); };
  visit(s);
  if (!found) { out.push({ pair: o.pair, cls: o.cls, recv: { kind: 'site not found' } }); continue; }
  let n = found; while (n && !(ts.isArrowFunction(n) || ts.isFunctionExpression(n))) n = n.parent;
  // the nearest enclosing callback that binds the receiver root; use the function whose parent is a call
  let fn = found; const wanted = o.recvText.split(/[.[(?!]/)[0];
  for (let p = found.parent; p; p = p.parent) if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parameters.some((q) => q.name.getText() === wanted)) { fn = p; break; }
  const outer = fn.parent;
  if (!outer || !ts.isCallExpression(outer) || !ts.isPropertyAccessExpression(outer.expression)) { out.push({ pair: o.pair, cls: o.cls, recv: { kind: 'outer call not found' } }); continue; }
  out.push({ pair: o.pair, cls: o.cls, outerName: o.outerName, paramIndex: o.paramIndex, recv: describe(outer.expression.expression, outer) });
}
fs.writeFileSync(outPath, out.map((o) => JSON.stringify(o)).join('\n') + '\n');
console.log('records', out.length);
