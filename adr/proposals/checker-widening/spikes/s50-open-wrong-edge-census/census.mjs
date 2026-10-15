#!/usr/bin/env node
/**
 * Spike s50 for checker-widening: how often the source of a corpus has the shape of each
 * open wrong-edge defect (D178, D185, D186, D187, D188, D192). Parse only, no checker and
 * no index: every count is of sites that MAY give a wrong edge, an upper bound on what the
 * defect costs there, and each site is listed so it can be read.
 *
 *   node census.mjs <out.json> <corpus root>...
 *
 * Files: .ts .tsx .mts .cts .js .jsx .mjs .cjs, not under node_modules, .git or out*.
 *
 *   D178  a name imported type-only (`import type { X }`, `import { type X }`) that the
 *         file also declares as a value, anywhere in it; `used` when the file then writes
 *         `new X(` or `X.` in a value position.
 *   D185  `(await E).m(` where E is a name or `this.f` (no call in E).
 *   D186, D192  `declare module '<spec>'` in a file that is not the module itself: the
 *         interfaces and functions it declares (a method or an overload added from
 *         another file).
 *   D187  a parameter, property or variable annotated with an intersection one of whose
 *         parts after the first is an object type literal naming a property.
 *   D188  in a .js/.jsx/.mjs/.cjs file, a parenthesized expression with a JSDoc `@type`
 *         comment before it, whose value has a method called on it.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const ts = createRequire(join(REPO, 'package.json'))('typescript');
const [outPath, ...roots] = process.argv.slice(2);
if (!outPath || roots.length === 0) {
  console.error('usage: census.mjs <out.json> <corpus root>...');
  process.exit(2);
}

const EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const JS = /\.(js|jsx|mjs|cjs)$/;
const SKIP = new Set(['node_modules', '.git']);

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || (entry.isDirectory() && /^out/.test(entry.name))) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile() && EXT.test(entry.name)) yield path;
  }
}

const kindOf = (fileName) =>
  /\.tsx$/.test(fileName) ? ts.ScriptKind.TSX : /\.jsx$/.test(fileName) ? ts.ScriptKind.JSX : JS.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS;

function valueDeclaredNames(sf) {
  const names = new Set();
  const bind = (n) => {
    if (!n) return;
    if (ts.isIdentifier(n)) names.add(n.text);
    else if (ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) for (const e of n.elements) if (!ts.isOmittedExpression(e)) bind(e.name);
  };
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) bind(node.name);
    else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) names.add(node.name.text);
    else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly) names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

function typeOnlyImports(sf) {
  const out = [];
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause) continue;
    const clause = st.importClause;
    if (clause.isTypeOnly) {
      if (clause.name) out.push(clause.name.text);
      const b = clause.namedBindings;
      if (b && ts.isNamespaceImport(b)) out.push(b.name.text);
      if (b && ts.isNamedImports(b)) for (const e of b.elements) out.push(e.name.text);
    } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const e of clause.namedBindings.elements) if (e.isTypeOnly) out.push(e.name.text);
    }
  }
  return out;
}

const usedAsValue = (sf, name) => {
  let used = false;
  const visit = (node) => {
    if (used) return;
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) used = true;
    else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) used = true;
    else ts.forEachChild(node, visit);
  };
  visit(sf);
  return used;
};

const isNameOrThisField = (e) =>
  ts.isIdentifier(e) || (ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword);

// The trivia before the node, not getLeadingCommentRanges: that one skips a comment on the
// same line as the token before it, which is where an inline cast's comment is.
const hasTypeComment = (sf, node) => /\/\*\*[^]*@type\s*\{[^]*\*\/\s*$/.test(sf.text.slice(node.pos, node.getStart(sf)));

const result = {};
for (const rootArg of roots) {
  const root = resolve(rootArg);
  const name = root.split(sep).pop();
  const sites = { D178: [], D185: [], 'D186/D192': [], D187: [], D188: [] };
  let files = 0;
  for (const path of walk(root)) {
    files++;
    const text = readFileSync(path, 'utf8');
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kindOf(path));
    const rel = relative(root, path).split(sep).join('/');
    const at = (node) => `${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;

    const typeOnly = typeOnlyImports(sf);
    if (typeOnly.length > 0) {
      const values = valueDeclaredNames(sf);
      for (const n of typeOnly) if (values.has(n)) sites.D178.push({ at: rel, name: n, used: usedAsValue(sf, n) });
    }

    const visit = (node) => {
      // D185: (await E).m(
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        let recv = node.expression.expression;
        if (ts.isParenthesizedExpression(recv) && ts.isAwaitExpression(recv.expression) && isNameOrThisField(recv.expression.expression)) {
          sites.D185.push({ at: at(node), text: node.getText(sf).slice(0, 100) });
        }
        // D188: (/** @type {T} */ (e)).m( or /** @type {T} */ (e).m( in a JS file
        if (JS.test(path)) {
          while (ts.isParenthesizedExpression(recv) && !hasTypeComment(sf, recv)) recv = recv.expression;
          if (ts.isParenthesizedExpression(recv) && hasTypeComment(sf, recv)) sites.D188.push({ at: at(node), text: node.getText(sf).slice(0, 100) });
        }
      }
      // D186/D192: declare module '<spec>' { ... }
      if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name) && node.body && ts.isModuleBlock(node.body)) {
        const declared = [];
        for (const st of node.body.statements) {
          if (ts.isInterfaceDeclaration(st)) declared.push(`interface ${st.name.text} {${st.members.map((m) => m.name?.getText(sf) ?? '?').join(', ')}}`);
          else if (ts.isFunctionDeclaration(st) && st.name) declared.push(`function ${st.name.text}`);
          else if (ts.isClassDeclaration(st) && st.name) declared.push(`class ${st.name.text}`);
        }
        if (declared.length > 0) sites['D186/D192'].push({ at: at(node), module: node.name.text, relative: node.name.text.startsWith('.'), declared });
      }
      // D187: an annotation that is an intersection with an object literal after the first part
      if ((ts.isParameter(node) || ts.isPropertyDeclaration(node) || ts.isPropertySignature(node) || ts.isVariableDeclaration(node)) && node.type && ts.isIntersectionTypeNode(node.type)) {
        const later = node.type.types.slice(1).filter((t) => ts.isTypeLiteralNode(t) && t.members.some((m) => ts.isPropertySignature(m) || ts.isMethodSignature(m)));
        if (later.length > 0) sites.D187.push({ at: at(node), text: node.type.getText(sf).slice(0, 140) });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  result[name] = { files, counts: Object.fromEntries(Object.entries(sites).map(([k, v]) => [k, v.length])), sites };
  console.log(name, 'files', files, JSON.stringify(result[name].counts), 'D178 used', sites.D178.filter((s) => s.used).length, 'D186/D192 relative', sites['D186/D192'].filter((s) => s.relative).length);
}
writeFileSync(outPath, JSON.stringify(result, null, 1) + '\n');
