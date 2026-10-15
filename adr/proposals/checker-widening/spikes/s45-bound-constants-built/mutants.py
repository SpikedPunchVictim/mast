#!/usr/bin/env python3
"""Single mutations of the code of stage 8 (a constant bound to a method), each run against its tests.

    python3 adr/proposals/checker-widening/spikes/s45-bound-constants-built/mutants.py   (from the repository root)

Each mutant replaces one piece of text in one source file (M38: two), runs the test files below with
vitest (which reads src/, not dist/), and puts the file back. A mutant no test fails for is
printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
I = 'src/graph/importer-repair.ts'
TESTS = [
  'src/indexer/__tests__/bound-constant-edges.test.ts',
  'src/indexer/__tests__/returned-and-constant-edges.test.ts',
]
GIVEN = "    if (method === null || only === undefined || others.length > 0 || nodeType(only) !== 'identifier' || only.text !== method.object) continue;"
ONE = "    const typeName = type !== null ? (type.awaited || isSeveral ? null : type.name) : made;"

MUTANTS = [
  # What is recorded.
  ('M1 a `let` or `var` is read as a constant', X, "nodeType(declNode) !== 'lexical_declaration' || !nodeChildren(declNode).some((each) => nodeType(each) === 'const')) continue;\n    for (const declarator of nodeNamedChildren(declNode)) {\n      const name = nodeType(declarator) === 'variable_declarator' ? declarator.childForFieldName('name') : null;\n      if (name === null || nodeType(name) !== 'identifier') continue;\n      found.push(", "nodeType(declNode) !== 'lexical_declaration') continue;\n    for (const declarator of nodeNamedChildren(declNode)) {\n      const name = nodeType(declarator) === 'variable_declarator' ? declarator.childForFieldName('name') : null;\n      if (name === null || nodeType(name) !== 'identifier') continue;\n      found.push("),
  ('M2 every constant is exported', X, "isExported: nodeType(node) === 'export_statement' });\n    }\n  }\n  return found;", "isExported: true });\n    }\n  }\n  return found;"),
  ('M3 `X?.m` is read as `X.m`', X, "  if (node === null || nodeType(node) !== 'member_expression' || findChildByType(node, 'optional_chain') !== null) return null;", "  if (node === null || nodeType(node) !== 'member_expression') return null;"),
  ('M5 a constant with an annotation is read', X, "    if (value === null || nodeType(value) !== 'call_expression' || findChildByType(declarator, 'type_annotation') !== null) continue;", "    if (value === null || nodeType(value) !== 'call_expression') continue;"),
  ('M6 `bind<T>(x)` is read', X, "    if (value.childForFieldName('type_arguments') !== null) continue;\n    const binder", "    const binder"),
  ('M7 `X.m?.bind(X)` is read', X, "    if (binder === null || nodeType(binder) !== 'member_expression' || findChildByType(binder, 'optional_chain') !== null) continue;", "    if (binder === null || nodeType(binder) !== 'member_expression') continue;"),
  ('M8 any method called on `X.m` is read as `bind`', X, " || property.text !== 'bind') continue;", ") continue;"),
  ('M9 bound with a further argument is read', X, GIVEN, GIVEN.replace("others.length > 0 || ", "")),
  ('M10 bound to another value is read', X, GIVEN, GIVEN.replace(" || only.text !== method.object", "")),
  ('M11 a value with an annotation is read by what it is set to', X, "    const made = annotation === null ? (constructionIn(receiver.declarator", "    const made = true ? (constructionIn(receiver.declarator"),
  ('M12 a value typed as a promise is read as what it gives', X, ONE, ONE.replace("type.awaited || ", "")),
  ('M13 a value typed with an intersection is read as its first part', X, ONE, ONE.replace("type.awaited || isSeveral", "type.awaited")),
  ('M39 an intersection is several only when a later part is named', X, "    const isSeveral = written !== undefined && intersectionPartsOf(written).length > 1;", "    const isSeveral = type !== null && type.more.length > 0;"),
  ('M15 a value made with `new` is not said to be', X, "...(made !== null ? { constructed: true as const } : {}), boundTo:", "boundTo:"),
  ('M16 nothing is recorded in a TypeScript file', X, "  if (!isJavaScript) emitBoundConstants(topLevel, edges);", ""),
  # What is stored.
  ('M17 a name with no members is stored as the type', P, "      if (type_id !== null && type !== undefined && kinds.includes(type.kind)) {\n        bound.push(", "      if (type_id !== null && type !== undefined) {\n        bound.push("),
  ('M18 `new X()` is the interface of the name', P, "      const kinds = member.constructed === true ? CONSTRUCTED_KINDS : TYPE_KINDS_WITH_MEMBERS;", "      const kinds = TYPE_KINDS_WITH_MEMBERS;"),
  ('M19 an annotation must name a class', P, "      const kinds = member.constructed === true ? CONSTRUCTED_KINDS : TYPE_KINDS_WITH_MEMBERS;", "      const kinds = CONSTRUCTED_KINDS;"),
  ('M20 `new X()` is read as a type first', P, "record.toName, null, member.constructed === true ? 'value' : 'type');\n      const type = type_id === null ? undefined : await db.selectFrom('symbols').select('kind').where('id', '=', type_id).executeTakeFirst();\n      // `new X()`", "record.toName, null, 'type');\n      const type = type_id === null ? undefined : await db.selectFrom('symbols').select('kind').where('id', '=', type_id).executeTakeFirst();\n      // `new X()`"),
  ('M21 every stored constant is exported', P, "is_exported: member.boundTo.isExported ? 1 : 0, type_id, member: member.boundTo.member });", "is_exported: 1, type_id, member: member.boundTo.member });"),
  # What is read.
  ('M22 no call is read', P, "        (await resolveBoundConstant(db, fromFile.id, placer, edge, chainReads));", "        null;"),
  ('M23 a call in the constant\'s own file is not read', P, "  if (edge.resolution !== 'import' && edge.resolution !== 'same_file') return null;\n  const bound", "  if (edge.resolution !== 'import') return null;\n  const bound"),
  ('M24 an imported call is not read', P, "  if (edge.resolution !== 'import' && edge.resolution !== 'same_file') return null;\n  const bound", "  if (edge.resolution !== 'same_file') return null;\n  const bound"),
  ('M25 an imported name is looked for in the calling file', P, "importModule: edge.resolution === 'import' ? edge.importModule : null }, (fileIds, exportedOnly) =>\n    db\n      .selectFrom('bound_constants')", "importModule: null }, (fileIds, exportedOnly) =>\n    db\n      .selectFrom('bound_constants')"),
  ('M26 a constant that is not exported is read from another file', P, "      .where('name', '=', edge.toName)\n      .$if(exportedOnly, (qb) => qb.where('is_exported', '=', 1))", "      .where('name', '=', edge.toName)"),
  ('M27 any constant of the file is the one called', P, "      .where('file_id', 'in', fileIds)\n      .where('name', '=', edge.toName)\n", "      .where('file_id', 'in', fileIds)\n"),
  ('M28 the type asked is not recorded as read', P, "  reads.set(type.id, type.file_id);\n  const probe = methodProbe(db, `.${bound.member}`, 'instance');", "  const probe = methodProbe(db, `.${bound.member}`, 'instance');"),
  ('M29 no type above is asked', P, "  const found = (await probe(type)) ?? (await firstAbove(db, type, 'instance', probe, new Set(), reads));", "  const found = await probe(type);"),
  ('M30 the types read above are not recorded', P, "  const found = (await probe(type)) ?? (await firstAbove(db, type, 'instance', probe, new Set(), reads));\n  return typeof found === 'number' ? found : null;", "  const found = (await probe(type)) ?? (await firstAbove(db, type, 'instance', probe, new Set(), new Map()));\n  return typeof found === 'number' ? found : null;"),
  ('M31 a static method is the one called', P, "  const probe = methodProbe(db, `.${bound.member}`, 'instance');", "  const probe = methodProbe(db, `.${bound.member}`, 'static');"),
  # Either record alone brings a caller back when a type above changes (M28 and M30 survive); with neither it is not brought back.
  ('M38 neither the type asked nor a type above is recorded as read', [
    (P, "  reads.set(type.id, type.file_id);\n  const probe = methodProbe(db, `.${bound.member}`, 'instance');", "  const probe = methodProbe(db, `.${bound.member}`, 'instance');"),
    (P, "probe, new Set(), reads));\n  return typeof found === 'number' ? found : null;", "probe, new Set(), new Map()));\n  return typeof found === 'number' ? found : null;"),
  ]),
  # What is kept up.
  ('M32 a file whose constant is bound to a type of a changed file is not read again', P, "...byMaker, ...byMadeFor, ...byBound]) holders.add(row.path);", "...byMaker, ...byMadeFor]) holders.add(row.path);"),
  ('M33 the rows of a file read again are kept', P, "  await db.deleteFrom('bound_constants').where('file_id', '=', file.id).execute();\n", ""),
  ('M34 a change to a bound constant does not reach its importers', I, "    for (const row of bound) {\n      const owner = { path: row.ownerPath, name: row.name };\n      read.set(", "    for (const row of [] as typeof bound) {\n      const owner = { path: row.ownerPath, name: row.name };\n      read.set("),
  ('M35 a change of the method does not reach the importers', I, "members: `${String(row.is_exported)}\\n${row.member}\\n${row.typePath}\\n${row.typeName}`", "members: `${String(row.is_exported)}\\n${row.typePath}\\n${row.typeName}`"),
  ('M36 a change of the type does not reach the importers', I, "members: `${String(row.is_exported)}\\n${row.member}\\n${row.typePath}\\n${row.typeName}`", "members: `${String(row.is_exported)}\\n${row.member}`"),
  ('M37 a change of what is exported does not reach the importers', I, "members: `${String(row.is_exported)}\\n${row.member}\\n${row.typePath}\\n${row.typeName}`", "members: `${row.member}\\n${row.typePath}\\n${row.typeName}`"),
]

def run():
    out = subprocess.run(['pnpm', 'exec', 'vitest', 'run', *TESTS], capture_output=True, text=True)
    text = re.sub(r'\x1b\[[0-9;]*m', '', out.stdout + out.stderr)
    tests = re.search(r'Tests\s+(.*)', text)
    return out.returncode, (tests.group(1).strip() if tests else text.strip().splitlines()[-1])

code, summary = run()
print(f'unmutated: {"passes" if code == 0 else "FAILS"}  [{summary}]')
if code != 0: sys.exit(1)
for name, *rest in MUTANTS:
    edits = rest[0] if len(rest) == 1 else [tuple(rest)]
    sources = {path: open(path).read() for path, _, _ in edits}
    missing = [(old, sources[path].count(old)) for path, old, _ in edits if sources[path].count(old) != 1]
    if missing:
        print(f'{name}: NOT APPLIED (text found {missing[0][1]} times)')
        continue
    changed = dict(sources)
    for path, old, new in edits: changed[path] = changed[path].replace(old, new)
    for path, text in changed.items(): open(path, 'w').write(text)
    try:
        code, summary = run()
    finally:
        for path, text in sources.items(): open(path, 'w').write(text)
    print(f'{name}: {"killed" if code != 0 else "SURVIVED"}  [{summary}]')
