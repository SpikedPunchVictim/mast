#!/usr/bin/env node
// s68 follow-up (2026-10-18): split the A, E, P and O classes by the condition
// the landed rules D315/D316/D317/D318 actually require, so the size of the
// unread half is measured rather than inferred.
//
//   A (D315): an array method's callback takes the element type written on the
//   receiver — a parameter, a `this.field` or a constructor parameter property.
//   Split: plain array annotation the rule binds / a local / a dotted or call
//   result / no annotation / a non-array type / an excluded method.
//
//   E (D316): the callback parameter's type is the type argument of an
//   `Event<X>`-typed member, and the rule reads it only when that member is
//   declared in the caller's file. Split: same file / another file.
//
//   P (D317): the `.then` callback takes what a `Promise<X>` annotation holds.
//   Split: a bound annotation / a call result / a local / no annotation.
//
//   O (D318): the callback is a property of an object-literal argument, and
//   the rule reads it only when the callee's declaration is in the caller's
//   file and the parameter at that position writes an inline type literal.
//   Split: {same file, another file} x {inline type literal, named type}, plus
//   the object literals that are not a direct call argument at all.
//
// Syntax only (typescript createSourceFile, no checker), name-based like s68's
// own classifiers: a name may have declarations in several files, so a
// declaration in the caller's file is a necessary condition, not a proof.
//
//   node split-limits.mjs <g12c.jsonl.gz> <vscode root> <mast repo root> <out.txt>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const [, , inPath, root, repo, outPath] = process.argv;
const ts = createRequire(path.join(repo, 'package.json'))('typescript');

const records = zlib
  .gunzipSync(fs.readFileSync(inPath))
  .toString('utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const E = records.filter((r) => (r.cls ?? '').startsWith('E '));
const O = records.filter((r) => (r.cls ?? '').startsWith('O '));
const A = records.filter((r) => (r.cls ?? '').startsWith('A '));
const P = records.filter((r) => (r.cls ?? '').startsWith('P '));

const isFnValue = (n) =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);
const rootIdent = (e) => {
  while (true) {
    if (ts.isIdentifier(e)) return e;
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = e.expression;
    else if (ts.isCallExpression(e)) e = e.expression;
    else if (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
    else if (ts.isAwaitExpression(e)) e = e.expression;
    else return null;
  }
};

const fileCache = new Map();
const sf = (f) => {
  if (!fileCache.has(f)) {
    let text;
    try {
      text = fs.readFileSync(path.join(root, f), 'utf8');
    } catch {
      text = '';
    }
    fileCache.set(f, ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  }
  return fileCache.get(f);
};

/** The call expression a record's first call site names, by line and text prefix. */
function findCall(r) {
  const at = r.at ?? '';
  const file = at.slice(0, at.lastIndexOf(':'));
  const line = Number(at.slice(at.lastIndexOf(':') + 1));
  const s = sf(file);
  const prefix = r.text.replace(/\s+/g, '').slice(0, 24);
  let found = null;
  const visit = (n) => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const ln = s.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      const ln2 = s.getLineAndCharacterOfPosition(n.expression.getEnd()).line + 1;
      if ((ln === line || ln2 === line) && n.getText().replace(/\s+/g, '').startsWith(prefix)) {
        found = n;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(s);
  return { call: found, file };
}

// ---------------------------------------------------------------------------
// The record's `text` is the *lacking* call (`e.status()`), not the outer call
// that passes the callback. Find the inner call, walk up to the callback it is
// written in, and from there to what the callback is passed to — the same walk
// callback-classify.mjs does.
// ---------------------------------------------------------------------------
const propName = (p) => (p.name === undefined ? '' : p.name.getText());

function callbackOf(inner, rootName) {
  let nearest = null;
  for (let n = inner.parent; n; n = n.parent) {
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)) {
      if (nearest === null) nearest = n;
      // The callback is the function that declares the receiver, which is what
      // callback-classify.mjs walks to: a lacking call nested in another
      // function inside the callback still reads the outer callback's parameter.
      if (rootName !== null && (n.parameters ?? []).some((p) => ts.isIdentifier(p.name) && p.name.text === rootName)) return n;
    }
  }
  return nearest;
}

function rootNameOf(recvText) {
  const m = /^[A-Za-z_$][\w$]*/.exec(recvText ?? '');
  return m === null || m[0] === 'this' ? null : m[0];
}

function passSiteOf(cb) {
  let p = cb.parent;
  while (ts.isParenthesizedExpression(p)) p = p.parent;
  if (p === undefined || p === null) return { kind: 'none' };
  if (ts.isCallExpression(p) && p.arguments.includes(cb)) return { kind: 'call', call: p, argIdx: p.arguments.indexOf(cb) };
  if (ts.isNewExpression(p) && (p.arguments ?? []).includes(cb)) return { kind: 'new' };
  if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.parent)) return { kind: 'literal', ol: p.parent, property: p };
  if (ts.isMethodDeclaration(cb) && ts.isObjectLiteralExpression(p)) return { kind: 'literal', ol: p, property: null };
  if (ts.isVariableDeclaration(p)) return { kind: 'var' };
  if (ts.isBinaryExpression(p)) return { kind: 'assign' };
  if (ts.isPropertyDeclaration(p)) return { kind: 'prop' };
  return { kind: 'other' };
}

