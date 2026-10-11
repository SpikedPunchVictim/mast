// usage: node probe.mjs <repo> <projectDir>  -> lines "relfile:line\ttarget\tcalltext"
import { createRequire } from 'node:module';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
const require = createRequire(process.argv[2] + '/package.json');
const ts = require('typescript');
const dir = process.argv[3];
const SKIP = new Set(["node_modules", "dist", ".git", "coverage", "build"]); const walk = (d) => readdirSync(d).flatMap((f) => { if (SKIP.has(f) || f.startsWith(".")) return []; const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(f) ? [p] : []; });
const files = walk(dir).sort();
const program = ts.createProgram(files, { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleKind.Bundler ? ts.ModuleResolutionKind.Bundler : 100, noEmit: true, skipLibCheck: true, allowJs: true, checkJs: true, jsx: ts.JsxEmit.Preserve, experimentalDecorators: false });
const checker = program.getTypeChecker();
const nameOf = (d) => {
  if (!d) return '<none>';
  const sf = d.getSourceFile();
  const rel = relative(dir, sf.fileName);
  if (rel.startsWith('..')) return `<lib>:${d.name?.getText?.() ?? '?'}`;
  const parts = [];
  for (let n = d; n && !ts.isSourceFile(n); n = n.parent) {
    if (ts.isConstructorDeclaration(n)) parts.unshift('constructor');
    else if (n.name && (ts.isIdentifier(n.name) || ts.isPrivateIdentifier(n.name) || ts.isStringLiteral(n.name))) parts.unshift(n.name.text);
    else if (ts.isObjectLiteralExpression(n)) parts.unshift('{obj}');
    else if (ts.isTypeLiteralNode(n)) parts.unshift('{type}');
    else if (ts.isFunctionTypeNode(n)) parts.unshift('{fntype}');
  }
  const line = sf.getLineAndCharacterOfPosition(d.getStart()).line + 1;
  return `${rel}:${parts.join('.')}@${line}`;
};
for (const file of files) {
  const sf = program.getSourceFile(file);
  const rel = relative(dir, file);
  const visit = (node) => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      let targets = [];
      const sig = checker.getResolvedSignature(node);
      if (sig?.declaration) targets.push(nameOf(sig.declaration));
      else {
        // a union receiver, or a class with no constructor: the symbol's declarations
        const expr = ts.isNewExpression(node) ? node.expression : node.expression;
        let sym = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(expr) ? expr.name : expr);
        if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
        const decls = sym?.declarations ?? [];
        targets = decls.length ? decls.map((d) => nameOf(d) + (ts.isNewExpression(node) ? '' : '?sym')) : ['<none>'];
        if (!sym && ts.isPropertyAccessExpression(expr)) {
          const t = checker.getTypeAtLocation(expr.expression);
          if (t.isUnion()) targets = t.types.flatMap((m) => (m.getProperty(expr.name.text)?.declarations ?? []).map((d) => nameOf(d) + '?union'));
          if (!targets.length) targets = ['<none>'];
        }
      }
      for (const t of targets) console.log(`${rel}:${line}\t${t}\t${node.getText().replace(/\s+/g, ' ').slice(0, 60)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
