#!/usr/bin/env node
/**
 * Spike s35: what reading `x.get(IX).m()` would reach where `IX` is a decorator constant
 * (`export const IX = createDecorator<IX>('x')`), on a card that already has the compiler's
 * target for every call. Throwaway: it parses with the TypeScript parser and resolves nothing.
 *
 *   node --max-old-space-size=12000 reach.mjs <corpus root> <card.json> <mast repo, for its typescript> <graph.db of the corpus>
 *
 * A site is a call `E.m(…)` where `E` is `<anything>.get(IX)` written in place, or a `const`
 * of the enclosing function set to that, and `IX` is a constant some file sets to
 * `createDecorator<X>(…)`. The simulated rule says the call goes to `X.m`. It is judged by
 * the pairs the card has for the enclosing declaration and the method name. A target on a
 * type that `X` extends, by the names of the index's EXTENDS edges, is the same answer: the
 * walk goes up.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';

const [root, cardPath, repo, dbPath] = process.argv.slice(2);
const require = createRequire(join(repo, 'package.json'));
const ts = require('typescript');
// name -> names it extends, over the whole index. By name only: two types of one name are one here.
const parents = new Map();
{
  const db = require('better-sqlite3')(dbPath, { readonly: true });
  for (const row of db.prepare("SELECT f.name AS a, t.name AS b FROM edges e JOIN symbols f ON f.id = e.from_id JOIN symbols t ON t.id = e.to_id WHERE e.edge_type = 'EXTENDS'").all()) {
    parents.set(row.a, (parents.get(row.a) ?? new Set()).add(row.b));
  }
  db.close();
}
const above = (name, seen = new Set()) => {
  for (const parent of parents.get(name) ?? []) if (!seen.has(parent)) { seen.add(parent); above(parent, seen); }
  return seen;
};
const card = JSON.parse(readFileSync(cardPath, 'utf8'));
const calls = card.items['edge: POTENTIAL_CALL'];
const bucketOf = new Map();
for (const bucket of ['agree', 'lacks', 'wrong']) for (const key of calls[bucket]) bucketOf.set(key, bucket);
// caller -> method name -> [{ owner, bucket, key }], for the pairs the compiler has.
const reference = new Map();
const files = new Set();
for (const bucket of ['agree', 'lacks']) {
  for (const key of calls[bucket]) {
    const [caller, target] = key.split(' > ');
    files.add(caller.slice(0, caller.indexOf(':')));
    const name = target.slice(target.lastIndexOf(':') + 1).replace(/@\d+$/, '');
    const dot = name.lastIndexOf('.');
    if (dot === -1) continue;
    const byMethod = reference.get(caller) ?? new Map();
    byMethod.set(name.slice(dot + 1), [...(byMethod.get(name.slice(dot + 1)) ?? []), { owner: name.slice(0, dot), bucket, key }]);
    reference.set(caller, byMethod);
  }
}

// Every decorator constant of the corpus, by name: const name -> set of type arguments written.
const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git' || entry === 'out') continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(entry) && !entry.endsWith('.d.ts')) out.push(path);
  }
  return out;
};
const all = walk(root);
const decorators = new Map();
const makers = new Map();
const forms = { 'createDecorator<X>, constant of the same name': 0, 'createDecorator<X>, constant of another name': 0, 'createDecorator with no type argument': 0 };
const DECLARED = /(?:export\s+)?const\s+(\w+)\s*(?::\s*ServiceIdentifier<([\w.]+)>\s*)?=\s*(\w+)(?:<([^>(]+)>)?\s*\(/g;
for (const path of all) {
  const text = readFileSync(path, 'utf8');
  if (!text.includes('Decorator')) continue;
  for (const m of text.matchAll(DECLARED)) {
    const [, name, annotated, maker, typeArgs] = m;
    if (!/Decorator$/.test(maker)) continue;
    makers.set(maker, (makers.get(maker) ?? 0) + 1);
    const said = annotated ?? typeArgs?.split(',').pop()?.trim();
    if (maker === 'createDecorator') {
      if (said === undefined) forms['createDecorator with no type argument'] += 1;
      else forms[`createDecorator<X>, constant of ${said === name ? 'the same' : 'another'} name`] += 1;
    }
    if (said === undefined) continue;
    decorators.set(name, (decorators.get(name) ?? new Set()).add(said));
  }
}

// The name the card gives the declaration a node is in: `Class.method`, or a top-level function or constant.
const callerOf = (node) => {
  let name = null;
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if ((ts.isMethodDeclaration(at) || ts.isGetAccessor(at) || ts.isSetAccessor(at) || ts.isConstructorDeclaration(at)) && ts.isClassLike(at.parent) && at.parent.name !== undefined) {
      name = `${at.parent.name.text}.${ts.isConstructorDeclaration(at) ? 'constructor' : at.name.getText()}`;
    } else if (ts.isFunctionDeclaration(at) && at.name !== undefined && ts.isSourceFile(at.parent)) name = at.name.text;
    else if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) && ts.isSourceFile(at.parent.parent.parent)) name = at.name.text;
    else if (ts.isClassLike(at) && at.name !== undefined && name === null) name = at.name.text;
  }
  return name;
};
// A cast is not read through: `x.get(IX) as Impl` is an `Impl`, and mast reads no constant set to a cast.
const unwrap = (e) => (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) ? unwrap(e.expression) : e);
// `<anything>.get(IX)` -> { given: 'IX', on: '<anything>' }
const getOf = (e) => {
  const call = unwrap(e);
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'get') return null;
  if (call.arguments.length !== 1 || !ts.isIdentifier(call.arguments[0]) || call.typeArguments !== undefined) return null;
  return { given: call.arguments[0].text, on: call.expression.expression.getText() };
};
const enclosingFunction = (node) => {
  for (let at = node.parent; at !== undefined; at = at.parent) if (ts.isFunctionLike(at)) return at;
  return null;
};

const tally = new Map();
const count = (name, by = 1) => tally.set(name, (tally.get(name) ?? 0) + by);
const samples = new Map();
const sample = (name, line) => { const s = samples.get(name) ?? []; if (s.length < (name === 'another owner' ? 200 : 12)) s.push(line); samples.set(name, s); };
const gained = new Set();
const receivers = new Map();
let sites = 0;
for (const file of files) {
  let text;
  try { text = readFileSync(join(root, file), 'utf8'); } catch { continue; }
  if (!text.includes('.get(')) continue;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // const name -> [{ fn, given, on }] for `const v = x.get(IX)`
  const locals = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && node.type === undefined && (node.parent.flags & ts.NodeFlags.Const) !== 0) {
      const got = getOf(node.initializer);
      if (got !== null) locals.push({ name: node.name.text, fn: enclosingFunction(node), ...got });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const judge = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const receiver = unwrap(node.expression.expression);
      let got = getOf(receiver);
      let how = 'x.get(IX).m()';
      if (got === null && ts.isIdentifier(receiver)) {
        // The nearest function around the call that declares a constant of the name.
        for (let fn = enclosingFunction(node); fn !== null && got === null; fn = enclosingFunction(fn)) {
          const local = locals.find((each) => each.name === receiver.text && each.fn === fn);
          if (local !== undefined) { got = local; how = 'const v = x.get(IX); v.m()'; }
        }
      }
      const types = got === null ? undefined : decorators.get(got.given);
      if (got !== null && types !== undefined) {
        sites += 1;
        receivers.set(got.on.replace(/^this\./, 'this.').slice(0, 40), (receivers.get(got.on.slice(0, 40)) ?? 0) + 1);
        const method = node.expression.name.text;
        const caller = `${file}:${callerOf(node)}`;
        const at = `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}  ${got.on}.get(${got.given}).${method}()`;
        const has = reference.get(caller)?.get(method);
        if (types.size > 1) { count(`${how}: the constant's name is declared with two types in the corpus`); }
        else if (!reference.has(caller)) { count(`${how}: the card has no caller of the name this script gives`); sample('no caller', `${at}  as ${caller}`); }
        else if (has === undefined) { count(`${how}: the compiler has no call pair for the method name`); sample('no pair', at); }
        else {
          const [type] = [...types];
          const same = has.filter((pair) => pair.owner === type.split('.').pop());
          if (same.length > 0) {
            for (const pair of same) {
              count(`${how}: the compiler's target is ${pair.bucket === 'lacks' ? 'X.m, and mast LACKS it' : 'X.m, and mast has it already'}`);
              if (pair.bucket === 'lacks') gained.add(pair.key);
            }
          } else if (has.some((pair) => above(type.split('.').pop()).has(pair.owner))) {
            for (const pair of has.filter((each) => above(type.split('.').pop()).has(each.owner))) {
              count(`${how}: the compiler's target is on a type X extends, and mast ${pair.bucket === 'lacks' ? 'LACKS it' : 'has it already'}`);
              if (pair.bucket === 'lacks') gained.add(pair.key);
            }
          } else {
            count(`${how}: the compiler's targets of that name are on a type X does not extend`);
            sample('another owner', `${at}  X=${type}  compiler: ${has.map((pair) => `${pair.owner} (${pair.bucket})`).join(', ')}`);
          }
        }
      }
    }
    ts.forEachChild(node, judge);
  };
  judge(source);
}

console.log(`card: ${calls.agree.length} agree, ${calls.lacks.length} lacks, ${calls.wrong.length} wrong; files with a caller: ${files.size}; files parsed for decorators: ${all.length}`);
console.log(`\ndecorator constants, by the function that makes them:`);
for (const [maker, n] of [...makers].sort((a, b) => b[1] - a[1])) console.log(String(n).padStart(8), maker);
for (const [form, n] of Object.entries(forms)) console.log(String(n).padStart(8), form);
console.log(String([...decorators.values()].filter((types) => types.size > 1).length).padStart(8), 'constant names declared with two different types somewhere in the corpus');
console.log(`\ncall sites \`E.m()\` where E is \`x.get(IX)\` and IX is a decorator constant: ${sites}`);
for (const [name, n] of [...tally].sort()) console.log(String(n).padStart(8), name);
console.log(`\ndistinct lacking pairs the simulated rule reaches: ${gained.size} of ${calls.lacks.length}`);
console.log(`\nwhat \`get\` is called on, the 15 most common:`);
for (const [on, n] of [...receivers].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(String(n).padStart(8), on);
for (const [name, lines] of samples) { console.log(`\nfirst ${lines.length} of "${name}":`); for (const line of lines) console.log('  ' + line); }