function findSite(r) {
  const { call, file } = findCall(r);
  if (call === null) return { bin: 'site-not-found', file };
  const cb = callbackOf(call, rootNameOf(r.recvText));
  if (cb === null) return { bin: 'callback-not-found', file };
  return { bin: 'found', file, cb, ...passSiteOf(cb) };
}

function oSite(r) {
  const s = findSite(r);
  if (s.bin !== 'found') return s;
  if (s.kind !== 'literal') return { bin: `callback-not-a-property (${s.kind})`, file: s.file };
  const p = s.ol.parent;
  if (ts.isCallExpression(p) && p.arguments.includes(s.ol)) {
    const c = p.expression;
    const callee = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.getText() : c.getText().slice(0, 30);
    const form = ts.isIdentifier(c) ? 'bare' : ts.isPropertyAccessExpression(c) ? 'member' : 'other';
    const head = ts.isPropertyAccessExpression(c) ? rootIdent(c.expression) : null;
    return { bin: 'argument', file: s.file, callee, form, head: head?.getText() ?? null, argIdx: p.arguments.indexOf(s.ol) };
  }
  if (ts.isNewExpression(p) && (p.arguments ?? []).includes(s.ol)) return { bin: 'new argument', file: s.file };
  if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p)) return { bin: 'nested object literal', file: s.file };
  return { bin: 'object literal in another position', file: s.file };
}

// ---------------------------------------------------------------------------
// E sites: the receiver's declared type name, resolved syntactically.
// ---------------------------------------------------------------------------
function enclosingClass(n) {
  for (let p = n.parent; p; p = p.parent) if (ts.isClassDeclaration(p) || ts.isClassExpression(p)) return p;
  return null;
}

function headTypeName(t) {
  if (t === undefined || t === null) return null;
  if (ts.isParenthesizedTypeNode(t)) return headTypeName(t.type);
  if (ts.isTypeReferenceNode(t)) return t.typeName.getText();
  if (ts.isTypeLiteralNode(t)) return '(inline)';
  return null;
}

function fieldTypeHead(cls, field) {
  for (const m of cls.members) {
    if ((ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) && propName(m) === field) {
      const head = headTypeName(m.type);
      if (head !== null) return head;
      if (m.initializer && ts.isNewExpression(m.initializer)) return m.initializer.expression.getText();
      return null;
    }
    if (ts.isConstructorDeclaration(m)) {
      for (const q of m.parameters) {
        if (ts.isParameterPropertyDeclaration(q, m) && q.name.getText() === field) return headTypeName(q.type);
      }
    }
  }
  return null;
}

