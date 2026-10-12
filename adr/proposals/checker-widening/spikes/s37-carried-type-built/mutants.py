#!/usr/bin/env python3
"""Single mutations of the stage 5 code, each run against its test file.

    python3 mutants.py            (from the repository root)

Each mutant replaces one piece of text in one source file, runs
src/indexer/__tests__/carried-type-edges.test.ts and
src/graph/__tests__/in-list-batching.test.ts with vitest (which reads src/, not dist/),
and puts the file back. A mutant no test fails for is printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
R = 'src/graph/importer-repair.ts'
TESTS = ['src/indexer/__tests__/carried-type-edges.test.ts', 'src/graph/__tests__/in-list-batching.test.ts']

MUTANTS = [
  ('X1 the parameter written twice in the type arguments', X, "      if (at !== null) return null;\n      at = position;", "      at = position;"),
  ('X2 the parameter inside another type argument', X, "    } else if (namesTheType(written, parameter)) return null;\n  }\n  const name = instanceNameOf(type, false);", "    }\n  }\n  const name = instanceNameOf(type, false);"),
  ('X3 a function of two type parameters', X, "return returned === null || parameter === undefined || others.length > 0 ? null : carriedIn(returned, parameter);", "return returned === null || parameter === undefined ? null : carriedIn(returned, parameter);"),
  ('X4 a function with two signatures', X, "const carried = seen.length === 1 && !type.awaited ? seen[0]?.carried ?? null : null;", "const carried = !type.awaited ? seen[0]?.carried ?? null : null;"),
  ('X5 a constant with an annotation', X, "if (nodeType(declarator) !== 'variable_declarator' || findChildByType(declarator, 'type_annotation') !== null) continue;\n      const name = declarator.childForFieldName('name');\n      const value = declarator.childForFieldName('value');\n      if (name === null || nodeType(name) !== 'identifier' || value === null || nodeType(value) !== 'call_expression') continue;", "if (nodeType(declarator) !== 'variable_declarator') continue;\n      const name = declarator.childForFieldName('name');\n      const value = declarator.childForFieldName('value');\n      if (name === null || nodeType(name) !== 'identifier' || value === null || nodeType(value) !== 'call_expression') continue;"),
  ('X6 let', X, "nodeType(declNode) !== 'lexical_declaration' || !nodeChildren(declNode).some((each) => nodeType(each) === 'const')) continue;\n    for (const declarator of nodeNamedChildren(declNode)) {\n      if (nodeType(declarator) !== 'variable_declarator' || findChildByType", "nodeType(declNode) !== 'lexical_declaration') continue;\n    for (const declarator of nodeNamedChildren(declNode)) {\n      if (nodeType(declarator) !== 'variable_declarator' || findChildByType"),
  ('X7 the maker placed by its import', X, "const withMaker = withArguments.member?.madeBy === undefined ? withArguments : { ...withArguments, member: { ...withArguments.member, madeBy: makerPlacedByImport(withArguments.member.madeBy, importBindings) } };", "const withMaker = withArguments;"),
  ('X8 two parameters that carry', X, "    if (constructs || carried !== null) {\n      if (found !== null) return null;", "    if (constructs || carried !== null) {"),
  ('X9 the parameter written in another parameter', X, "      found = { position, carried };\n    } else if (namesTheType(param, parameter)) return null;", "      found = { position, carried };\n    }"),
  ('X10 exported or not', X, "isExported: nodeType(node) === 'export_statement' }", "isExported: true }"),
  ('P1 the same generic type', P, "only.argument === null && only.type_id === taken.typeId && only.type_argument", "only.argument === null && only.type_argument"),
  ('P2 the same type argument', P, " && only.type_argument === taken.typeArgument", ""),
  ('P2b an alias carries too', P, " && KINDS_THAT_CARRY.includes(only.kind);", ";"),
  ('P2c only an interface carries', P, "const KINDS_THAT_CARRY: readonly string[] = ['class', 'interface'];", "const KINDS_THAT_CARRY: readonly string[] = ['interface'];"),
  ('P3 a row about a parameter is no return', P, "others.length === 0 && only.argument === null && only.type_id", "others.length === 0 && only.type_id"),
  ('P4 the module exports another thing under the name', P, "  if ((await exportingAnother([file.id])).size > 0) return null;\n", ""),
  ('P5 two made behind the stars', P, "return only === undefined || more.length > 0 || others.size > 0 ? null : only;", "return only === undefined || others.size > 0 ? null : only;"),
  ('P6 another thing behind the stars', P, "return only === undefined || more.length > 0 || others.size > 0 ? null : only;", "return only === undefined || more.length > 0 ? null : only;"),
  ('P7 a type of the name beside the constant', P, "  for (const each of made) others.delete(each.file_id);\n", ""),
  ('P8 only an exported constant is imported', P, "  const [own] = await madeIn([file.id], true);", "  const [own] = await madeIn([file.id], false);"),
  ('P9 union members that differ', P, "const at = known.findIndex((each) => each.position === carried.position && each.typeId === carried.typeId && each.typeArgument === carried.typeArgument);", "const at = known.length === 0 ? -1 : 0;"),
  ('P10 holders of a changed maker', P, "...byConstantType, ...byMaker, ...byMadeFor]) holders.add(row.path);", "...byConstantType, ...byMadeFor]) holders.add(row.path);"),
  ('P10b holders of a changed type', P, "...byConstantType, ...byMaker, ...byMadeFor]) holders.add(row.path);", "...byConstantType, ...byMaker]) holders.add(row.path);"),
  ('P11 a file resolved again loses its made constants', P, "  await db.deleteFrom('made_constants').where('file_id', '=', file.id).execute();\n", ""),
  ('P12 the maker is a row read', P, "      if (maker !== undefined) reads.set(maker.id, maker.file_id);\n", ""),
  ('P13 a carried answer and a constructed one', P, "return only.type_argument === null ? argumentAnswer(only.argument) : carriedAnswer(", "return only.type_argument !== null ? argumentAnswer(only.argument) : carriedAnswer("),
  ('R1 the type argument in what repair compares', R, "${row.type_argument === null ? '' : `<${String(row.type_argument)}>`}", ""),
  ('R2 made constants in what repair compares', R, "    for (const row of made) {", "    for (const row of made.slice(0, 0)) {"),
]

def run():
    out = subprocess.run(['pnpm', 'exec', 'vitest', 'run', *TESTS], capture_output=True, text=True)
    text = re.sub(r'\x1b\[[0-9;]*m', '', out.stdout + out.stderr)
    tests = re.search(r'Tests\s+(.*)', text)
    return out.returncode, (tests.group(1).strip() if tests else text.strip().splitlines()[-1])

code, summary = run()
print(f'unmutated: {"passes" if code == 0 else "FAILS"}  [{summary}]')
if code != 0: sys.exit(1)
for name, path, old, new in MUTANTS:
    source = open(path).read()
    if source.count(old) != 1:
        print(f'{name}: NOT APPLIED (text found {source.count(old)} times)')
        continue
    open(path, 'w').write(source.replace(old, new))
    try:
        code, summary = run()
    finally:
        open(path, 'w').write(source)
    print(f'{name}: {"killed" if code != 0 else "SURVIVED"}  [{summary}]')
