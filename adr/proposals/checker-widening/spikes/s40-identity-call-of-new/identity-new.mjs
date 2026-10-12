#!/usr/bin/env node
/**
 * Spike s40 for checker-widening: what a rule for a call that returns the value it is given
 * would place, and what it would place wrongly, when that value is written `new X(…)`.
 *
 *   node identity-new.mjs <corpus root> <tsconfig, relative> <prefix or ''> <pairs.jsonl.gz or -> <out.json>
 *
 * Reads the corpus and the per-pair records `s20-what-still-lacks/why-lacking.mjs` wrote.
 * Writes `<out.json>` only. Needs no index and no `dist/`.
 *
 * THE RULE MEASURED (nothing here is built; this is the rule a build would have to keep to):
 *   a method call `R.m()` where R is
 *     - a call `C(…)` itself,
 *     - `this.f`, f a field with no annotation whose initializer is a call `C(…)`, or
 *     - a name, a variable with no annotation whose initializer is a call `C(…)`,
 *   and C's one declaration has a type parameter T of its own, a parameter declared exactly
 *   `T` at position i, a return type declared exactly `T`, T in no other parameter, no type
 *   argument at the call, and the argument at i is written `new X(…)` with X a bare name
 *   bound to a class in the corpus. The edge goes to the method `m` declared by X or by a
 *   class it extends (each parent a bare name bound to a class in the corpus).
 *
 * The checker is asked two things only: which declaration a NAME binds to (X, a parent,
 * the field, the variable, the callee C), which mast does with import rows and member
 * types, and, for the comparison, which declaration the call `R.m()` resolves to. It is
 * never asked for the type of R. So "placed" assumes perfect name binding, as s20 does;
 * how the resolver finds C is the machinery of s34 and is not simulated here.
 *
 * The program is the tsconfig's options over every .ts/.tsx file under <root>/<prefix>
 * that is not in node_modules, a dot directory, `dist`, `out` or `build`. The scorecard
 * uses the indexed files instead; the two lists were not compared.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const ts = createRequire(join(REPO, 'package.json'))('typescript');
const [rootArg, tsconfig, prefix, pairsPath, outPath] = process.argv.slice(2);
if (!rootArg || !tsconfig || prefix === undefined || !pairsPath || !outPath) {
  console.error("usage: identity-new.mjs <corpus root> <tsconfig> <prefix or ''> <pairs.jsonl.gz or -> <out.json>");
  process.exit(2);
}
const root = resolve(rootArg);
const rel = (fileName) => relative(root, resolve(fileName)).split(sep).join('/');

const SKIP = new Set(['node_modules', 'dist', 'out', 'build']);
const files = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (/\.tsx?$/.test(entry.name)) files.push(path);
  }
};
walk(join(root, prefix));

const configPath = resolve(root, tsconfig);
const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config ?? {}, ts.sys, dirname(configPath));
const program = ts.createProgram({ rootNames: files, options: { ...parsed.options, noEmit: true } });
const checker = program.getTypeChecker();
const scored = new Set(files);

const resolveAlias = (symbol) => {
  let s = symbol;
  for (let hop = 0; hop < 8 && s && s.flags & ts.SymbolFlags.Alias; hop++) s = checker.getAliasedSymbol(s);
  return s;
};
const inCorpus = (node) => {
  const sf = node.getSourceFile();
  return !sf.isDeclarationFile && !sf.fileName.includes('/node_modules/') && !rel(sf.fileName).startsWith('..');
};
const strip = (node) => {
  let n = node;
  while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression;
  return n;
};
const mentions = (node, name) => {
  let found = false;
  const visit = (n) => { if (found) return; if (ts.isIdentifier(n) && n.text === name) found = true; else ts.forEachChild(n, visit); };
  if (node !== undefined) visit(node);
  return found;
};
const bareTypeName = (typeNode) => (typeNode !== undefined && ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName) && typeNode.typeArguments === undefined ? typeNode.typeName.text : null);

/** What the receiver is set from: the expression, and how the receiver is written. */
function originOf(receiver) {
  const r = strip(receiver);
  if (ts.isCallExpression(r)) return { form: 'expr.m()', from: r };
  const isField = ts.isPropertyAccessExpression(r) && r.expression.kind === ts.SyntaxKind.ThisKeyword;
  if (!isField && !ts.isIdentifier(r)) return null;
  const declaration = checker.getSymbolAtLocation(isField ? r.name : r)?.valueDeclaration;
  if (declaration === undefined) return null;
  if (isField && ts.isPropertyDeclaration(declaration) && declaration.type === undefined && declaration.initializer !== undefined) return { form: 'this.field.m()', from: strip(declaration.initializer) };
  if (!isField && ts.isVariableDeclaration(declaration) && declaration.type === undefined && declaration.initializer !== undefined) return { form: 'ident.m()', from: strip(declaration.initializer) };
  return null;
}