function paramTypeHead(fn, name) {
  for (const q of fn.parameters) if (ts.isIdentifier(q.name) && q.name.text === name) return headTypeName(q.type);
  return null;
}

function visibleTypeHead(start, name) {
  for (let n = start; n; n = n.parent) {
    if (
      isFnValue(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isConstructorDeclaration(n) ||
      ts.isGetAccessorDeclaration(n) ||
      ts.isSetAccessorDeclaration(n)
    ) {
      const head = paramTypeHead(n, name);
      if (head !== null) return { head, where: 'parameter' };
    }
    if (ts.isBlock(n) || ts.isSourceFile(n)) {
      for (const st of n.statements) {
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || d.name.text !== name) continue;
          const head = headTypeName(d.type);
          if (head !== null) return { head, where: 'variable' };
          if (d.initializer && ts.isNewExpression(d.initializer)) return { head: d.initializer.expression.getText(), where: 'variable' };
          return { head: null, where: 'variable-unannotated' };
        }
      }
    }
  }
  return { head: null, where: 'not-found' };
}

function eSite(r) {
  const s = findSite(r);
  if (s.bin !== 'found') return s;
  if (s.kind !== 'call' || !ts.isPropertyAccessExpression(s.call.expression)) return { bin: 'not-member-call', file: s.file };
  const call = s.call;
  const file = s.file;
  const recv = call.expression.expression;
  const member = call.expression.name.getText();
  if (recv.kind === ts.SyntaxKind.ThisKeyword) {
    const cls = enclosingClass(call);
    return { bin: 'receiver', file, member, head: cls?.name?.text ?? null, form: 'this' };
  }
  if (ts.isPropertyAccessExpression(recv) && recv.expression.kind === ts.SyntaxKind.ThisKeyword) {
    const cls = enclosingClass(call);
    if (cls === null) return { bin: 'receiver', file, member, head: null, form: 'this-field' };
    return { bin: 'receiver', file, member, head: fieldTypeHead(cls, recv.name.getText()), form: 'this-field' };
  }
  if (ts.isIdentifier(recv)) {
    const v = visibleTypeHead(call, recv.text);
    return { bin: 'receiver', file, member, head: v.head, form: `ident-${v.where}` };
  }
  return { bin: 'receiver', file, member, head: null, form: 'dotted-or-call' };
}

// ---------------------------------------------------------------------------
// A and P: the receiver's own annotation, which is always in the caller's
// file. D315 binds an element for a parameter, a `this.field` or a
// constructor parameter property written `T[]`/readonly/Array/ReadonlyArray;
// D317 binds a promise value for one written `Promise<X>`.
// ---------------------------------------------------------------------------
const A_METHODS = new Set(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'forEach', 'map', 'some', 'sort', 'toSorted']);

function fieldDeclOf(cls, name) {
  for (const m of cls.members) {
    if ((ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) && propName(m) === name) return { found: true, node: m.type ?? null };
    if (ts.isConstructorDeclaration(m)) {
      for (const q of m.parameters) {
        if (ts.isParameterPropertyDeclaration(q, m) && q.name.getText() === name) return { found: true, node: q.type ?? null };
      }
    }
  }
  return { found: false, node: null };
}

function visibleTypeNode(start, name) {
  for (let n = start; n; n = n.parent) {
    if (isFnValue(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) {
      for (const q of n.parameters) {
        if (ts.isIdentifier(q.name) && q.name.text === name) return q.type ? { node: q.type, where: 'parameter' } : { node: null, where: 'parameter-unannotated' };
      }
    }
    if (ts.isBlock(n) || ts.isSourceFile(n)) {
      for (const st of n.statements) {
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || d.name.text !== name) continue;
          return d.type ? { node: d.type, where: 'local' } : { node: null, where: 'local-unannotated' };
        }
      }
    }
  }
  return { node: null, where: 'not-found' };
}

