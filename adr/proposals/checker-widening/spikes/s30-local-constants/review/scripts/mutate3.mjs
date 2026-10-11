// usage: node mutate3.mjs [only-prefix]  -- applies each mutation to the scratch copy wt/, runs the three test files, restores
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const S = '$T/s32-review';
const wt = `${S}/wt`;
const X = 'src/ast/extractors/typescript.ts';
export const M = [
  ['M00 no mutation (control)', X, "const MAX_LOCAL_SOURCES = 4;", "const MAX_LOCAL_SOURCES = 4;"],
  ['M01 let/var read as their value too (isConst dropped)', X, "const readAsValue = isConst && declarator.childForFieldName('type') === null;", "const readAsValue = declarator.childForFieldName('type') === null;"],
  ['M02 annotated const read as its value', X, "const readAsValue = isConst && declarator.childForFieldName('type') === null;", "const readAsValue = isConst;"],
  ['M03 any lexical declaration is const (let too)', X, "const isConst = t === 'lexical_declaration' && nodeChildren(node).some((child) => nodeType(child) === 'const');", "const isConst = t === 'lexical_declaration';"],
  ['M04 pair key need not be a property_identifier', X, "if (key !== null && value !== null && nodeType(key) === 'property_identifier') visit(value, [...path, key.text]);", "if (key !== null && value !== null) visit(value, [...path, key.text]);"],
  ['M05 pair key not added to the path', X, "visit(value, [...path, key.text]);", "visit(value, path);"],
  ['M06 shorthand name not added to the path', X, "bound.set(node.text, [...path, node.text]);", "bound.set(node.text, path);"],
  ['M07 no depth guard', X, "  if (depth >= MAX_LOCAL_SOURCES) return null;\n", ""],
  ['M08 MAX_LOCAL_SOURCES 4 -> 2', X, "const MAX_LOCAL_SOURCES = 4;", "const MAX_LOCAL_SOURCES = 2;"],
  ['M08b MAX_LOCAL_SOURCES 4 -> 40', X, "const MAX_LOCAL_SOURCES = 4;", "const MAX_LOCAL_SOURCES = 40;"],
  ['M09 paramSources without receiver === root', X, "const source = receiver === root ? names.paramSources.get(root) : undefined;", "const source = names.paramSources.get(root);"],
  ['M10 disagreeing declarations keep `from`', X, "return agree ? first : { name: first.name, scope: first.scope, isNestedParam: first.isNestedParam, constructed: null, imported: null };", "return agree ? first : { ...first, constructed: null, imported: null };"],
  ['M11 through concatenated in the other order (resolveCallSite)', X, "return { ...direct, through: [...(direct.through ?? []), ...through] };", "return { ...direct, through: [...through, ...(direct.through ?? [])] };"],
  ['M12 direct.through dropped (resolveCallSite)', X, "return { ...direct, through: [...(direct.through ?? []), ...through] };", "return { ...direct, through };"],
  ['M13 path before the source chain (resolveLocalSource)', X, "const through = [...(parsed.through ?? []), ...source.path.map((member) => ({ member }))];", "const through = [...source.path.map((member) => ({ member })), ...(parsed.through ?? [])];"],
  ['M14 no isSameDeclaration check', X, "  if (root !== undefined && root !== 'this' && !isSameDeclaration(names, root, source.value, site.call)) return null;\n", ""],
  ['M15 isSameDeclaration: one side undeclared counts as same', X, "if (atA === null || atB === null) return atA === atB;", "if (atA === null || atB === null) return true;"],
  ['M16 isSameDeclaration compares scope start only', X, "return atA.scope.startIndex === atB.scope.startIndex && atA.scope.endIndex === atB.scope.endIndex;", "return atA.scope.startIndex === atB.scope.startIndex;"],
  ['M16b isSameDeclaration compares scope end only', X, "return atA.scope.startIndex === atB.scope.startIndex && atA.scope.endIndex === atB.scope.endIndex;", "return atA.scope.endIndex === atB.scope.endIndex;"],
  ['M17 isSameDeclaration: two declared never same', X, "return atA.scope.startIndex === atB.scope.startIndex && atA.scope.endIndex === atB.scope.endIndex;", "return false;"],
  ['M17b isSameDeclaration: two declared always same', X, "return atA.scope.startIndex === atB.scope.startIndex && atA.scope.endIndex === atB.scope.endIndex;", "return true;"],
  ['M18 parameterSources: pattern need not be an object pattern', X, "const type = pattern === null || nodeType(pattern) !== 'object_pattern' ? null : annotationTypeName(param);", "const type = pattern === null ? null : annotationTypeName(param);"],
  ['M20 value not unwrapped in resolveLocalSource', X, "const value = unwrapValue(source.value);", "const value = source.value;"],
  ['M21 `this` not special-cased as a whole value', X, "const parsed = t === 'identifier' || t === 'this' ? { receiver: value.text, method } : parseReceiver(value, method);", "const parsed = t === 'identifier' ? { receiver: value.text, method } : parseReceiver(value, method);"],
  ['M22 a name the pattern gives no path is read as the whole value', X, "const from = value === null || path === undefined ? {} : { from: { value, path } };", "const from = value === null ? {} : { from: { value, path: path ?? [] } };"],
  ['M23 resolveReceiver hands depth 0 on', X, "resolveLocalSource(env, site, declared.from, method, names, depth);", "resolveLocalSource(env, site, declared.from, method, names, 0);"],
  ['M24 depth not incremented', X, "names, false, depth + 1);", "names, false, depth);"],
  ['M26 `this` root goes through isSameDeclaration', X, "if (root !== undefined && root !== 'this' && !isSameDeclaration", "if (root !== undefined && !isSameDeclaration"],
  ['M27 parameterSources enters a bare-identifier parameter', X, "if (paramsNode === null || nodeType(paramsNode) === 'identifier') return sources;", "if (paramsNode === null) return sources;"],
  ['M29 isSameDeclaration asked at the call for both', X, "isSameDeclaration(names, root, source.value, site.call)", "isSameDeclaration(names, root, site.call, site.call)"],
  ['M30 from consulted before constructed', X, "    if (declared.constructed !== null) return methodOfConstructed(declared.constructed, method, names);\n    return declared.from === undefined ? null : resolveLocalSource(env, site, declared.from, method, names, depth);", "    if (declared.from !== undefined) return resolveLocalSource(env, site, declared.from, method, names, depth);\n    return declared.constructed === null ? null : methodOfConstructed(declared.constructed, method, names);"],
  ['M31 paramSources consulted for a receiver the declarations hide (moved before)', X, "  if (declared !== null && !declared.isNestedParam) {\n    if (receiver !== root) return null;", "  if (declared !== null && !declared.isNestedParam && !names.paramSources.has(root)) {\n    if (receiver !== root) return null;"],
  ['M32 paramSources consulted before nested parameters', X, "  if (site.nestedParams.has(root)) {\n    const type = site.nestedParams.get(root) ?? null;", "  if (site.nestedParams.has(root) && !names.paramSources.has(root)) {\n    const type = site.nestedParams.get(root) ?? null;"],
  ['M33 memberPathsBoundBy: nested object pattern keeps no outer path', X, "else if (t === 'object_pattern') for (const child of nodeNamedChildren(node)) visit(child, path);", "else if (t === 'object_pattern') for (const child of nodeNamedChildren(node)) visit(child, []);"],
  ['M34 parameterSources reads a parameter with no annotation as `this` class (type null kept out dropped)', X, "    if (pattern === null || type === null) continue;\n    for (const [name, path] of memberPathsBoundBy(pattern)) sources.set(name, { type, path });", "    if (pattern === null) continue;\n    for (const [name, path] of memberPathsBoundBy(pattern)) sources.set(name, { type: type ?? 'Holder', path });"],
  ['M35 parseReceiver: no construction branch', X, "  if (constructed !== null) return { receiver: null, method, constructed };\n  const receiver = receiverString(objectNode);", "  const receiver = receiverString(objectNode);"],
  ['M36 const source ignored when a chain follows (receiver !== root kept null) inverted: from used for a.b roots', X, "    if (receiver !== root) return null;\n    // A local is what", "    // A local is what"],
];
if (process.argv[1].endsWith('mutate3.mjs')) {
  const only = process.argv[2];
  for (const [name, file, from, to] of M) {
    if (only && !name.startsWith(only)) continue;
    const path = `${wt}/${file}`;
    const original = readFileSync(path, 'utf8');
    if (!original.includes(from)) { console.log(`NOT APPLIED ${name} (text not found)`); continue; }
    writeFileSync(path, original.replace(from, to));
    try {
      const r = spawnSync(`${wt}/node_modules/.bin/vitest`, ['run', 'src/indexer/__tests__/local-binding-chain-edges.test.ts', 'src/ast/extractors/__tests__/call-edges.test.ts', 'src/indexer/__tests__/member-call-chain-edges.test.ts'], { cwd: wt, encoding: 'utf8', env: { ...process.env, TMPDIR: `${S}/tmpdir`, NO_COLOR: '1' } });
      const out = r.stdout + r.stderr;
      const failed = [...out.matchAll(/^\s*(?:×|FAIL)\s+(.*)$/gm)].map((m) => m[1].trim());
      const summary = /Tests\s+(.*)/.exec(out)?.[1] ?? out.slice(-300);
      console.log(`${r.status === 0 ? 'SURVIVED' : 'killed  '} ${name}  [${summary.trim()}]${r.status === 0 ? '' : '\n      ' + [...new Set(failed)].slice(0, 3).join('\n      ')}`);
    } finally { writeFileSync(path, original); }
  }
}
