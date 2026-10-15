#!/usr/bin/env node
// s68: for the G12 records still lacking (callback parameter receivers), read the call site in the vscode source and
// say what the callback is passed to (the outer call), and what the receiver's root is.
//   node callback-classify.mjs <cur-pairs.jsonl> <vscode root> <mast repo root (for typescript)> <out.jsonl>
// Syntax only (typescript createSourceFile, no checker). Heuristic: first call site `at` of each pair, call found by line + text prefix.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const [, , inPath, root, repo, outPath] = process.argv;
const ts = createRequire(path.join(repo, 'package.json'))('typescript');
const recs = fs.readFileSync(inPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.group === 'G12');
const cache = new Map();
const sf = (f) => { if (!cache.has(f)) { const t = fs.readFileSync(path.join(root, f), 'utf8'); cache.set(f, ts.createSourceFile(f, t, ts.ScriptTarget.Latest, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)); } return cache.get(f); };
const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n) || ts.isConstructorDeclaration(n);
const rootIdent = (e) => { while (true) { if (ts.isIdentifier(e)) return e; if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = e.expression; else if (ts.isCallExpression(e)) e = e.expression; else if (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression; else if (ts.isAwaitExpression(e)) e = e.expression; else return null; } };
const LIB = new Set(['then','catch','finally','map','filter','forEach','reduce','some','every','find','findIndex','flatMap','sort','sortBy','toSorted','findLast','reduceRight','replace','replaceAll','from','race','all','allSettled','mapValues','setTimeout','setInterval']);
const out = []; const miss = [];
for (const r of recs) {
  const file = r.at.slice(0, r.at.lastIndexOf(':')); const line = Number(r.at.slice(r.at.lastIndexOf(':') + 1));
  const s = sf(file); const prefix = r.text.replace(/\s+/g, '').slice(0, 24);
  let found = null;
  const visit = (n) => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const ln = s.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      const ln2 = s.getLineAndCharacterOfPosition(n.expression.getEnd()).line + 1;
      if ((ln === line || ln2 === line) && n.getText().replace(/\s+/g, '').startsWith(prefix)) { found = n; return; }
    }
    ts.forEachChild(n, visit);
  };
  visit(s);
  if (!found) { miss.push(r.pair); out.push({ pair: r.pair, kind: 'site-not-found' }); continue; }
  const recv = ts.isPropertyAccessExpression(found.expression) ? found.expression.expression : found.expression;
  const id = rootIdent(recv);
  const o = { pair: r.pair, shape: r.card_shape.replace('call written as ', ''), root: r.root, callee: r.pair.split(' > ')[1].split(':').pop(), recvText: recv.getText().slice(0, 40) };
  if (!id) { o.kind = 'no-root-ident'; out.push(o); continue; }
  // find the declaration of id by walking up
  let n = found, decl = null, fnOf = null;
  while (n && !decl) {
    n = n.parent; if (!n) break;
    if (isFn(n)) { const p = n.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === id.text); if (p) { decl = p; fnOf = n; } }
    if (!decl && (ts.isBlock(n) || ts.isSourceFile(n) || ts.isCaseClause(n) || ts.isModuleBlock(n))) {
      for (const st of n.statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === id.text) decl = d;
    }
    if (!decl && (ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isForStatement(n)) && n.initializer && ts.isVariableDeclarationList(n.initializer)) for (const d of n.initializer.declarations) if (ts.isIdentifier(d.name) && d.name.text === id.text) decl = d;
  }
  if (!decl) { o.kind = 'decl-not-found'; out.push(o); continue; }
  o.declKind = ts.isParameter(decl) ? 'parameter' : 'variable';
  if (ts.isParameter(decl)) {
    o.annotated = decl.type !== undefined; o.defaulted = decl.initializer !== undefined; o.fnKind = ts.SyntaxKind[fnOf.kind];
    o.paramIndex = fnOf.parameters.indexOf(decl); o.nParams = fnOf.parameters.length;
    // what is the function passed to?
    let p = fnOf.parent;
    while (ts.isParenthesizedExpression(p)) p = p.parent;
    if (ts.isCallExpression(p) && p.arguments.includes(fnOf)) {
      const c = p.expression; o.passedTo = 'call arg ' + p.arguments.indexOf(fnOf);
      if (ts.isPropertyAccessExpression(c)) { o.outerName = c.name.text; o.outerForm = 'a.m(cb)'; o.outerRecv = c.expression.getText().slice(0, 40); }
      else if (ts.isIdentifier(c)) { o.outerName = c.text; o.outerForm = 'f(cb)'; }
      else { o.outerName = c.getText().slice(0, 30); o.outerForm = 'other(cb)'; }
    } else if (ts.isNewExpression(p) && p.arguments?.includes(fnOf)) { o.passedTo = 'new arg'; o.outerName = p.expression.getText().slice(0, 30); o.outerForm = 'new X(cb)'; }
    else if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.parent)) { o.passedTo = 'object literal property ' + p.name.getText(); o.outerForm = 'object-literal'; const ol = p.parent; const q = ol.parent; o.outerName = p.name.getText(); o.objParent = ts.SyntaxKind[q.kind]; if (ts.isCallExpression(q)) o.outerCallee = q.expression.getText().slice(0, 40); if (ts.isVariableDeclaration(q)) o.objTyped = q.type !== undefined; }
    else if (ts.isMethodDeclaration(fnOf) && ts.isObjectLiteralExpression(fnOf.parent)) { o.passedTo = 'object literal method ' + fnOf.name.getText(); o.outerForm = 'object-literal'; o.outerName = fnOf.name.getText(); const q = fnOf.parent.parent; o.objParent = ts.SyntaxKind[q.kind]; if (ts.isCallExpression(q)) o.outerCallee = q.expression.getText().slice(0, 40); if (ts.isVariableDeclaration(q)) o.objTyped = q.type !== undefined; }
    else if (ts.isVariableDeclaration(p)) { o.passedTo = 'variable initializer'; o.outerForm = 'var'; o.outerName = p.name.getText(); o.objTyped = p.type !== undefined; }
    else if (ts.isBinaryExpression(p)) { o.passedTo = 'assignment'; o.outerForm = 'assign'; o.outerName = p.left.getText().slice(0, 30); }
    else if (ts.isPropertyDeclaration(p)) { o.passedTo = 'class property initializer'; o.outerForm = 'prop'; o.outerName = p.name.getText(); o.objTyped = p.type !== undefined; }
    else if (ts.isMethodDeclaration(fnOf) || ts.isFunctionDeclaration(fnOf) || ts.isConstructorDeclaration(fnOf)) { o.passedTo = 'a declared function/method (not a callback)'; o.outerForm = 'declared'; }
    else { o.passedTo = ts.SyntaxKind[p.kind]; o.outerForm = 'other'; }
    o.libName = o.outerName && LIB.has(o.outerName);
  } else {
    o.init = decl.initializer ? ts.SyntaxKind[decl.initializer.kind] : 'none'; o.annotated = decl.type !== undefined;
    o.initText = decl.initializer ? decl.initializer.getText().replace(/\s+/g, ' ').slice(0, 70) : '';
    // is the variable's initializer rooted at a parameter of an enclosing fn?
    const r2 = decl.initializer ? rootIdent(decl.initializer) : null;
    o.initRoot = r2 ? r2.text : null;
  }
  o.kind = 'ok'; o.text = r.text.slice(0, 80); o.at = r.at; out.push(o);
}
fs.writeFileSync(outPath, out.map((o) => JSON.stringify(o)).join('\n') + '\n');
console.log(`G12 records ${recs.length}; site not found ${miss.length}; kinds:`, Object.entries(out.reduce((m, o) => (m[o.kind] = (m[o.kind] ?? 0) + 1, m), {})));
