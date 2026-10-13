#!/usr/bin/env python3
"""Single mutations of the code of stage 6 (a call that returns the value it is given), each run against its tests.

    python3 adr/proposals/checker-widening/spikes/s41-given-argument-built/mutants.py   (from the repository root)

Each mutant replaces one piece of text in one source file, runs the test files below with
vitest (which reads src/, not dist/), and puts the file back. A mutant no test fails for is
printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
TESTS = [
  'src/indexer/__tests__/given-argument-edges.test.ts',
  'src/indexer/__tests__/constructed-argument-edges.test.ts',
  'src/indexer/__tests__/carried-type-edges.test.ts',
]

MUTANTS = [
  # The declaration.
  ('X1 a `this` parameter declared as the type is the one given', X, "const itself = type !== undefined && !isThis && nodeType(type) === 'type_identifier' && type.text === parameter;", "const itself = type !== undefined && nodeType(type) === 'type_identifier' && type.text === parameter;"),
  ('X2 any parameter declared with one name is the one given', X, "const itself = type !== undefined && !isThis && nodeType(type) === 'type_identifier' && type.text === parameter;", "const itself = type !== undefined && !isThis && nodeType(type) === 'type_identifier';"),
  ('X3 the record does not say the value is returned as it is', X, "member: { ...member, argument: position, self: true } };", "member: { ...member, argument: position } };"),
  # The call.
  ('X4 `new` of anything is a name constructed', X, "  return constructor !== null && nodeType(constructor) === 'identifier' ? constructor : null;", "  return constructor !== null ? constructor : null;"),
  ('X5 a name constructed is read as the name', X, "    const how = constructed === null ? {} : { constructed: true as const };", "    const how = {};"),
  ('X6 a name constructed loses its mark when the import is placed', X, "return binding === undefined ? { ...argument, importModule: null } : { ...argument, name: binding.exported, importModule: binding.module };", "return binding === undefined ? { name: argument.name, importModule: null } : { name: binding.exported, importModule: binding.module };"),
  ('X7 a parameter of the name is not looked for', X, "    return names.ownParams.has(name.text) ? null : { name: name.text, ...how };", "    return { name: name.text, ...how };"),
  ('X16 a local of the name is not looked for where the name is constructed', X, "    const declared = visibleDeclaration(names.declarations, name.text, name);", "    const declared = constructed === null ? visibleDeclaration(names.declarations, name.text, name) : null;"),
  ('X17 a function expression does not hide its own name (D201)', X, "  return ownName === undefined ? params : new Set([...params, ownName]);", "  return params;"),
  # The field.
  ('X8 a field with an annotation is read by its call', X, "    if (nodeType(member) !== 'public_field_definition' || findChildByType(member, 'type_annotation') !== null) continue;", "    if (nodeType(member) !== 'public_field_definition') continue;"),
  ('X9 a field set from anything is read by it', X, "    if (name === null || value === null || nodeType(unwrapValue(value)) !== 'call_expression') continue;", "    if (name === null || value === null) continue;"),
  ('X10 a field of JavaScript is read by its call', X, "  const fieldSources = isJavaScript ? [] : collectFieldSources(bodyNode);", "  const fieldSources = collectFieldSources(bodyNode);"),
  ('X11 a field of either side is read', X, "fieldSources.filter((f) => f.isStatic === isStaticScope).map(", "fieldSources.map("),
  ('X12 a field is read where a `this` parameter says what `this` is', X, "    ...(isOwn ? { fieldSources:", "    ...(true ? { fieldSources:"),
  ('X14 a field set from a call on any name is read', X, "  if (parsed === null || parsed.receiver?.split('.')[0] !== 'this') return null;", "  if (parsed === null) return null;"),
  ('X15 no field is read by its call', X, "    const fromSource = source === undefined ? null : resolveFieldSource(env, site, source, parsed.method, names);", "    const fromSource = null;"),
  # The store and the walk.
  ('P1 a member typed `this` with an argument is stored as itself', P, "    if (owner_id !== null && member.self === true && member.argument === undefined) {", "    if (owner_id !== null && member.self === true) {"),
  ('P2 the value given is stored as the class given', P, "is_self: member.self === true ? 1 : 0, type_id: owner_id, argument: member.argument, type_argument: null });", "is_self: 0, type_id: owner_id, argument: member.argument, type_argument: null });"),
  ('P3 the value given is answered as the class given', P, "        if (only.type_argument === null && only.is_self === 1) return givenAnswer(only.argument);\n", ""),
  ('P4 a name constructed is read where a class is taken', P, "const row = given === null || given.constructed === true ? undefined : await rowOf(", "const row = given === null ? undefined : await rowOf("),
  ('P5 a bare name is read where a value is given', P, "const row = given?.constructed !== true ? undefined : await rowOf(", "const row = given === null ? undefined : await rowOf("),
  ('P6 a name constructed is looked for as a constant made', P, "const constant = given === null || given.constructed === true ? null : await madeConstantOf(", "const constant = given === null ? null : await madeConstantOf("),
  ('P7 anything of the name constructed is what is given', P, "      const row = given?.constructed !== true ? undefined : await rowOf(await resolveQualifiedNameScoped(db, fromFileId, importPlacerFor(imports, given.importModule), given.name));\n      current = row?.kind === 'class' ? row : undefined;", "      const row = given?.constructed !== true ? undefined : await rowOf(await resolveQualifiedNameScoped(db, fromFileId, importPlacerFor(imports, given.importModule), given.name));\n      current = row;"),
  ('P8 the key of a chain does not say a name is constructed', P, "`${argument.constructed === true ? 'new ' : ''}${argument.name}@", "`${argument.name}@"),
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
