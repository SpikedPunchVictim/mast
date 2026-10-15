#!/usr/bin/env node
// Spike s67: for each lacking POTENTIAL_CALL pair whose callee is URI.toString/URI.with, find the call sites in the caller
// (compiler-resolved to the URI declaration) and describe the receiver expression and its innermost call step.
//   node sites.mjs <lacks.txt> <vscode root> <out.jsonl>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const ts = createRequire(process.env.MAST_ROOT + '/package.json')('typescript');
const [lacksFile, root, out] = process.argv.slice(2);
const pairs = fs.readFileSync(lacksFile, 'utf8').split('\n').filter(Boolean);
const configPath = path.join(root, 'src/tsconfig.json');
const read = ts.readConfigFile(configPath, ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath));
const byFile = new Map();
for (const p of pairs) { const [c] = p.split(' > '); const i = c.indexOf(':'); const f = c.slice(0, i); (byFile.get(f) ?? byFile.set(f, []).get(f)).push(p); }
const program = ts.createProgram({ rootNames: [...new Set([...parsed.fileNames, ...[...byFile.keys()].map((f) => path.join(root, f))])], options: { ...parsed.options, configFilePath: configPath, noEmit: true } });
const checker = program.getTypeChecker();
const strip = (e) => { while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isAwaitExpression(e)) e = e.expression; return e; };
const qname = (n) => { const parts = []; for (let x = n; x; x = x.parent) { if ((ts.isClassDeclaration(x) || ts.isClassExpression(x) || ts.isFunctionDeclaration(x) || ts.isMethodDeclaration(x) || ts.isGetAccessor(x) || ts.isSetAccessor(x) || ts.isConstructorDeclaration(x) || ts.isInterfaceDeclaration(x) || ts.isModuleDeclaration(x)) && x.name) parts.unshift(x.name.getText()); else if (ts.isVariableDeclaration(x) && ts.isIdentifier(x.name) ) parts.unshift(x.name.text); else if (ts.isPropertyDeclaration(x) && x.name) parts.unshift(x.name.getText()); } return parts.join('.'); };
const res = [];
for (const [f, ps] of byFile) {
  const sf = program.getSourceFile(path.join(root, f));
  const want = new Map(ps.map((p) => [p.split(' > ')[0].slice(f.length + 1) + ' > ' + p.split('.').pop(), p]));
  const found = new Map();
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['toString', 'with'].includes(n.expression.name.text)) {
      const sym = checker.getSymbolAtLocation(n.expression.name);
      const d = sym?.declarations?.[0];
      if (d && /base\/common\/uri\.ts$/.test(d.getSourceFile().fileName)) {
        // owning declaration chain: every enclosing qname is a candidate caller name
        for (let x = n.parent; x; x = x.parent) { const q = qname(x); const key = q + ' > ' + n.expression.name.text; if (q && want.has(key)) { (found.get(key) ?? found.set(key, []).get(key)).push(n); break; } }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  for (const [q, p] of want) {
    const sites = found.get(q) ?? [];
    res.push({ pair: p, caller: q, nsites: sites.length, sites: sites.map((n) => describe(n, sf)) });
  }
}

function info(ce, sf) {
  const sy = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(ce) ? ce.name : ce); const dd = sy?.declarations?.[0];
  if (!dd) return { name: ce.getText().slice(0, 30), decl: 'none' };
  const t = dd.type ? dd.type.getText().slice(0, 50) : null;
  return { name: ts.isPropertyAccessExpression(ce) ? ce.name.text : ce.getText().slice(0, 30), decl: ts.SyntaxKind[dd.kind], parent: ts.SyntaxKind[dd.parent?.kind], gp: ts.SyntaxKind[dd.parent?.parent?.kind], type: t, file: path.relative(root, dd.getSourceFile().fileName) };
}
function describe(n, sf) {
  const recv = strip(n.expression.expression);
  const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const o = { line, callee: n.expression.name.text, recv: recv.getText().replace(/\s+/g, ' ').slice(0, 120), kind: ts.SyntaxKind[recv.kind] };
  // innermost call in the receiver chain
  let cur = recv; const steps = [];
  while (true) {
    cur = strip(cur);
    if (ts.isCallExpression(cur)) { steps.push({ call: cur.expression.getText().slice(0, 60) }); const callee = strip(cur.expression); const sym = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee); const d = sym?.declarations?.[0]; steps[steps.length - 1].info = info(callee, sf); if (d) steps[steps.length - 1].decl = `${ts.SyntaxKind[d.kind]} ${path.relative(root, d.getSourceFile().fileName)}:${sf.getLineAndCharacterOfPosition(0).line + d.getSourceFile().getLineAndCharacterOfPosition(d.getStart()).line + 1} type=${d.type ? 'declared' : 'inferred'}`; else steps[steps.length - 1].decl = 'none'; cur = ts.isPropertyAccessExpression(callee) ? callee.expression : callee; if (!ts.isPropertyAccessExpression(callee)) break; }
    else if (ts.isPropertyAccessExpression(cur)) { const sym = checker.getSymbolAtLocation(cur.name); const d = sym?.declarations?.[0]; steps.push({ prop: cur.name.text, decl: d ? `${ts.SyntaxKind[d.kind]} type=${d.type ? 'declared' : 'inferred'}` : 'none' }); cur = cur.expression; }
    else { steps.push({ root: ts.SyntaxKind[cur.kind] + ' ' + cur.getText().slice(0, 40) }); break; }
  }
  o.steps = steps;
  const last = steps[steps.length - 1];
  if (last?.root?.startsWith('Identifier')) {
    let r = recv; while (!ts.isIdentifier(r)) r = strip(ts.isPropertyAccessExpression(r) ? r.expression : ts.isCallExpression(r) ? r.expression : r);
    const sym = checker.getSymbolAtLocation(r); const d = sym?.declarations?.[0];
    if (d && ts.isVariableDeclaration(d)) o.declKeyword = (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) ? 'const' : (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Let) ? 'let' : 'var';
    o.rootDecl = d ? ts.SyntaxKind[d.kind] + (d.type ? ' annotated' : ' unannotated') : 'none';
    if (d && ts.isVariableDeclaration(d) && d.initializer) { o.init = d.initializer.getText().replace(/\s+/g, ' ').slice(0, 140); o.initKind = ts.SyntaxKind[strip(d.initializer).kind]; const callSteps = []; let c = strip(d.initializer); while (true) { c = strip(c); if (ts.isCallExpression(c)) { const ce = strip(c.expression); const sy = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(ce) ? ce.name : ce); const dd = sy?.declarations?.[0]; callSteps.push(info(ce, sf)); c = ts.isPropertyAccessExpression(ce) ? ce.expression : ce; if (!ts.isPropertyAccessExpression(ce)) break; } else if (ts.isPropertyAccessExpression(c) || ts.isElementAccessExpression(c)) c = c.expression; else break; } o.initCalls = callSteps; }
  }
  return o;
}
fs.writeFileSync(out, res.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log('pairs', res.length, 'with 0 sites found', res.filter((r) => r.nsites === 0).length);
