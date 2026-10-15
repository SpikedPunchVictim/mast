#!/usr/bin/env node
/**
 * Spike s44 for checker-widening: a method called on what a call returns, when the call is
 * given a class by its bare name (`inst.createInstance(X).m()`), alone or as the argument
 * of a call that returns the value it is given (`this._register(inst.createInstance(X))`).
 *
 *   node class-argument.mjs <corpus root> <tsconfig> <prefix or ''> <pairs.jsonl.gz or -> <card.json or -> <out.json>
 *
 * Reads the corpus, the per-pair records `s20-what-still-lacks/why-lacking.mjs` wrote and a
 * scorecard card of the build being asked about (its lacking pairs say which records are
 * still lacking). Writes `<out.json>` only. Needs no index and no `dist/`.
 *
 * WHAT IS COUNTED (nothing here is built):
 *   a method call `R.m()` where R is a call, `this.f` or a name with no annotation set from
 *   a call. Calls that return the value they are given (the rule of s40, its guards kept)
 *   are read through, up to three deep, when the argument there is itself a call. The call
 *   reached, K, has an argument that is a bare name bound to one class of the corpus, X
 *   (the first such argument). The edge predicted goes to `m` declared by X or a class it
 *   extends. Sites are grouped by how K's callee is declared.
 *
 * The checker is asked which declaration a name binds to, which declaration K resolves to
 * (to print how it is declared), whether the type of K is X's instance type (an upper
 * bound, not something the resolver can ask), and which declaration `R.m()` resolves to.
 * The helpers up to `methodOn` are those of s40's identity-new.mjs, unchanged.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const ts = createRequire(join(REPO, 'package.json'))('typescript');
const [rootArg, tsconfig, prefix, pairsPath, cardPath, outPath] = process.argv.slice(2);
if (!rootArg || !tsconfig || prefix === undefined || !pairsPath || !cardPath || !outPath) {
  console.error("usage: class-argument.mjs <corpus root> <tsconfig> <prefix or ''> <pairs.jsonl.gz or -> <card.json or -> <out.json>");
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
const keyOfMethod = (method) => `${rel(method.getSourceFile().fileName)}:${method.parent.name?.text ?? '(anonymous)'}.${method.name.text}`;
const oneLine = (text) => text.replace(/\s+/g, ' ');

/** How K's callee is declared: the signature the compiler picked, and how many there are. */
function formOf(call) {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (declaration === undefined || !ts.isFunctionLike(declaration)) return { text: '(no declaration)', count: 0 };
  const sf = declaration.getSourceFile();
  const typeParameters = declaration.typeParameters === undefined ? '' : `<${declaration.typeParameters.map((p) => oneLine(p.getText(sf))).join(', ')}>`;
  const parameters = declaration.parameters.map((p) => oneLine(p.getText(sf))).join(', ');
  const owner = declaration.parent?.name?.getText?.(sf) ?? '';
  const name = declaration.name?.getText(sf) ?? '(anonymous)';
  const where = inCorpus(declaration) ? rel(sf.fileName) : '(outside the corpus)';
  const count = (declaration.symbol?.declarations ?? []).filter((d) => ts.isFunctionLike(d)).length;
  return { text: `${where} ${owner}${owner ? '.' : ''}${name}${typeParameters}(${parameters}): ${declaration.type === undefined ? '(none written)' : oneLine(declaration.type.getText(sf))}`.slice(0, 330), count };
}

const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const groups = new Map(); // form -> tallies
const groupOf = (key) => {
  if (!groups.has(key)) groups.set(key, { sites: 0, direct: 0, through_a_call_returning_its_argument: 0, the_compiler_types_the_call_as_X: 0, same_method: 0, another_or_none: 0, no_edge: new Map(), lacking_pairs_placed: 0 });
  return groups.get(key);
};
const innerWithNoClass = new Map();
const hits = [];
const wrong = [];
let methodCalls = 0;
let setFromACall = 0;