/** Whether `this` at the call is the class's own, not a nested function's. */
function thisIsTheClass(call, cls) {
  for (let n = call.parent; n && n !== cls; n = n.parent) {
    if (ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) return false;
  }
  return true;
}

function receiverBinding(call) {
  const recv = call.expression.expression;
  const text = recv.getText().replace(/\s+/g, '');
  if (text === 'this') return { where: 'this', node: null };
  const field = /^this\.([A-Za-z_$][\w$]*)$/.exec(text);
  if (field !== null) {
    const cls = enclosingClass(call);
    if (cls === null) return { where: 'field-not-in-a-class', node: null };
    if (!thisIsTheClass(call, cls)) return { where: 'own-this', node: null };
    const d = fieldDeclOf(cls, field[1]);
    return d.found ? { node: d.node, where: 'field' } : { where: 'field-not-in-this-class', node: null };
  }
  if (/^[A-Za-z_$][\w$]*$/.test(text)) return visibleTypeNode(call, text);
  if (text.includes('(')) return { where: 'call-result', node: null };
  if (text.includes('[')) return { where: 'element-access', node: null };
  if (text.includes('.')) return { where: 'dotted', node: null };
  return { where: 'other', node: null };
}

function arrayElementOf(t) {
  if (t === undefined || t === null) return null;
  if (ts.isParenthesizedTypeNode(t)) return arrayElementOf(t.type);
  if (ts.isArrayTypeNode(t)) return t.elementType;
  if (ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.ReadonlyKeyword) return arrayElementOf(t.type);
  if (ts.isTypeReferenceNode(t) && /^(Readonly)?Array$/.test(t.typeName.getText()) && t.typeArguments?.length === 1) return t.typeArguments[0];
  return null;
}

function promisedTypeOf(t) {
  if (t === undefined || t === null || !ts.isTypeReferenceNode(t)) return null;
  if (t.typeName.getText() !== 'Promise' || t.typeArguments?.length !== 1) return null;
  return t.typeArguments[0];
}

function aSite(r) {
  const s = findSite(r);
  if (s.bin !== 'found') return s;
  if (s.kind !== 'call' || !ts.isPropertyAccessExpression(s.call.expression)) return { bin: 'not-member-call', file: s.file };
  const method = s.call.expression.name.getText();
  const b = receiverBinding(s.call);
  return { bin: 'receiver', file: s.file, method, ...b };
}

function pSite(r) {
  const s = findSite(r);
  if (s.bin !== 'found') return s;
  if (s.kind !== 'call' || !ts.isPropertyAccessExpression(s.call.expression)) return { bin: 'not-member-call', file: s.file };
  const method = s.call.expression.name.getText();
  const b = receiverBinding(s.call);
  return { bin: 'receiver', file: s.file, method, ...b };
}
// ---------------------------------------------------------------------------
// Corpus index: only the names the two classes name.
// ---------------------------------------------------------------------------
const eNames = new Set(E.map((r) => r.outerName).filter(Boolean));
const oSites = new Map();
for (const r of O) oSites.set(r, oSite(r));
const oNames = new Set([...oSites.values()].map((s) => s.callee).filter(Boolean));

const eSites = new Map();
for (const r of E) eSites.set(r, eSite(r));
const E_NAME = eNames;

const skip = new Set(['node_modules', '.git', 'out', '.build']);
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) files.push(p);
    else if (e.name.endsWith('.d.ts') && /vs\/(base|editor|platform|workbench)|vscode\.d\.ts|typings\//.test(p)) files.push(p);
  }
})(root);

// file -> Map<memberName, [{owner, form, listener}]>  (every `Event<X>` form)
const fileEventDecls = new Map();
const localTypes = new Map();
const localTopFns = new Map();
const localClassMembers = new Map();
const declsByName = new Map();
const fileOf = new Map();

