#!/usr/bin/env node
// s68: for the outer callee names that G12 callbacks are passed to, find declarations of that name in the vscode source
// and say whether the callback parameter's type is written in the declaration, and whether it is generic.
//   node outer-decls.mjs <g12.jsonl> <vscode root> <mast repo root (typescript)> <out.json>
// Name-based (no binding): every method/function/property declaration with that name counts. Syntax only.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const [, , g12, root, repo, outPath] = process.argv;
const ts = createRequire(path.join(repo, 'package.json'))('typescript');
const recs = fs.readFileSync(g12, 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter((o) => o.kind === 'ok' && o.declKind === 'parameter' && (o.outerForm === 'a.m(cb)' || o.outerForm === 'f(cb)' || o.outerForm === 'new X(cb)'));
const names = new Set(recs.map((o) => o.outerName));
const decls = new Map(); // name -> [{file, form, cbType, generic}]
const skip = new Set(['node_modules', '.git', 'out', '.build']);
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (skip.has(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') || e.name === 'lib.d.ts' || e.name.endsWith('.d.ts') && /vs\/(base|editor|platform|workbench)|vscode\.d\.ts/.test(p)) files.push(p); } })(root);
const typeParamsOf = (n) => { const out = []; for (let p = n; p; p = p.parent) if (p.typeParameters) for (const t of p.typeParameters) out.push(t.name.text); return out; };
const fnTypeIn = (t) => { if (!t) return null; if (ts.isFunctionTypeNode(t)) return t; if (ts.isParenthesizedTypeNode(t)) return fnTypeIn(t.type); if (ts.isUnionTypeNode(t)) for (const x of t.types) { const f = fnTypeIn(x); if (f) return f; } return null; };
const record = (name, node, params, file, form) => {
  if (!names.has(name)) return;
  const tps = typeParamsOf(node);
  const list = decls.get(name) ?? decls.set(name, []).get(name);
  params.forEach((p, i) => {
    const f = fnTypeIn(p.type);
    if (!f) return;
    const cbp = f.parameters.map((q) => (q.type ? q.type.getText().replace(/\s+/g, ' ').slice(0, 50) : '(none)'));
    const generic = f.parameters.some((q) => q.type && tps.some((tp) => new RegExp('\\b' + tp + '\\b').test(q.type.getText()))) || (f.typeParameters?.length ?? 0) > 0;
    list.push({ file: path.relative(root, file), form, argIdx: i, cb: cbp, generic });
  });
};
const eventLike = (t) => t && ts.isTypeReferenceNode(t) && /^Event$|Event<|^Event/.test(t.typeName.getText());
for (const f of files) {
  let text; try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
  let hit = false; for (const n of names) if (text.includes(n)) { hit = true; break; } if (!hit) continue;
  const s = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
  const visit = (n) => {
    if ((ts.isMethodDeclaration(n) || ts.isMethodSignature(n) || ts.isFunctionDeclaration(n)) && n.name) record(n.name.getText(), n, n.parameters, f, ts.SyntaxKind[n.kind]);
    else if (ts.isConstructorDeclaration(n) && ts.isClassLike(n.parent) && n.parent.name) record(n.parent.name.text, n, n.parameters, f, 'ctor');
    else if ((ts.isPropertySignature(n) || ts.isPropertyDeclaration(n)) && n.name) {
      const nm = n.name.getText(); const ft = fnTypeIn(n.type);
      if (ft) record(nm, n, ft.parameters, f, 'fn-typed property');
      else if (eventLike(n.type) && names.has(nm)) { const list = decls.get(nm) ?? decls.set(nm, []).get(nm); const ta = n.type.typeArguments?.[0]; const tps = typeParamsOf(n); const txt = ta ? ta.getText().replace(/\s+/g, ' ').slice(0, 50) : '(void)'; list.push({ file: path.relative(root, f), form: 'Event property', argIdx: 0, cb: [txt], generic: !!ta && tps.some((tp) => new RegExp('\\b' + tp + '\\b').test(txt)) }); }
    } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) record(n.name.text, n, n.initializer.parameters, f, 'const fn');
    ts.forEachChild(n, visit);
  };
  visit(s);
}
const res = {};
for (const nm of names) {
  const d = decls.get(nm) ?? [];
  const tot = recs.filter((o) => o.outerName === nm).length;
  res[nm] = { pairs: tot, decls: d.length, concrete: d.filter((x) => !x.generic && x.cb.some((c) => c !== '(none)')).length, generic: d.filter((x) => x.generic).length, forms: [...new Set(d.map((x) => x.form))], sample: d.slice(0, 3) };
}
fs.writeFileSync(outPath, JSON.stringify(res, null, 1));
console.log('scanned', files.length, 'files; names', names.size);