/** Positions at which the call's one declaration returns the value it is given, or why none. */
function identityPositions(call) {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (declaration === undefined || !ts.isFunctionLike(declaration)) return { why: 'the callee has no declaration' };
  const returns = bareTypeName(declaration.type);
  const own = (declaration.typeParameters ?? []).map((p) => p.name.text);
  if (returns === null || !own.includes(returns)) return { why: 'not declared to return a type parameter of its own' };
  const positions = [];
  const others = [];
  for (const [i, parameter] of declaration.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === 'this')).entries()) {
    if (parameter.dotDotDotToken === undefined && bareTypeName(parameter.type) === returns) positions.push(i);
    else if (mentions(parameter.type, returns) || mentions(parameter.initializer, returns)) others.push(i);
  }
  const thisParameter = declaration.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === 'this');
  if (positions.length === 0) return { why: 'returns a type parameter no parameter is declared as' };
  const refused = [];
  if (positions.length > 1 || others.length > 0 || mentions(thisParameter?.type, returns)) refused.push('the type parameter is read from something else as well');
  if ((declaration.symbol?.declarations ?? []).filter((d) => ts.isFunctionLike(d)).length > 1) refused.push('the callee has several declarations');
  if (call.typeArguments !== undefined) refused.push('a type argument at the call');
  return { positions, refused, declaration };
}

const classOf = (nameNode) => {
  const symbol = resolveAlias(checker.getSymbolAtLocation(nameNode));
  const declarations = symbol?.declarations ?? [];
  const classes = declarations.filter((d) => ts.isClassDeclaration(d));
  if (classes.length !== 1) return { why: declarations.length === 0 ? 'X binds to nothing' : 'X is not a class' };
  if (!inCorpus(classes[0])) return { why: 'X is a class outside the corpus' };
  if (declarations.length > 1) return { why: 'X has a class and another declaration' };
  return { declaration: classes[0] };
};

/** The method `name` on the class or the classes it extends, each parent a bare name. */
function methodOn(start, name) {
  let current = start;
  for (let depth = 0; depth < 12; depth++) {
    const members = current.members.filter((m) => m.name !== undefined && (ts.isIdentifier(m.name) || ts.isPrivateIdentifier(m.name)) && m.name.text === name);
    const methods = members.filter((m) => ts.isMethodDeclaration(m));
    if (methods.length > 0) return { declaration: methods.find((m) => m.body !== undefined) ?? methods[0], depth };
    if (members.length > 0) return { why: `m is ${ts.isPropertyDeclaration(members[0]) ? 'a property' : 'an accessor'} there` };
    const parent = current.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
    if (parent === undefined) return { why: 'no member m on X or a parent' };
    if (!ts.isIdentifier(parent)) return { why: 'a parent is not written as a bare name' };
    const next = classOf(parent);
    if (next.declaration === undefined) return { why: `a parent: ${next.why.replace(/^X /, '')}` };
    current = next.declaration;
  }
  return { why: 'more than 12 parents' };
}

const calleeText = (call, sf) => {
  const parts = call.expression.getText(sf).replace(/\s+/g, '').split('.');
  return parts.length <= 2 ? parts.join('.') : `….${parts.slice(-2).join('.')}`;
};
const argumentForm = (argument) => {
  const a = strip(argument);
  if (ts.isNewExpression(a)) return ts.isIdentifier(a.expression) ? 'new X(…)' : 'new of something not a bare name';
  if (ts.isIdentifier(a)) return 'a name';
  if (ts.isPropertyAccessExpression(a)) return a.expression.kind === ts.SyntaxKind.ThisKeyword ? 'this.x' : 'x.y';
  if (ts.isCallExpression(a)) return 'a call';
  if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) return 'a function';
  if (ts.isObjectLiteralExpression(a)) return 'an object literal';
  return 'other';
};
const keyOfMethod = (method) => `${rel(method.getSourceFile().fileName)}:${method.parent.name?.text ?? '(anonymous)'}.${method.name.text}`;

const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const tallies = { sites_by_receiver_form: new Map(), argument_form_at_identity_calls: new Map(), refused: new Map(), no_edge: new Map(), outcome: new Map(), right_by_callee: new Map(), right_by_depth: new Map() };
const hits = []; // every site the rule gives an edge
const wrong = [];
let methodCalls = 0;