for (const sf of program.getSourceFiles()) {
  if (!scored.has(resolve(sf.fileName)) || sf.isDeclarationFile) continue;
  const visit = (node) => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    methodCalls += 1;
    const origin = originOf(node.expression.expression);
    if (origin === null || !ts.isCallExpression(origin.from)) return;
    setFromACall += 1;
    let call = origin.from;
    let through = 0;
    for (; through < 3; through++) {
      const identity = identityPositions(call);
      if (identity.positions === undefined || identity.refused.length > 0) break;
      const argument = call.arguments[identity.positions[0]];
      if (argument === undefined || !ts.isCallExpression(strip(argument))) break;
      call = strip(argument);
    }
    let owner = null;
    let position = -1;
    for (const [i, argument] of call.arguments.entries()) {
      const a = strip(argument);
      if (!ts.isIdentifier(a)) continue;
      const found = classOf(a);
      if (found.declaration !== undefined) { owner = found.declaration; position = i; break; }
    }
    if (owner === null) { if (through > 0) count(innerWithNoClass, calleeText(call, call.getSourceFile())); return; }
    const form = formOf(call);
    const group = groupOf(`${form.text} | declarations: ${form.count} | the class is argument ${position}`);
    group.sites += 1;
    if (through > 0) group.through_a_call_returning_its_argument += 1; else group.direct += 1;
    const type = checker.getTypeAtLocation(call);
    const typedAsX = type.symbol !== undefined && type.symbol === owner.symbol;
    if (typedAsX) group.the_compiler_types_the_call_as_X += 1;
    const method = methodOn(owner, node.expression.name.text);
    if (method.declaration === undefined) { count(group.no_edge, method.why); return; }
    const target = checker.getResolvedSignature(node)?.declaration;
    const at = sf.getLineAndCharacterOfPosition(node.expression.name.getStart(sf));
    const startLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const hit = { file: rel(sf.fileName), line: at.line + 1, start_line: startLine, predicted: keyOfMethod(method.declaration), form: origin.form, through, group };
    if (target !== undefined && target.symbol !== undefined && target.symbol === method.declaration.symbol) {
      group.same_method += 1;
      hits.push(hit);
    } else {
      group.another_or_none += 1;
      const where = target === undefined ? 'no declaration' : `${rel(target.getSourceFile().fileName)}:${target.parent?.name?.text ?? '?'}.${target.name?.getText() ?? '?'}`;
      wrong.push({ file: hit.file, line: hit.line, predicted: hit.predicted, compiler: where, typed_as_X: typedAsX, callee: form.text.slice(0, 120), text: oneLine(node.getText(sf)).slice(0, 110) });
    }
  };
  visit(sf);
}

// Records still lacking in the card whose first call site is a hit on the pair's own target.
const matched = { records: 0, still_lacking: 0, placed: 0, by_factory: new Map() };
if (pairsPath !== '-') {
  const lacksNow = cardPath === '-' ? null : new Set(JSON.parse(readFileSync(cardPath, 'utf8')).items['edge: POTENTIAL_CALL'].lacks);
  const byPlace = new Map();
  for (const hit of hits) for (const line of new Set([hit.line, hit.start_line])) {
    const key = `${hit.file}:${line}`;
    if (!byPlace.has(key)) byPlace.set(key, new Map());
    byPlace.get(key).set(hit.predicted, hit.group);
  }
  const raw = readFileSync(pairsPath);
  for (const line of (pairsPath.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8').split('\n')) {
    if (line === '') continue;
    const record = JSON.parse(line);
    matched.records += 1;
    if (lacksNow !== null && !lacksNow.has(record.pair)) continue;
    matched.still_lacking += 1;
    const group = byPlace.get(record.at)?.get(record.pair.split(' > ')[1].replace(/@\d+$/, ''));
    if (group === undefined) continue;
    matched.placed += 1;
    group.lacking_pairs_placed += 1;
    count(matched.by_factory, record.factory ?? '(none)');
  }
}

const sorted = (map) => Object.fromEntries([...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
const total = { sites: 0, direct: 0, through_a_call_returning_its_argument: 0, the_compiler_types_the_call_as_X: 0, same_method: 0, another_or_none: 0, lacking_pairs_placed: 0 };
for (const g of groups.values()) for (const k of Object.keys(total)) total[k] += g[k];
const out = {
  spike: 'checker-widening s44 class-argument',
  root: rel(root) || '.', tsconfig, prefix,
  files_in_the_program_from_the_corpus: files.length,
  method_calls_read: methodCalls,
  sites_whose_receiver_is_set_from_a_call: setFromACall,
  sites_where_the_call_reached_is_given_a_class_by_its_bare_name: total,
  by_how_the_callee_is_declared: Object.fromEntries([...groups].sort((a, b) => b[1].sites - a[1].sites).map(([k, g]) => [k, { ...g, no_edge: sorted(g.no_edge) }])),
  read_through_and_the_call_reached_is_given_no_class: Object.fromEntries(Object.entries(sorted(innerWithNoClass)).slice(0, 40)),
  read_through_and_given_no_class_total: [...innerWithNoClass.values()].reduce((a, b) => a + b, 0),
  sites_where_the_compiler_names_another_method_or_none: wrong,
  lacking_pair_records_read: matched.records,
  of_them_still_lacking_in_the_card: matched.still_lacking,
  of_those_placed_on_the_pairs_target_by_their_first_site: matched.placed,
  placed_by_the_classifiers_factory: Object.fromEntries(Object.entries(sorted(matched.by_factory)).slice(0, 25)),
};
writeFileSync(outPath, JSON.stringify(out, null, 1) + '\n');
const top = Object.entries(out.by_how_the_callee_is_declared).slice(0, 14);
console.log(JSON.stringify({ ...out, by_how_the_callee_is_declared: Object.fromEntries(top), groups: groups.size, sites_where_the_compiler_names_another_method_or_none: wrong.length }, null, 1));