function paramShapes(fn) {
  return (fn.parameters ?? []).map((p) => {
    let t = p.type;
    if (t === undefined) return { kind: 'none' };
    while (ts.isParenthesizedTypeNode(t)) t = t.type;
    // D318 reads an `object_type` and nothing else: a union or an intersection
    // around one is not read, even where the literal is written inside it.
    if (ts.isUnionTypeNode(t)) return { kind: 'union' };
    if (ts.isIntersectionTypeNode(t)) {
      const props = new Map();
      let literal = false;
      for (const m of t.types) {
        if (!ts.isTypeLiteralNode(m)) continue;
        literal = true;
        for (const q of m.members) {
          const nm = propName(q);
          props.set(nm, ts.isMethodSignature(q) || (q.type && fnTypeOf(q.type) !== null) ? 'fn' : 'other');
        }
      }
      return literal ? { kind: 'intersection', props } : { kind: 'named' };
    }
    if (ts.isTypeLiteralNode(t)) {
      const props = new Map();
      for (const m of t.members) {
        const nm = propName(m);
        if (ts.isPropertySignature(m) && m.type && fnTypeOf(m.type) !== null) props.set(nm, 'fn');
        else if (ts.isMethodSignature(m)) props.set(nm, 'fn');
        else props.set(nm, 'other');
      }
      return { kind: 'inline', props };
    }
    if (ts.isTypeReferenceNode(t)) return { kind: 'named' };
    return { kind: 'other' };
  });
}

function addDecl(name, node, fn, file, owner) {
  if (!E_NAME.has(name) && !oNames.has(name)) return;
  if (!declsByName.has(name)) declsByName.set(name, []);
  declsByName.get(name).push({ file, owner, form: ts.SyntaxKind[node.kind], params: paramShapes(fn) });
  if (owner === null) {
    if (!localTopFns.has(file)) localTopFns.set(file, new Set());
    localTopFns.get(file).add(name);
  } else {
    if (!localClassMembers.has(file)) localClassMembers.set(file, new Map());
    const m = localClassMembers.get(file);
    if (!m.has(owner)) m.set(owner, new Set());
    m.get(owner).add(name);
  }
}

function addEvent(file, owner, member, form, node, typeNode) {
  if (typeNode === undefined || typeNode === null) return;
  if (!ts.isTypeReferenceNode(typeNode) || typeNode.typeName.getText() !== 'Event' || typeNode.typeArguments?.length !== 1) return;
  if (!fileEventDecls.has(file)) fileEventDecls.set(file, new Map());
  const m = fileEventDecls.get(file);
  if (!m.has(member)) m.set(member, []);
  m.get(member).push({ owner, form, listener: typeNode.typeArguments[0].getText() });
}

