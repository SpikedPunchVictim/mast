#!/usr/bin/env node
/**
 * Spike s26: how many rows would storing the declared type of a member add to an index?
 *
 *   node count.mjs <corpus root> <graph.db of that corpus> <out.json>
 *
 *   e.g.  node count.mjs $T/n8n-ref $T/s25b/n8n/graph.db n8n.json
 *
 * Reads the corpus and the database (read-only). Writes `<out.json>` only. Uses the
 * TypeScript parser alone (no program, no checker).
 *
 * Questions, written before the run:
 *   Q1  How many members (fields, constructor parameter properties, getters, methods, and
 *       the property and method signatures of an interface) do the indexed files declare,
 *       and how many say what they are or return with ONE type name the file imports or
 *       declares? That is the most rows a `member_types` table could hold.
 *   Q2  How does that compare with the edges the index stores today?
 *   Q3  Which forms of annotation are there, so that the ones a first build does not read
 *       are counted and not guessed: `Promise<X>`, `X[]`, a union of two, `this`, a type
 *       parameter, a name the file neither imports nor declares.
 *
 * A member is counted in a class or an interface at any depth. Only the files the database
 * lists are read, so the count is over what mast indexed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const require = createRequire(join(REPO, 'package.json'));
const ts = require('typescript');
const Sqlite = require('better-sqlite3');
const [rootArg, dbPath, outPath] = process.argv.slice(2);
if (!rootArg || !dbPath || !outPath) {
  console.error('usage: count.mjs <corpus root> <graph.db> <out.json>');
  process.exit(2);
}

const db = new Sqlite(dbPath, { readonly: true });
const files = db.prepare('SELECT path FROM files ORDER BY path').all().map((r) => r.path).filter((p) => /\.(ts|tsx|mts|cts)$/.test(p));
const edgesNow = Object.fromEntries(db.prepare('SELECT edge_type AS t, count(*) AS n FROM edges GROUP BY 1').all().map((r) => [r.t, r.n]));
const symbolsNow = db.prepare('SELECT count(*) AS n FROM symbols').get().n;
db.close();

const NULLISH = new Set([ts.SyntaxKind.UndefinedKeyword, ts.SyntaxKind.NullKeyword]);
const isNullish = (t) => NULLISH.has(t.kind) || (ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword);

/** The names a file can place: what it imports and what it declares at the top level. */
function namesOfFile(sf) {
  const names = new Set();
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s) && s.importClause) {
      if (s.importClause.name) names.add(s.importClause.name.text);
      const b = s.importClause.namedBindings;
      if (b && ts.isNamedImports(b)) for (const e of b.elements) names.add(e.name.text);
    } else if ((ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) && s.name) names.add(s.name.text);
  }
  return names;
}

function typeParametersAround(node) {
  const names = new Set();
  for (let n = node; n !== undefined; n = n.parent) for (const p of n.typeParameters ?? []) names.add(p.name.text);
  return names;
}

/** The form of a written type, as a first build would sort it. */
function formOf(type, names, awaited = false) {
  if (type === undefined) return 'no annotation';
  if (ts.isParenthesizedTypeNode(type)) return formOf(type.type, names, awaited);
  if (ts.isUnionTypeNode(type)) {
    const present = type.types.filter((t) => !isNullish(t));
    return present.length === 1 ? formOf(present[0], names, awaited) : 'a union of two or more';
  }
  if (type.kind === ts.SyntaxKind.ThisType) return '`this`';
  if (ts.isArrayTypeNode(type)) return 'an array `X[]`';
  if (ts.isTypeReferenceNode(type)) {
    if (!ts.isIdentifier(type.typeName)) return 'a qualified name `ns.X`';
    const name = type.typeName.text;
    if (typeParametersAround(type).has(name)) return 'a type parameter';
    if (name === 'Promise' && !names.has(name) && type.typeArguments?.length === 1 && !awaited) {
      return `Promise of: ${formOf(type.typeArguments[0], names, true)}`;
    }
    return names.has(name) ? 'ONE NAME the file imports or declares' : 'a name the file neither imports nor declares (a library type)';
  }
  if (ts.isFunctionTypeNode(type)) return 'a function type';
  if (ts.isTypeLiteralNode(type)) return 'an object type literal';
  if (ts.isIntersectionTypeNode(type)) return 'an intersection';
  return 'a keyword, a literal or another form';
}

const counts = {};
const bump = (what, form) => {
  counts[what] ??= {};
  counts[what][form] = (counts[what][form] ?? 0) + 1;
};

let read = 0;
for (const file of files) {
  let text;
  try {
    text = readFileSync(join(resolve(rootArg), file), 'utf8');
  } catch {
    continue;
  }
  read += 1;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const names = namesOfFile(sf);
  const visit = (node) => {
    if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) {
      for (const m of node.members) {
        if (ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) {
          const made = m.type === undefined && m.initializer !== undefined && ts.isNewExpression(m.initializer) && ts.isIdentifier(m.initializer.expression);
          bump('a field', made ? (names.has(m.initializer.expression.text) ? 'no annotation, `= new X()` of a name the file imports or declares' : 'no annotation, `= new X()` of another name') : formOf(m.type, names));
        } else if (ts.isGetAccessorDeclaration(m)) bump('a getter', formOf(m.type, names));
        else if (ts.isMethodDeclaration(m) || ts.isMethodSignature(m)) bump('a method', formOf(m.type, names));
        else if (ts.isConstructorDeclaration(m)) {
          for (const p of m.parameters) {
            if ((ts.getCombinedModifierFlags(p) & (ts.ModifierFlags.ParameterPropertyModifier)) !== 0) bump('a constructor parameter property', formOf(p.type, names));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

const total = (form) => Object.values(counts).reduce((n, byForm) => n + Object.entries(byForm).filter(([f]) => form(f)).reduce((a, [, c]) => a + c, 0), 0);
const result = {
  spike: 'checker-widening s26-member-types, count',
  ran_at: new Date().toISOString(),
  files_the_database_lists: files.length,
  files_read: read,
  stored_today: { symbols: symbolsNow, edges_by_type: edgesNow, edges: Object.values(edgesNow).reduce((a, b) => a + b, 0) },
  members: total(() => true),
  members_naming_one_type_of_the_file: total((f) => f.startsWith('ONE NAME') || f.startsWith('no annotation, `= new X()` of a name')),
  members_naming_a_promise_of_one_type_of_the_file: total((f) => f === 'Promise of: ONE NAME the file imports or declares'),
  by_member_and_form: Object.fromEntries(Object.entries(counts).map(([what, byForm]) => [what, Object.fromEntries(Object.entries(byForm).sort((a, b) => b[1] - a[1]))])),
};
writeFileSync(outPath, `${JSON.stringify(result, null, 1)}\n`);
console.log(JSON.stringify(result, null, 1));
