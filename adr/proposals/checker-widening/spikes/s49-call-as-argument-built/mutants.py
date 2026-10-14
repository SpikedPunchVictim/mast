#!/usr/bin/env python3
"""Single mutations of the code of R3 (a call written as the argument of a call that returns its argument, read as a chain), each run against its tests.

    python3 adr/proposals/checker-widening/spikes/s49-call-as-argument-built/mutants.py   (from the repository root)

Each mutant replaces one piece of text in one source file, runs the test files below with
vitest (which reads src/, not dist/), and puts the file back. A mutant no test fails for is
printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
TESTS = [
  'src/indexer/__tests__/called-argument-edges.test.ts',
  'src/indexer/__tests__/given-argument-edges.test.ts',
  'src/indexer/__tests__/instance-type-argument-edges.test.ts',
  'src/indexer/__tests__/carried-type-edges.test.ts',
]
GUARD = "  if (root !== 'this' && (isInAFieldInitializer(call) || (root !== undefined && !isSameDeclaration(names, root, call, site.call)))) return null;"
MUTANTS = [
  ('N1 a call written as an argument is carried as nothing', X, "nodeType(argument) === 'identifier' || nodeType(argument) === 'call_expression' || constructedNameOf", "nodeType(argument) === 'identifier' || constructedNameOf"),
  ('N2 a call in a field initializer may start at any name', X, GUARD, "  if (root !== 'this' && root !== undefined && !isSameDeclaration(names, root, call, site.call)) return null;"),
  ('N3 the name it starts at may be another declaration where it is read from', X, GUARD, "  if (root !== 'this' && isInAFieldInitializer(call)) return null;"),
  ('N4 a call on this is held to the same two', X, GUARD, "  if (isInAFieldInitializer(call) || (root !== undefined && !isSameDeclaration(names, root, call, site.call))) return null;"),
  ('N5 a function inside a field initializer is the initializer', X, "    if (NESTED_FUNCTION_TYPES.has(nodeType(at))) return false;\n    if (nodeType(at) === 'public_field_definition') return true;", "    if (nodeType(at) === 'public_field_definition') return true;"),
  ('N6 the call is read where it is written, and so is every name after it', X, "  const resolved = resolveCallSite(env, site, parsed, names, false, depth);\n  if (resolved === null || resolved.through", "  const resolved = resolveCallSite(env, { ...site, call }, parsed, names, false, depth);\n  if (resolved === null || resolved.through"),
  ('N7 the constants followed are counted from none', X, "  const resolved = resolveCallSite(env, site, parsed, names, false, depth);\n  if (resolved === null || resolved.through", "  const resolved = resolveCallSite(env, site, parsed, names, false, 0);\n  if (resolved === null || resolved.through"),
  ('N13 a call site reads every call given', X, "  if (read >= MAX_CALLED_ARGUMENTS) return null;\n", ""),
  ('N8 this in a static member is read as an instance', X, "      ...(names.isStaticScope && OWN_CLASS_RESOLUTIONS.has(resolved.resolution) ? { inStaticMethod: true as const } : {}),\n    },", "    },"),
  ('N9 this in any member is read as the class', X, "      ...(names.isStaticScope && OWN_CLASS_RESOLUTIONS.has(resolved.resolution) ? { inStaticMethod: true as const } : {}),\n    },", "      ...(OWN_CLASS_RESOLUTIONS.has(resolved.resolution) ? { inStaticMethod: true as const } : {}),\n    },"),
  ('N10 the arguments of the call are not placed by the imports', X, "    const argument = given.called === undefined ? given : { ...given, called: { ...given.called, through: given.called.through.map((inner) => argumentsPlacedByImport(inner, importBindings)) } };", "    const argument = given;"),
  ('N11 the module the call was placed by is dropped', X, "    ...(resolved.importModule === undefined ? {} : { importModule: resolved.importModule }),\n    called: {", "    called: {"),
  ('N12 the name keeps the dot', X, "    name: resolved.callee.slice(0, resolved.callee.length - OF_THE_VALUE.length - 1),", "    name: resolved.callee,"),
  ('R1 a call is read where a constant made for a type is', P, "given === null || given.constructed === true || given.called !== undefined ? null", "given === null || given.constructed === true ? null"),
  ('R2 a call is read where a class is', P, "given === null || given.constructed === true || given.called !== undefined ? undefined", "given === null || given.constructed === true ? undefined"),
  ('R3 a call given is not walked', P, "      if (given?.called !== undefined) {", "      if (given?.called !== undefined && given === null) {"),
  ('R4 the call is placed with no module', P, "toName: `${given.name}.`, ...(given.importModule === undefined ? {} : { importModule: given.importModule }) }", "toName: `${given.name}.` }"),
  ('R5 the side of this is dropped', P, "{ ...given.called, toName:", "{ resolution: given.called.resolution, toName:"),
  ('R6 the rows the call reads are not recorded', P, "given.called.through, reads)) ?? [];", "given.called.through, new Map())) ?? [];"),
  ('R7 two calls of one root are one key', P, "${String(argument.importModule)}${called(argument)}`;", "${String(argument.importModule)}`;"),
  ('R8 the key leaves out how the root was read', P, "`#${argument.called.resolution}${argument.called.inStaticMethod === true ? '$' : ''}[", "`#${argument.called.inStaticMethod === true ? '$' : ''}["),
  ('R9 the key leaves out the side of this', P, "`#${argument.called.resolution}${argument.called.inStaticMethod === true ? '$' : ''}[", "`#${argument.called.resolution}["),
  ('R10 the key leaves out the members of the call', P, "[${stepsKey(argument.called.through)}]`;", "[]`;"),
  ('R11 only the first part of what the call returns is gone on from', P, "    if (returned !== undefined) parts = returned;", "    if (returned !== undefined) parts = returned.slice(0, 1);"),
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
