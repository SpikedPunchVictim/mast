import ts from '$R/node_modules/typescript/lib/typescript.js';
import { readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
const dir = process.argv[2];
const files = readdirSync(dir).filter((f) => f.endsWith('.ts')).sort().map((f) => join(dir, f));
const nameOf = (d) => {
  if (!d) return '<none>';
  const sf = d.getSourceFile();
  const line = sf.getLineAndCharacterOfPosition(d.getStart()).line + 1;
  const parts = [];
  for (let n = d; n && !ts.isSourceFile(n); n = n.parent) {
    if (n.name && ts.isIdentifier(n.name)) parts.unshift(n.name.text);
    else if (ts.isObjectLiteralExpression(n)) parts.unshift('{obj}');
    else if (ts.isTypeLiteralNode(n)) parts.unshift('{type}');
  }
  return `${basename(sf.fileName)}:${parts.join('.')}@${line}`;
};
for (const file of files) {
  const program = ts.createProgram([file], { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true, skipLibCheck: true, experimentalDecorators: true });
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(file);
  console.log(`== ${basename(file)}`);
  for (const d of ts.getPreEmitDiagnostics(program, sf)) {
    const line = d.file ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
    console.log(`   DIAG L${line} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 140)}`);
  }
  const visit = (node, owner) => {
    let o = owner;
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isClassDeclaration(node)) && node.name && (ts.isSourceFile(node.parent) || ts.isClassDeclaration(node.parent) || ts.isModuleBlock(node.parent))) {
      o = owner && ts.isMethodDeclaration(node) ? `${owner}.${node.name.text}` : node.name.getText();
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const sig = checker.getResolvedSignature(node);
      const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      console.log(`   L${line} ${o}: ${node.expression.getText()} -> ${nameOf(sig?.declaration)}`);
    }
    ts.forEachChild(node, (c) => visit(c, o));
  };
  visit(sf, null);
}
