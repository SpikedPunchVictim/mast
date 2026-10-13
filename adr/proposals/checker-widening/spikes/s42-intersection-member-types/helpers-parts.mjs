// s42: every property a file declares with an intersection type, the parts in the order
// written, and every method name two parts of one annotation both declare (their own
// members and those of the interfaces they extend, by name, in the same file).
// Syntax only: no program, no checker. Usage: node helpers-parts.mjs <file.ts> [property]
import fs from 'node:fs';
import ts from 'typescript';

const [file, only] = process.argv.slice(2);
const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
const interfaces = new Map();
const visitTop = (node) => {
  if (ts.isInterfaceDeclaration(node)) interfaces.set(node.name.text, [...(interfaces.get(node.name.text) ?? []), node]);
  ts.forEachChild(node, visitTop);
};
visitTop(source);

const membersOf = (name, passed = new Set()) => {
  const found = new Map();
  if (passed.has(name)) return found;
  passed.add(name);
  for (const declaration of interfaces.get(name) ?? []) {
    for (const member of declaration.members) {
      if (member.name !== undefined && ts.isIdentifier(member.name)) found.set(member.name.text, ts.isMethodSignature(member) ? 'method' : 'property');
    }
    for (const clause of declaration.heritageClauses ?? []) {
      for (const type of clause.types) {
        if (ts.isIdentifier(type.expression)) for (const [k, v] of membersOf(type.expression.text, passed)) if (!found.has(k)) found.set(k, v);
      }
    }
  }
  return found;
};

let annotations = 0, withLiteral = 0, literalNotLast = 0, notAName = 0, unknownPart = 0, clashes = 0;
const shapes = new Map();
const visit = (node) => {
  if (ts.isPropertySignature(node) && node.type !== undefined && ts.isIntersectionTypeNode(node.type) && ts.isIdentifier(node.name) && (only === undefined || node.name.text === only)) {
    annotations += 1;
    const owner = node.parent;
    const ownerKind = ts.isInterfaceDeclaration(owner) ? 'interface' : ts.isTypeLiteralNode(owner) ? `type literal in ${ts.SyntaxKind[owner.parent.kind]}` : ts.SyntaxKind[owner.kind];
    const parts = node.type.types.map((part) => (ts.isTypeReferenceNode(part) && ts.isIdentifier(part.typeName) && part.typeArguments === undefined ? part.typeName.text : ts.isTypeLiteralNode(part) ? '{literal}' : `<${ts.SyntaxKind[part.kind]}>`));
    const literalAt = parts.indexOf('{literal}');
    if (literalAt !== -1) withLiteral += 1;
    if (literalAt !== -1 && literalAt !== parts.length - 1) literalNotLast += 1;
    if (parts.some((part) => part.startsWith('<'))) notAName += 1;
    if (parts.some((part) => !part.startsWith('<') && part !== '{literal}' && !interfaces.has(part))) unknownPart += 1;
    shapes.set(ownerKind, (shapes.get(ownerKind) ?? 0) + 1);
    const declaredBy = new Map();
    node.type.types.forEach((part, at) => {
      const names = ts.isTypeLiteralNode(part)
        ? part.members.filter((m) => m.name !== undefined && ts.isIdentifier(m.name)).map((m) => m.name.text)
        : [...membersOf(parts[at]).keys()];
      for (const name of names) declaredBy.set(name, [...(declaredBy.get(name) ?? []), parts[at]]);
    });
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    console.log(`${line}: ${node.name.text} in ${ownerKind}: ${parts.join(' & ')}`);
    for (const [name, by] of declaredBy) if (by.length > 1) { clashes += 1; console.log(`    CLASH ${name}: ${by.join(', ')}`); }
  }
  ts.forEachChild(node, visit);
};
visit(source);
console.log(`\nannotations ${annotations} | with a literal part ${withLiteral} | literal not last ${literalNotLast} | a part that is no plain name ${notAName} | a named part with no interface in the file ${unknownPart} | member names two parts declare ${clashes}`);
console.log('owner kinds:', JSON.stringify(Object.fromEntries(shapes)));
