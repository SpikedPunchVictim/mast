#!/usr/bin/env node
// s68: for G08 (union receiver) pairs: where does the union enter the receiver, and is the call plausibly narrowed?
//   node g08-origin.mjs <g08.jsonl> <vscode root> <mast repo root> <out.jsonl>
// Origin comes from s52's own root/card_shape fields. Narrowing is a HEURISTIC on the source: within the enclosing function
// before the call, an `if`/`while`/ternary/&& whose text names the receiver's root identifier together with instanceof,
// an is*( ) / has*( ) guard call, `.kind ===`, `typeof`, or ` in `.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const [, , inPath, root, repo, outPath] = process.argv;
const ts = createRequire(path.join(repo, 'package.json'))('typescript');
const recs = fs.readFileSync(inPath, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const cache = new Map();
const sf = (f) => { if (!cache.has(f)) cache.set(f, ts.createSourceFile(f, fs.readFileSync(path.join(root, f), 'utf8'), ts.ScriptTarget.Latest, true)); return cache.get(f); };
const shape = (r) => r.card_shape.replace('call written as ', '');
const origin = (r) => {
  const s = shape(r), rt = r.root;
  if (s.startsWith('this.field')) return 'this.field (own field annotated with a union)';
  if (s.startsWith('ident.m()')) {
    if (rt.startsWith('parameter, annotated')) return 'param annotated directly';
    if (rt.startsWith('local const, un-annotated')) return 'local const un-annotated (initializer gives the union)';
    if (rt.startsWith('for-of')) return 'for-of variable (element of a union array)';
    if (rt.startsWith('top-level const')) return 'top-level const of the file';
    if (rt.startsWith('local let/var, annotated')) return 'let/var annotated';
    return 'ident other: ' + rt;
  }
  if (/\[i\]/.test(rt) || /\[i\]/.test(r.card_shape) || rt === 'a[i]' || rt === 'this.b[i]') return 'element access a[i]';
  if (rt === 'a.b' || rt === 'this.b' || rt === 'a.b.b' || rt === 'this.b.b' || rt === 'a?.b') return 'property chain (a.b / this.b.b)';
  if (/\(\)$/.test(rt)) return 'call result (a.b())';
  return 'expr other: ' + rt;
};
const GUARD = /instanceof|\bis[A-Z]\w*\(|\bhas[A-Z]\w*\(|\.kind\s*[!=]==|\.type\s*[!=]==|typeof |\bin\b|\.is[A-Z]\w*\(\)|\bisError\b|\bisOk\b/;
const out = []; const seenSite = new Map();
for (const r of recs) {
  const file = r.at.slice(0, r.at.lastIndexOf(':')); const line = Number(r.at.slice(r.at.lastIndexOf(':') + 1));
  const key = r.at + '|' + r.pair.split(' > ')[0];
  let narrowed = seenSite.get(key);
  if (narrowed === undefined) {
    const s = sf(file); const prefix = r.text.replace(/\s+/g, '').slice(0, 24); let call = null;
    const visit = (n) => { if (call) return; if (ts.isCallExpression(n) && Math.abs(s.getLineAndCharacterOfPosition(n.getStart()).line + 1 - line) <= 1 && n.getText().replace(/\s+/g, '').startsWith(prefix)) { call = n; return; } ts.forEachChild(n, visit); };
    visit(s);
    narrowed = 'site not found';
    if (call) {
      let e = ts.isPropertyAccessExpression(call.expression) ? call.expression.expression : call.expression;
      while (!ts.isIdentifier(e) && (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isCallExpression(e) || ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || e.kind === ts.SyntaxKind.ThisKeyword && false)) e = e.expression;
      const rootName = ts.isIdentifier(e) ? e.text : null;
      let fn = call; while (fn && !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn) || ts.isFunctionDeclaration(fn) || ts.isConstructorDeclaration(fn) || ts.isSourceFile(fn))) fn = fn.parent;
      narrowed = 'no guard text';
      if (rootName && fn) {
        const callStart = call.getStart(); let hit = false;
        const v2 = (n) => { if (hit || n.getStart() > callStart) return; const cond = ts.isIfStatement(n) || ts.isWhileStatement(n) ? n.expression : ts.isConditionalExpression(n) ? n.condition : ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? n.left : null; if (cond) { const t = cond.getText(); if (new RegExp('\\b' + rootName + '\\b').test(t) && GUARD.test(t)) hit = true; } ts.forEachChild(n, v2); };
        v2(fn); if (hit) narrowed = 'guard text names the root';
      }
    }
    seenSite.set(key, narrowed);
  }
  out.push({ pair: r.pair, at: r.at, origin: origin(r), narrowed, owner: r.pair.split(' > ')[1].split(':').pop().split('.')[0].replace(/@\d+$/, '') });
}
fs.writeFileSync(outPath, out.map((o) => JSON.stringify(o)).join('\n') + '\n');
console.log('records', out.length);
