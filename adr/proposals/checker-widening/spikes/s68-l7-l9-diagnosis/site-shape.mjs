#!/usr/bin/env node
// s68: read the first call site of each pair in the source and describe the receiver: the leftmost identifier, where it is declared
// (parameter / const / let / for-of / import / class member / not found), what a const is initialised with, and the member chain.
//   node site-shape.mjs <jsonl with at,text> <vscode root> <mast repo root> <out.jsonl> [filter-js]
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const [, , inPath, root, repo, outPath, flt] = process.argv;
const ts = createRequire(path.join(repo, 'package.json'))('typescript');
const f = flt ? new Function('o', 'return ' + flt) : () => true;
const recs = fs.readFileSync(inPath, 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter(f);
const cache = new Map(); const sf = (p) => { if (!cache.has(p)) cache.set(p, ts.createSourceFile(p, fs.readFileSync(path.join(root, p), 'utf8'), ts.ScriptTarget.Latest, true)); return cache.get(p); };
const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n);
const unwrap = (e) => { while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) && false) e = e.expression; return e; };
const out = [];
for (const r of recs) {
  const file = r.at.slice(0, r.at.lastIndexOf(':')); const line = Number(r.at.slice(r.at.lastIndexOf(':') + 1)); const s = sf(file);
  const prefix = r.text.replace(/\s+/g, '').slice(0, 24); let call = null;
  const visit = (n) => { if (call) return; if (ts.isCallExpression(n) && Math.abs(s.getLineAndCharacterOfPosition(n.getStart()).line + 1 - line) <= 1 && n.getText().replace(/\s+/g, '').startsWith(prefix)) { call = n; return; } ts.forEachChild(n, visit); };
  visit(s);
  const o = { pair: r.pair, at: r.at, cause: r.cause, callee: r.callee, shape: r.shape };
  if (!call || !ts.isPropertyAccessExpression(call.expression)) { o.rd = call ? 'callee not a property access' : 'site not found'; out.push(o); continue; }
  // chain: walk the receiver
  let e = call.expression.expression; const steps = [];
  for (;;) { e = unwrap(e); if (ts.isPropertyAccessExpression(e)) { steps.unshift('.' + e.name.text + (e.questionDotToken ? '?' : '')); e = e.expression; } else if (ts.isCallExpression(e)) { steps.unshift('()'); e = e.expression; } else if (ts.isElementAccessExpression(e)) { steps.unshift('[]'); e = e.expression; } else if (ts.isAwaitExpression(e)) { steps.unshift('await'); e = e.expression; } else if (ts.isAsExpression(e)) { steps.unshift('as ' + e.type.getText().slice(0, 20)); e = e.expression; } else break; }
  o.chain = steps.map((x) => (x[0] === '.' ? '.m' : x.startsWith('as') ? 'as' : x)).join(''); o.headKind = ts.SyntaxKind[e.kind];
  if (e.kind === ts.SyntaxKind.ThisKeyword) { o.rd = 'this'; out.push(o); continue; }
  if (!ts.isIdentifier(e)) { out.push({ ...o, rd: 'head ' + ts.SyntaxKind[e.kind] }); continue; }
  const name = e.text; o.head = name;
  let decl = null, kind = null;
  for (let n = call; n && !decl; n = n.parent) {
    if (isFn(n)) { const p = n.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === name); if (p) { decl = p; kind = 'param' + (p.type ? ' annotated' : p.initializer ? ' default' : ' un-annotated'); } else for (const p of n.parameters) if (ts.isObjectBindingPattern(p.name) && p.name.elements.some((x) => x.name.getText() === name)) { decl = p; kind = 'param destructured'; } }
    if (!decl && (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n) || ts.isCaseClause(n))) for (const st of n.statements) { if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) { if (ts.isIdentifier(d.name) && d.name.text === name) { decl = d; kind = (st.declarationList.flags & ts.NodeFlags.Const ? 'const' : 'let/var') + (d.type ? ' annotated' : ' un-annotated'); } else if (!ts.isIdentifier(d.name) && d.name.getText().includes(name)) { decl = d; kind = 'destructured ' + (st.declarationList.flags & ts.NodeFlags.Const ? 'const' : 'let/var'); } } if (ts.isImportDeclaration(st) && st.importClause) { const b = st.importClause.namedBindings; if (b && ts.isNamespaceImport(b) && b.name.text === name) { decl = st; kind = 'import * as ns'; } else if (b && ts.isNamedImports(b) && b.elements.some((x) => x.name.text === name)) { decl = st; kind = 'named import'; } else if (st.importClause.name?.text === name) { decl = st; kind = 'default import'; } } if (ts.isFunctionDeclaration(st) && st.name?.text === name) { decl = st; kind = 'function declared'; } if (ts.isClassDeclaration(st) && st.name?.text === name) { decl = st; kind = 'class declared'; } if (ts.isModuleDeclaration(st) && st.name.text === name) { decl = st; kind = 'namespace declared'; } if (ts.isEnumDeclaration(st) && st.name.text === name) { decl = st; kind = 'enum'; } }
    if (!decl && (ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isForStatement(n)) && n.initializer && ts.isVariableDeclarationList(n.initializer)) for (const d of n.initializer.declarations) if (d.name.getText().includes(name)) { decl = d; kind = ts.isForOfStatement(n) ? 'for-of var' : ts.isForInStatement(n) ? 'for-in var' : 'for var'; }
    if (!decl && ts.isCatchClause(n) && n.variableDeclaration?.name.getText() === name) { decl = n; kind = 'catch var'; }
  }
  o.rd = kind ?? 'not found';
  if (decl && ts.isVariableDeclaration(decl) && decl.initializer) { let i = decl.initializer; const asT = []; while (ts.isAsExpression(i) || ts.isParenthesizedExpression(i) || ts.isNonNullExpression(i) || ts.isTypeAssertionExpression?.(i) || ts.isAwaitExpression(i)) { if (ts.isAsExpression(i)) asT.push('as'); if (ts.isAwaitExpression(i)) asT.push('await'); i = i.expression; } o.init = asT.concat(ts.isCallExpression(i) ? 'call' : ts.isNewExpression(i) ? 'new' : ts.isElementAccessExpression(i) ? 'elem' : ts.isPropertyAccessExpression(i) ? (i.expression.kind === ts.SyntaxKind.ThisKeyword ? 'this.p' : 'prop') : i.kind === ts.SyntaxKind.ThisKeyword ? 'this' : ts.isIdentifier(i) ? 'ident' : ts.isObjectLiteralExpression(i) ? 'objlit' : ts.isArrowFunction(i) ? 'arrow' : ts.isConditionalExpression(i) || ts.isBinaryExpression(i) ? 'cond/bin' : ts.SyntaxKind[i.kind]).join('+'); o.initText = i.getText().replace(/\s+/g, ' ').slice(0, 60); }
  out.push(o);
}
fs.writeFileSync(outPath, out.map((o) => JSON.stringify(o)).join('\n') + '\n'); console.log('records', out.length);
