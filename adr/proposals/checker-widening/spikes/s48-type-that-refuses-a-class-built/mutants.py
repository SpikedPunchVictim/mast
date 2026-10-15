#!/usr/bin/env python3
"""Single mutations of the code of stage 9b (the type another signature takes at the position, asked in its own file), each run against its tests.

    python3 adr/proposals/checker-widening/spikes/s48-type-that-refuses-a-class-built/mutants.py   (from the repository root)

Each mutant replaces one piece of text in one source file, runs the test files below with
vitest (which reads src/, not dist/), and puts the file back. A mutant no test fails for is
printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
C = 'src/graph/class-fields.ts'
I = 'src/graph/importer-repair.ts'
TESTS = [
  'src/indexer/__tests__/instance-type-argument-edges.test.ts',
  'src/indexer/__tests__/given-argument-edges.test.ts',
  'src/indexer/__tests__/constructed-argument-edges.test.ts',
]
MUTANTS = [
  ('M1 the type another signature takes is not asked', P, "      if (member.unlessGiven === true && !(await refusesAClass(db, await resolveQualifiedNameScoped(db, file.id, importPlacerFor(imports, record.importModule), record.toName, null, 'type')))) continue;\n", ''),
  ('M2 every type refuses a class', P, '  if (typeId === null) return false;\n  const row', '  if (typeId === null || typeId !== null) return true;\n  const row'),
  ('M3 a type with no row refuses a class', P, '  if (typeId === null) return false;\n  const row', '  if (typeId === null) return true;\n  const row'),
  ('M4 an alias is asked for its fields', P, ".where('kind', 'in', ['class', 'interface']).execute();", ".execute();"),
  ('M5 an optional field is needed', P, '    return fields.instance.some((name) => !optional.has(name) && !NAMES_EVERY_CLASS_HAS.has(name) && name !== UNNAMED_MEMBERS);', '    return fields.instance.some((name) => !NAMES_EVERY_CLASS_HAS.has(name) && name !== UNNAMED_MEMBERS);'),
  ('M6 a name every class has is a field a class lacks', P, '    return fields.instance.some((name) => !optional.has(name) && !NAMES_EVERY_CLASS_HAS.has(name) && name !== UNNAMED_MEMBERS);', '    return fields.instance.some((name) => !optional.has(name) && name !== UNNAMED_MEMBERS);'),
  ('M7 a field nobody could name is a field a class lacks', P, '    return fields.instance.some((name) => !optional.has(name) && !NAMES_EVERY_CLASS_HAS.has(name) && name !== UNNAMED_MEMBERS);', '    return fields.instance.some((name) => !optional.has(name) && !NAMES_EVERY_CLASS_HAS.has(name));'),
  ('M8 a static field refuses a class too', P, '    return fields.instance.some((name) => !optional.has(name) && !NAMES_EVERY_CLASS_HAS.has(name) && name !== UNNAMED_MEMBERS);', '    return [...fields.instance, ...fields.static].some((name) => !optional.has(name) && !NAMES_EVERY_CLASS_HAS.has(name) && name !== UNNAMED_MEMBERS);'),
  ('M9 a class is not asked', P, ".where('kind', 'in', ['class', 'interface']).execute();", ".where('kind', 'in', ['interface']).execute();"),
  ('M10 an interface is not asked', P, ".where('kind', 'in', ['class', 'interface']).execute();", ".where('kind', 'in', ['class']).execute();"),
  ('M11 optional fields are not stored', X, '...(optional.size === 0 ? {} : { optional: [...optional].sort() })', ''),
  ('M12 optional fields are not read back', C, '  return optional === undefined ? { instance, static: statics } : { instance, static: statics, optional };', '  return { instance, static: statics };'),
  ('M13 an optional field is not part of what a file exports', I, '      ...(names.optional ?? []).map((field) => `${s.name}.${field}|optional`),\n', ''),
  ('M14 two signatures may each name a type', X, '  return named.length > 1 ? null : { argument, unlessGiven: named[0] ?? null };', '  return { argument, unlessGiven: named[0] ?? null };'),
  ('M15 a signature that names no one type is left out', X, '      if (name === null) return null;\n      named.push(name);', '      if (name !== null) named.push(name);'),
  ('M16 a type written around the name is the name', X, '  return type === null || type.name === null || qualified == null || qualified.text !== type.name ? null : { name: type.name };', '  return type === null || type.name === null ? null : { name: type.name };'),
  ('M17 a name the annotation reader refuses is read as written', X, '  return type === null || type.name === null || qualified == null || qualified.text !== type.name ? null : { name: type.name };', "  return qualified == null || nodeType(qualified) !== 'type_identifier' ? null : { name: qualified.text };"),
  ('M18 a rest parameter there is read by its type', X, "  if (param === undefined || taking.slice(0, position + 1).some((each) => nodeType(each.childForFieldName('pattern') ?? each) === 'rest_pattern')) return null;", '  if (param === undefined) return null;'),
  ('M19 a name through a namespace is not read', X, '    return module === undefined ? null : { name: name.text, importModule: module };', '    return null;'),
  ('M20 a name through a namespace is one of the file', X, '    return module === undefined ? null : { name: name.text, importModule: module };', '    return module === undefined ? null : { name: name.text };'),
  ('M21 the type named is not said to be a guard', X, 'member: { ...member, argument: position, unlessGiven: true } };\n  }', 'member: { ...member, argument: position } };\n  }'),
  ('M22 the module of the type named is dropped', X, 'toName: name, ...(importModule === undefined ? {} : { importModule }), edgeType', 'toName: name, edgeType'),
  ('M23 only the first declaration of the type is asked', P, '  return declarations.some((declaration) => {', '  return declarations.slice(0, 1).some((declaration) => {'),
  ('M24 an optional parameter property is needed', X, "        if (name !== undefined && pt === 'optional_parameter') optional.add(name);\n", ''),
  ('M25 an optional member under a quoted name is needed', X, "      if (name !== null && !isStaticMember(member) && nodeChildren(member).some((child) => nodeType(child) === '?')) optional.add(name);\n", ''),
  ('M26 an optional field is needed, as the extractor says it', X, "      if (!isStaticMember(member) && nodeChildren(member).some((child) => nodeType(child) === '?')) optional.add(name);\n", ''),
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
