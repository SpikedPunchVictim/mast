import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
const require = createRequire(process.argv[2] + '/package.json');
const ts = require('typescript');
const dir = process.argv[3];
const files = readdirSync(dir).filter((f) => f.endsWith('.ts')).sort().map((f) => join(dir, f));
const nameOf = (d) => {
  if (!d) return '<none>';
  const sf = d.getSourceFile();
  const line = sf.getLineAndCharacterOfPosition(d.getStart()).line + 1;
  const parts = [];
  for (let n = d; n && !ts.isSourceFile(n); n = n.parent) {
    if (n.name && (ts.isIdentifier(n.name) || ts.isPrivateIdentifier(n.name))) parts.unshift(n.name.text);
    else if (ts.isObjectLiteralExpression(n)) parts.unshift('{obj}');
    else if (ts.isTypeLiteralNode(n)) parts.unshift('{type}');
    else if (ts.isFunctionTypeNode(n)) parts.unshift('{fntype}');
  }
  return `${basename(sf.fileName)}:${parts.join('.')}@${line} (${ts.SyntaxKind[d.kind]})`;
};
const program = ts.createProgram(files, { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true, skipLibCheck: true, experimentalDecorators: true });
const checker = program.getTypeChecker();
const strip = (n) => { while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression; return n; };
for (const file of files) {
  const sf = program.getSourceFile(file);
  const diag = new Map();
  for (const d of ts.getPreEmitDiagnostics(program, sf)) {
    const line = d.file ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
    diag.set(line, [...(diag.get(line) ?? []), `TS${d.code}`]);
  }
  const visit = (node) => {
    if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))) {
      const recv = strip(node.expression.expression);
      const text = node.getText();
      if (/new /.test(text) || /^c\./.test(text)) {
        const sig = checker.getResolvedSignature(node);
        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        console.log(`${basename(file)}:${line} ${text.slice(0, 50)} -> ${nameOf(sig?.declaration)} ${(diag.get(line) ?? []).join(',')}`);
      }
      void recv;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
