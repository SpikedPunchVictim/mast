#!/usr/bin/env python3
"""Single mutations of the code of stage 9 (a call that returns `InstanceType` of the class it is given), each run against its tests.

    python3 adr/proposals/checker-widening/spikes/s47-instance-type-argument-built/mutants.py   (from the repository root)

Each mutant replaces one piece of text in one source file, runs the test files below with
vitest (which reads src/, not dist/), and puts the file back. A mutant no test fails for is
printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
I = 'src/graph/importer-repair.ts'
TESTS = [
  'src/indexer/__tests__/instance-type-argument-edges.test.ts',
  'src/indexer/__tests__/given-argument-edges.test.ts',
  'src/indexer/__tests__/constructed-argument-edges.test.ts',
]
MUTANTS = [
  # The form.
  ('M1 the form is not read', X, "  return found ?? instanceTypeArgumentOf(fn);", "  return found;"),
  ('M2 any generic type is `InstanceType`', X, "library.text !== 'InstanceType' || isTypeNameOfFile(library, library.text)) return null;", "isTypeNameOfFile(library, library.text)) return null;"),
  ('M3 an `InstanceType` the file declares is the library\'s', X, "library.text !== 'InstanceType' || isTypeNameOfFile(library, library.text)) return null;", "library.text !== 'InstanceType') return null;"),
  ('M4 the constructor\'s type parameter may have any constraint', X, "  if (taken === null || nodeType(taken) !== 'constructor_type') return null;", "  if (taken === null) return null;"),
  ('M6 two parameters may take the constructor', X, "      if (found !== null) return null;\n      found = { position, carried: null, itself: false, ofInstanceType: true };", "      found ??= { position, carried: null, itself: false, ofInstanceType: true };"),
  ('M7 the constructor\'s type parameter may be written in another parameter', X, "    } else if (namesOutsideConstructorParameters(param, only.text)) return null;\n    if (!isThis) position += 1;\n  }\n  return found;\n}\n\n/** Whether", "    }\n    if (!isThis) position += 1;\n  }\n  return found;\n}\n\n/** Whether"),
  ('M8 `ConstructorParameters<C>` names `C` like any other type', X, "  if (generic !== null && generic.text === 'ConstructorParameters' && !isTypeNameOfFile(generic, generic.text)) return false;\n", ""),
  ('M8b a `ConstructorParameters` the file declares is the library\'s', X, "generic.text === 'ConstructorParameters' && !isTypeNameOfFile(generic, generic.text)", "generic.text === 'ConstructorParameters'"),
  ('M8c a default of the type returned is not read', X, "?.childForFieldName('value') ?? null) !== null) return null;", "?.childForFieldName('value') ?? null) === undefined) return null;"),
  ('M9 a `this` parameter takes a position', X, "    } else if (namesOutsideConstructorParameters(param, only.text)) return null;\n    if (!isThis) position += 1;", "    } else if (namesOutsideConstructorParameters(param, only.text)) return null;\n    position += 1;"),
  ('M10 every position is the first', X, "      found = { position, carried: null, itself: false, ofInstanceType: true };", "      found = { position: 0, carried: null, itself: false, ofInstanceType: true };"),
  # Several signatures.
  ('M11 several signatures are read for no form', X, "  if (seen.length === 1) return first.argument;\n  const argument", "  if (seen.length === 1) return first.argument;\n  if (seen.length > 1) return null;\n  const argument"),
  ('M12 the other signatures are not asked', X, '  return seen.every((each) => (each.argument?.ofInstanceType === true ? each.argument.position === argument.position : leavesAClassTo(each.node, argument.position))) ? argument : null;', '  return argument;'),
  ('M13 the signatures after are not asked', X, '  return seen.every((each) => (each.argument?.ofInstanceType === true ? each.argument.position === argument.position : leavesAClassTo(each.node, argument.position))) ? argument : null;', '  const at = seen.findIndex((each) => each.argument?.ofInstanceType === true);\n  return seen.slice(0, at).every((each) => leavesAClassTo(each.node, argument.position)) ? argument : null;'),
  ('M14 a rest parameter leaves the class', X, "  return taking.length <= position && !taking.some((param) => nodeType(param.childForFieldName('pattern') ?? param) === 'rest_pattern');", '  return taking.length <= position;'),
  ('M15 a signature with no parameter there takes the class', X, "  return taking.length <= position && !taking.some((param) => nodeType(param.childForFieldName('pattern') ?? param) === 'rest_pattern');", '  return false && taking.length <= position;'),
  ('M16 a parameter there leaves the class', X, "  return taking.length <= position && !taking.some((param) => nodeType(param.childForFieldName('pattern') ?? param) === 'rest_pattern');", "  return !taking.some((param) => nodeType(param.childForFieldName('pattern') ?? param) === 'rest_pattern');"),
  ('M17 two of the form may take the class at two positions', X, '  return seen.every((each) => (each.argument?.ofInstanceType === true ? each.argument.position === argument.position : leavesAClassTo(each.node, argument.position))) ? argument : null;', '  return seen.every((each) => (each.argument?.ofInstanceType === true ? true : leavesAClassTo(each.node, argument.position))) ? argument : null;'),
  ('M18 another of the form is asked as any other signature', X, '  return seen.every((each) => (each.argument?.ofInstanceType === true ? each.argument.position === argument.position : leavesAClassTo(each.node, argument.position))) ? argument : null;', '  return seen.every((each) => (each.argument === argument || leavesAClassTo(each.node, argument.position))) ? argument : null;'),
  ('M20 a function declared several ways is read as before', X, "    const argument = argumentOfSignatures(seen);\n    if (argument !== null && row !== undefined) {", "    const argument = seen.length === 1 ? seen[0]?.argument ?? null : null;\n    if (argument !== null && row !== undefined) {"),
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