for (const f of files) {
  let text;
  try {
    text = fs.readFileSync(f, 'utf8');
  } catch {
    continue;
  }
  let hit = false;
  for (const n of E_NAME) if (text.includes(n)) { hit = true; break; }
  if (!hit) for (const n of oNames) if (text.includes(n)) { hit = true; break; }
  if (!hit) continue;
  const rel = path.relative(root, f);
  if (!fileOf.has(f)) fileOf.set(f, rel);
  const s = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const visit = (n) => {
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) {
      const owner = n.name?.text ?? '(anonymous)';
      if (!localTypes.has(rel)) localTypes.set(rel, new Set());
      localTypes.get(rel).add(owner);
      for (const m of n.members) {
        if ((ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) && E_NAME.has(propName(m))) {
          addEvent(rel, owner, propName(m), 'property', m, m.type);
        }
        if (ts.isGetAccessorDeclaration(m) && E_NAME.has(propName(m))) {
          addEvent(rel, owner, propName(m), 'getter', m, m.type);
        }
        if (ts.isConstructorDeclaration(m)) {
          for (const q of m.parameters) {
            if (!ts.isParameterPropertyDeclaration(q, m)) continue;
            if (!E_NAME.has(q.name.getText())) continue;
            addEvent(rel, owner, q.name.getText(), 'ctor-param', q, q.type);
          }
        }
        if (ts.isMethodDeclaration(m) && m.name) addDecl(m.name.getText(), m, m, rel, owner);
        if ((ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) && m.name) {
          const nm = m.name.getText();
          if (oNames.has(nm) && m.type) {
            const ft = fnTypeOf(m.type);
            if (ft) addDecl(nm, m, ft, rel, owner);
          }
        }
      }
    }
    if (ts.isInterfaceDeclaration(n)) {
      const owner = n.name.text;
      if (!localTypes.has(rel)) localTypes.set(rel, new Set());
      localTypes.get(rel).add(owner);
      for (const m of n.members) {
        if ((ts.isPropertySignature(m) || ts.isPropertyDeclaration(m)) && E_NAME.has(propName(m))) {
          addEvent(rel, owner, propName(m), 'interface-property', m, m.type);
        }
        if (ts.isMethodSignature(m) && m.name) addDecl(m.name.getText(), m, m, rel, owner);
        if (ts.isPropertySignature(m) && m.name && oNames.has(m.name.getText()) && m.type) {
          const ft = fnTypeOf(m.type);
          if (ft) addDecl(m.name.getText(), m, ft, rel, owner);
        }
      }
    }
    if (ts.isFunctionDeclaration(n) && n.name) addDecl(n.name.text, n, n, rel, null);
    if (ts.isVariableStatement(n)) {
      for (const d of n.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        if (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) addDecl(d.name.text, d, d.initializer, rel, null);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(s);
}

function fnTypeOf(t) {
  if (ts.isParenthesizedTypeNode(t)) return fnTypeOf(t.type);
  if (ts.isFunctionTypeNode(t)) return t;
  if (ts.isUnionTypeNode(t)) for (const x of t.types) { const f = fnTypeOf(x); if (f) return f; }
  return null;
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------
const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const top = (map, n = 8) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n);

const eBins = new Map();
const eNamesByBin = new Map();
const eRecvForms = new Map();
const eFormsByBin = new Map();
for (const r of E) {
  const s = eSites.get(r);
  bump(eRecvForms, s.form ?? s.bin);
  if (s.bin !== 'receiver') { bump(eBins, s.bin); continue; }
  const local = fileEventDecls.get(s.file)?.get(s.member) ?? [];
  const key = s.head;
  let bin;
  if (s.form === 'dotted-or-call') bin = 'receiver not resolved (a call result or a dotted name)';
  else if (key === null) bin = 'receiver type not written';
  else if (local.some((d) => d.owner === key && d.form !== 'getter')) bin = 'same file, the receiver declares it — read by D316';
  else if (local.some((d) => d.owner === key)) bin = 'same file, the receiver declares it only as a getter — not read';
  else if (local.length > 0 && localTypes.get(s.file)?.has(key) === true) bin = 'same file, another type declares it (an implemented interface) — not read';
  else if (localTypes.get(s.file)?.has(key) === true) bin = 'same file, the type writes no Event<X> member of that name';
  else bin = 'another file — needs the cross-file half';
  bump(eBins, bin);
  if (process.env.SPLIT_DEBUG !== undefined && bin.includes('read by')) console.error('E READ', r.at, r.outerName, s.head, s.form);
  if (!eFormsByBin.has(bin)) eFormsByBin.set(bin, new Map());
  bump(eFormsByBin.get(bin), s.form ?? s.bin);
  if (!eNamesByBin.has(bin)) eNamesByBin.set(bin, new Map());
  bump(eNamesByBin.get(bin), r.outerName);
}

const oBins = new Map();
const oNamesByBin = new Map();
for (const r of O) {
  const s = oSites.get(r);
  if (s.bin !== 'argument') { bump(oBins, s.bin); continue; }
  const local = s.file;
  const decls = (declsByName.get(s.callee) ?? []).filter((d) =>
    s.form === 'bare' ? d.owner === null : d.owner !== null,
  );
  const inFile = decls.filter((d) => d.file === local);
  // A bare callee is this file's when the file declares it at top level; a
  // member callee when the receiver resolves to a class this file declares.
  const localEligible =
    s.form === 'bare'
      ? localTopFns.get(local)?.has(s.callee) === true
      : s.head !== null && localClassMembers.get(local)?.has(s.head) === true;
  const localDecls = localEligible ? inFile : [];
  // The parameter at the object literal's position; failing that, the one that
  // writes the property (name-based, as s68's classifiers are).
  const shapeOf = (d) => {
    const at = d.params[s.argIdx];
    if (at !== undefined && at.props?.has(r.outerName) === true) return at.kind;
    const withProp = d.params.find((p) => p.props?.has(r.outerName) === true);
    if (withProp !== undefined) return withProp.kind;
    return at?.kind ?? 'none';
  };
  const binOf = (kind, where) =>
    kind === 'inline'
      ? `${where}, inline type literal — read by D318`
      : kind === 'intersection'
        ? `${where}, intersection with an inline literal — not read`
        : kind === 'union'
          ? `${where}, union — not read`
          : kind === 'named'
            ? `${where}, named type — needs alias/interface resolution`
            : `${where}, parameter writes ${kind}`;
  let bin;
  if (localDecls.length > 1) bin = 'same file, two declarations of the name (not read)';
  else if (localDecls.length === 1) bin = binOf(shapeOf(localDecls[0]), 'same file');
  else if (decls.length > 0) bin = binOf(shapeOf(decls[0]), 'another file');
  else bin = 'declaration not found (library or external)';
  bump(oBins, bin);
  if (!oNamesByBin.has(bin)) oNamesByBin.set(bin, new Map());
  bump(oNamesByBin.get(bin), s.callee);
}

// A (D315) and P (D317): the receiver is one whose annotation the rule binds.
const aBins = new Map();
const aNamesByBin = new Map();
const aFormsByBin = new Map();
for (const r of A) {
  const s = aSite(r);
  if (s.bin !== 'receiver') { bump(aBins, s.bin); continue; }
  let bin;
  if (!A_METHODS.has(s.method)) bin = `method not read (${s.method})`;
  else if (s.where === 'parameter' || s.where === 'field') {
    const element = arrayElementOf(s.node);
    if (s.node === null) bin = 'receiver annotation not written';
    else if (element === null) bin = 'written, but not a plain array form (Map/Set/other)';
    else if (!ts.isTypeReferenceNode(element)) bin = 'plain array whose element names no class';
    else bin = 'plain array annotation — read by D315';
  } else if (s.where === 'local') bin = 'local annotation — the rule binds no local';
  else if (s.where === 'local-unannotated') bin = 'local with no annotation';
  else if (s.where === 'parameter-unannotated') bin = 'parameter with no annotation';
  else if (s.where === 'field-not-in-this-class') bin = 'field inherited or declared elsewhere';
  else bin = `receiver not bound (${s.where})`;
  bump(aBins, bin);
  if (process.env.SPLIT_DEBUG !== undefined && bin.includes('read by')) console.error('A READ', r.at, r.outerName, s.where);
  if (!aFormsByBin.has(bin)) aFormsByBin.set(bin, new Map());
  bump(aFormsByBin.get(bin), s.where);
  if (!aNamesByBin.has(bin)) aNamesByBin.set(bin, new Map());
  bump(aNamesByBin.get(bin), r.outerName ?? '?');
}

const pBins = new Map();
const pNamesByBin = new Map();
const pFormsByBin = new Map();
for (const r of P) {
  const s = pSite(r);
  if (s.bin !== 'receiver') { bump(pBins, s.bin); continue; }
  let bin;
  if (s.method !== 'then') bin = `method not read (${s.method})`;
  else if (s.where === 'parameter' || s.where === 'field') {
    const promised = promisedTypeOf(s.node);
    if (s.node === null) bin = 'receiver annotation not written';
    else if (promised === null) bin = 'written, but not Promise<X>';
    else if (!ts.isTypeReferenceNode(promised)) bin = 'Promise of a union, an array or nothing named';
    else bin = 'Promise<X> annotation — read by D317';
  } else if (s.where === 'local') bin = 'local annotation — the rule binds no local';
  else if (s.where === 'local-unannotated') bin = 'local with no annotation';
  else if (s.where === 'parameter-unannotated') bin = 'parameter with no annotation';
  else if (s.where === 'field-not-in-this-class') bin = 'field inherited or declared elsewhere';
  else bin = `receiver not bound (${s.where})`;
  bump(pBins, bin);
  if (process.env.SPLIT_DEBUG !== undefined && bin.includes('read by')) console.error('P READ', r.at, r.outerName, s.where);
  if (!pFormsByBin.has(bin)) pFormsByBin.set(bin, new Map());
  bump(pFormsByBin.get(bin), s.where);
  if (!pNamesByBin.has(bin)) pNamesByBin.set(bin, new Map());
  bump(pNamesByBin.get(bin), r.outerName ?? '?');
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const L7 = 3620;
const LACKS = 23201;
const JUDGED = 236349;
const pct = (n, d) => `${((100 * n) / d).toFixed(1)}%`;
const lines = [];
const say = (s) => { lines.push(s); console.log(s); };
const table = (title, map, names, denominator, forms) => {
  say(`\n${title}`);
  say(`  ${'pairs'.padStart(6)}  ${'% class'.padStart(8)}  ${'% L7'.padStart(6)}  ${'% lacks'.padStart(8)}  bin`);
  for (const [bin, n] of top(map, 100)) {
    say(`  ${String(n).padStart(6)}  ${pct(n, denominator).padStart(8)}  ${pct(n, L7).padStart(6)}  ${pct(n, LACKS).padStart(8)}  ${bin}`);
    const t = top(names?.get(bin) ?? new Map(), 6);
    if (t.length > 0) say(`          ${t.map(([k, v]) => `${k} ${v}`).join(', ')}`);
    const f = forms?.get(bin);
    if (f !== undefined) say(`          receiver: ${top(f, 8).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }
};
say(`s68 follow-up: the limits each landed rule left open, measured on the same source. ${new Date().toISOString().slice(0, 10)}`);
say(`records: ${records.length}; A ${A.length}; E ${E.length}; P ${P.length}; O ${O.length}; source files scanned ${files.length} (${new Set(fileOf.values()).size} with a name in a class)`);
say(`unit: pairs, as in findings.txt — first call site of each pair, name-based. The four classes are s68's (work/g12c.jsonl.gz).`);
table(`1. E  Event<X> listener — ${E.length} pairs`, eBins, eNamesByBin, E.length, eFormsByBin);
say(`\n  receiver forms: ${top(eRecvForms, 20).map(([k, v]) => `${k} ${v}`).join(', ')}`);
table(`2. O  object-literal argument — ${O.length} pairs`, oBins, oNamesByBin, O.length);
table(`3. A  array-method callback — ${A.length} pairs`, aBins, aNamesByBin, A.length, aFormsByBin);
table(`4. P  .then callback — ${P.length} pairs`, pBins, pNamesByBin, P.length, pFormsByBin);
const read = (map) => [...map].filter(([k]) => k.includes('read by')).reduce((n, [, v]) => n + v, 0);
const totalRead = read(aBins) + read(eBins) + read(pBins) + read(oBins);
const total = A.length + E.length + P.length + O.length;
say(`\nread by the landed rule: A ${read(aBins)}/${A.length}, E ${read(eBins)}/${E.length}, P ${read(pBins)}/${P.length}, O ${read(oBins)}/${O.length}`);
say(`together ${totalRead}/${total} of the four classes = ${pct(totalRead, total)} of them, ${pct(totalRead, L7)} of L7, ${pct(totalRead, LACKS)} of the lacks, ${pct(totalRead, JUDGED)} of the judged pairs`);
fs.writeFileSync(outPath, lines.join('\n') + '\n');
console.log(`\nwrote ${outPath}`);