for (const sf of program.getSourceFiles()) {
  if (!scored.has(resolve(sf.fileName)) || sf.isDeclarationFile) continue;
  const visit = (node) => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    methodCalls += 1;
    const origin = originOf(node.expression.expression);
    if (origin === null || !ts.isCallExpression(origin.from)) return;
    const identity = identityPositions(origin.from);
    if (identity.positions === undefined) return;
    count(tallies.sites_by_receiver_form, origin.form);
    const position = identity.positions[0];
    const argument = origin.from.arguments[position];
    const form = argument === undefined ? 'no argument there' : argumentForm(argument);
    count(tallies.argument_form_at_identity_calls, form);
    if (form !== 'new X(…)') return;
    if (identity.refused.length > 0) { for (const why of identity.refused) count(tallies.refused, why); return; }
    const owner = classOf(strip(argument).expression);
    if (owner.declaration === undefined) { count(tallies.no_edge, owner.why); return; }
    const method = methodOn(owner.declaration, node.expression.name.text);
    if (method.declaration === undefined) { count(tallies.no_edge, method.why); return; }
    const target = checker.getResolvedSignature(node)?.declaration;
    const at = sf.getLineAndCharacterOfPosition(node.expression.name.getStart(sf));
    const startLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const hit = { file: rel(sf.fileName), line: at.line + 1, start_line: startLine, predicted: keyOfMethod(method.declaration), form: origin.form, callee: calleeText(origin.from, sf) };
    const same = target !== undefined && target.symbol !== undefined && target.symbol === method.declaration.symbol;
    if (same) {
      count(tallies.outcome, 'the compiler names the same method');
      count(tallies.right_by_callee, `${origin.form} | ${hit.callee}`);
      count(tallies.right_by_depth, method.depth === 0 ? 'declared by X' : `declared ${method.depth} parent${method.depth > 1 ? 's' : ''} up`);
      hits.push(hit);
    } else {
      const where = target === undefined ? 'no declaration' : `${rel(target.getSourceFile().fileName)}:${sf === target.getSourceFile() ? '' : ''}${target.parent?.name?.text ?? '?'}.${target.name?.getText() ?? '?'}`;
      count(tallies.outcome, target === undefined ? 'the compiler names no declaration' : 'the compiler names another declaration');
      wrong.push({ ...hit, compiler: where, text: node.getText(sf).replace(/\s+/g, ' ').slice(0, 100) });
    }
  };
  visit(sf);
}

// Lacking pairs whose first call site the rule places on the pair's own target.
const matched = { pairs: 0, by_verdict: new Map(), by_factory: new Map(), records: 0, records_by_factory: new Map() };
if (pairsPath !== '-') {
  const byPlace = new Map();
  for (const hit of hits) for (const line of new Set([hit.line, hit.start_line])) {
    const key = `${hit.file}:${line}`;
    byPlace.set(key, (byPlace.get(key) ?? new Set()).add(hit.predicted));
  }
  const raw = readFileSync(pairsPath);
  for (const line of (pairsPath.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8').split('\n')) {
    if (line === '') continue;
    const record = JSON.parse(line);
    matched.records += 1;
    count(matched.records_by_factory, record.factory ?? '(none)');
    const target = record.pair.split(' > ')[1].replace(/@\d+$/, '');
    if (!byPlace.get(record.at)?.has(target)) continue;
    matched.pairs += 1;
    count(matched.by_verdict, record.verdict);
    count(matched.by_factory, record.factory ?? '(none)');
  }
}

const sorted = (map) => Object.fromEntries([...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
const out = {
  spike: 'checker-widening s40 identity-new',
  root: rel(root) || '.', tsconfig, prefix,
  files_in_the_program_from_the_corpus: files.length,
  method_calls_read: methodCalls,
  sites_whose_receiver_is_set_from_a_call_returning_its_own_parameter: sorted(tallies.sites_by_receiver_form),
  those_sites_by_how_the_argument_is_written: sorted(tallies.argument_form_at_identity_calls),
  new_X_sites_the_rule_refuses: sorted(tallies.refused),
  new_X_sites_with_no_edge: sorted(tallies.no_edge),
  new_X_sites_with_an_edge: sorted(tallies.outcome),
  right_by_where_the_method_is_declared: sorted(tallies.right_by_depth),
  right_by_receiver_form_and_callee: Object.fromEntries(Object.entries(sorted(tallies.right_by_callee)).slice(0, 40)),
  wrong_sites: wrong,
  lacking_pair_records_read: matched.records,
  lacking_pairs_whose_first_site_the_rule_places_on_the_pairs_target: matched.pairs,
  those_by_the_classifiers_verdict: sorted(matched.by_verdict),
  those_by_the_classifiers_factory: Object.fromEntries(Object.entries(sorted(matched.by_factory)).slice(0, 25)),
  all_records_by_factory_top: Object.fromEntries(Object.entries(sorted(matched.records_by_factory)).slice(0, 12)),
};
writeFileSync(outPath, JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify({ ...out, wrong_sites: wrong.length, right_by_receiver_form_and_callee: Object.fromEntries(Object.entries(out.right_by_receiver_form_and_callee).slice(0, 12)) }, null, 1));
