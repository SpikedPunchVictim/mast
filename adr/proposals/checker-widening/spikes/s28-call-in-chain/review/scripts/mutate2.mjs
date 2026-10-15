// usage: node mutate2.mjs [only-prefix]  -- applies each mutation to the scratch copy wt/, runs the two chain test files, restores
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const S = '$T/s28-review';
const wt = `${S}/wt`;
const X = 'src/ast/extractors/typescript.ts', P = 'src/graph/populate.ts', I = 'src/graph/importer-repair.ts';
export const M = [
  ['X01 D103 branch without !awaited', X, "nodeType(fn) === 'await_expression' && !awaited) {", "nodeType(fn) === 'await_expression') {"],
  ['X02 no D103 branch in parseChain', X, "if (fn !== null && nodeType(fn) === 'await_expression' && !awaited) {", "if (fn !== null && fn.id === -5) {"],
  ['X03 no `if (awaited || called) return null`', X, "      if (awaited || called) return null;\n", ""],
  ['X04 await operand not unwrapped', X, "      node = unwrapValue(inner);", "      node = inner;"],
  ['X05 a setter is a method', X, "(mt === 'method_definition' && !nodeChildren(member).some((child) => nodeType(child) === 'set'))", "(mt === 'method_definition')"],
  ['X06 `this` stored for a static member', X, "    if (type.name === null && about.isStatic) return;\n", ""],
  ['X07 no overload agreement check', X, "if (seen.every((each) => each.type !== null && each.type.name === type.name && each.type.awaited === type.awaited)) {", "if (seen.length > 0) {"],
  ['X08 implementation counted among the signatures', X, "const seen = declared.some((each) => each.isSignature) ? declared.filter((each) => each.isSignature) : declared;", "const seen = declared;"],
  ['X09 overload key ignores static', X, "const key = `${String(isStatic)} ${name.text}`;", "const key = name.text;"],
  ['X10 Promise: no isTypeNameOfFile check', X, "if (typeParameterAround(name, name.text) !== null || isTypeNameOfFile(name, name.text)) return null;\n  const [only", "if (typeParameterAround(name, name.text) !== null) return null;\n  const [only"],
  ['X11 Promise: no typeParameterAround check', X, "if (typeParameterAround(name, name.text) !== null || isTypeNameOfFile(name, name.text)) return null;\n  const [only", "if (isTypeNameOfFile(name, name.text)) return null;\n  const [only"],
  ['X12 Promise with two type arguments read', X, "return only === undefined || others.length > 0 ? null : only;", "return only ?? null;"],
  ['X13a a promised named type not marked awaited', X, ": { name, awaited: promised !== null };", ": { name, awaited: false };"],
  ['X13b a promised `this` not marked awaited', X, "return { name: null, awaited: promised !== null };", "return { name: null, awaited: false };"],
  ['X14 `this` inside Promise not read', X, "if (nodeType(type) === 'this_type') return { name: null", "if (nodeType(written) === 'this_type') return { name: null"],
  ['X15 union of two stored', X, "return name === null || name.includes(UNION_SEPARATOR) ? null : { name, awaited", "return name === null ? null : { name, awaited"],
  ['X16 return type read by constraint', X, "const name = instanceNameOf(type, false);", "const name = instanceNameOf(type, true);"],
  ['X18 method signatures not stored', X, "(METHOD_SIGNATURE_TYPES.has(mt) || (mt === 'method_definition'", "(mt === 'never' || (mt === 'method_definition'"],
  ['X19 abstract signature not a signature', X, "new Set(['method_signature', 'abstract_method_signature'])", "new Set(['method_signature'])"],
  ['X20 a method stored as a read (isCall false)', X, "push(first.name, type, { isStatic: first.isStatic, isCall: true });", "push(first.name, type, { isStatic: first.isStatic, isCall: false });"],
  ['X22 called flag never set on a step', X, "...(called ? { called: true as const } : {}), ...(awaited", "...(awaited"],
  ['X23 awaited flag never set on a step', X, ", ...(awaited ? { awaited: true as const } : {}) });", " });"],
  ['X24 overloads agree whatever awaited says', X, " && each.type.awaited === type.awaited)) {", ")) {"],
  ['X25 overloads agree whatever name says', X, "each.type.name === type.name && each.type.awaited", "each.type.awaited"],
  ['X27 annotation need not be a type_annotation', X, "if (annotation === null || nodeType(annotation) !== 'type_annotation') return null;", "if (annotation === null) return null;"],
  ['X28 a constructed field marked awaited', X, "{ name: made, awaited: false }", "{ name: made, awaited: true }"],
  ['P01 an awaited type read without await', P, "(only.awaited === 1 && step.awaited !== true)", "(only.awaited === 2)"],
  ['P02 SELF moves to the owner row', P, "return only.is_self === 1 ? SELF : only.type_id;", "return only.type_id;"],
  ['P03 no `typed !== SELF` guard', P, "if (typed !== SELF) current =", "current ="],
  ['P04 self stored with is_self 0', P, "is_self: 1, type_id: owner_id", "is_self: 0, type_id: owner_id"],
  ['P05 probe ignores is_call', P, "      .where('m.is_call', '=', step.called === true ? 1 : 0)\n", ""],
  ['P06 chainKey ignores called', P, "${step.called === true ? '()' : ''}", ""],
  ['P07 chainKey ignores awaited', P, "${step.awaited === true ? '!' : ''}", ""],
  ['P08 member types compared without is_self', I, "${String(row.awaited)}${String(row.is_self)}", "${String(row.awaited)}"],
  ['P09 member types compared without awaited', I, "${String(row.awaited)}${String(row.is_self)}", "${String(row.is_self)}"],
  ['P10 two stored types: first taken', P, "if (typed.length !== 1 || (only.awaited", "if ((only.awaited"],
  ['P11 self stored never awaited', P, "awaited: member.awaited ? 1 : 0, is_self: 1", "awaited: 0, is_self: 1"],
  ['P12 member types compared without is_call', I, "${String(row.is_static)}${String(row.is_call)}", "${String(row.is_static)}"],
  ['P13 probe distinct ignores is_self (select)', P, ".select(['m.type_id', 'm.awaited', 'm.is_self'])\n      .distinct()", ".select(['m.type_id', 'm.awaited', sql<number>`max(m.is_self)`.as('is_self')])\n      .groupBy(['m.type_id', 'm.awaited'])"],
];
if (process.argv[1].endsWith('mutate2.mjs')) {
  const only = process.argv[2];
  for (const [name, file, from, to] of M) {
    if (only && !name.startsWith(only)) continue;
    const path = `${wt}/${file}`;
    const original = readFileSync(path, 'utf8');
    if (!original.includes(from)) { console.log(`NOT APPLIED ${name} (text not found)`); continue; }
    writeFileSync(path, original.replace(from, to));
    try {
      const r = spawnSync(`${wt}/node_modules/.bin/vitest`, process.env.WIDE ? ['run', 'src', '--poolOptions.threads.maxThreads=3'] : ['run', 'src/indexer/__tests__/member-call-chain-edges.test.ts', 'src/indexer/__tests__/member-chain-edges.test.ts'], { cwd: wt, encoding: 'utf8', env: { ...process.env, TMPDIR: `${S}/tmpdir`, NO_COLOR: '1' } });
      const out = r.stdout + r.stderr;
      const failed = [...out.matchAll(/^\s*(?:×|FAIL)\s+(.*)$/gm)].map((m) => m[1].trim());
      const summary = /Tests\s+(.*)/.exec(out)?.[1] ?? out.slice(-300);
      console.log(`${r.status === 0 ? 'SURVIVED' : 'killed  '} ${name}  [${summary.trim()}]${r.status === 0 ? '' : '\n      ' + [...new Set(failed)].slice(0, 3).join('\n      ')}`);
    } finally { writeFileSync(path, original); }
  }
}
