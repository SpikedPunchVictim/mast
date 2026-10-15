// usage: node probe.mjs <repo> <projectDir>  -> lines "relfile:line\ttarget\tcalltext"; diagnostics to stderr
import { createRequire } from 'node:module';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
const require = createRequire(process.argv[2] + '/package.json');
const ts = require('typescript');
const dir = process.argv[3];
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|js|jsx|mjs|cjs|cts|mts)$/.test(f) ? [p] : []; });
const files = walk(join(dir, 'src')).sort();
const program = ts.createProgram(files, { strict: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true, skipLibCheck: true, allowJs: true, checkJs: true, lib: ['lib.esnext.d.ts'] });
const checker = program.getTypeChecker();
for (const d of ts.getPreEmitDiagnostics(program)) { const sf = d.file; const where = sf ? `${relative(dir, sf.fileName)}:${sf.getLineAndCharacterOfPosition(d.start).line + 1}` : ''; console.error(`DIAG ${where} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 140)}`); }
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
    if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const targets = new Set();
      const sig = checker.getResolvedSignature(node);
      if (sig?.declaration) targets.add(nameOf(sig.declaration));
      let expr = ts.isTaggedTemplateExpression(node) ? node.tag : node.expression;
      while (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) expr = expr.expression;
      let sym = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(expr) ? expr.name : expr);
      if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
      for (const d of sym?.declarations ?? []) targets.add(nameOf(d) + '?sym');
      if (!sym && ts.isPropertyAccessExpression(expr)) {
        const t = checker.getTypeAtLocation(expr.expression);
        if (t.isUnion()) for (const m of t.types) for (const d of m.getProperty(expr.name.text)?.declarations ?? []) targets.add(nameOf(d) + '?union');
      }
      if (targets.size === 0) targets.add('<none>');
      for (const t of targets) console.log(`${rel}:${line}\t${t}\t${node.getText().replace(/\s+/g, ' ').slice(0, 60)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
