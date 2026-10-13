#!/usr/bin/env python3
"""Single mutations of the code of the fixes of D206 and D207, each run against its tests.

    python3 adr/proposals/checker-widening/spikes/s46-new-of-an-interface-name/mutants.py   (from the repository root)

Each mutant replaces one piece of text in one source file, runs the test files below with
vitest (which reads src/, not dist/), and puts the file back. A mutant no test fails for is
printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
I = 'src/graph/importer-repair.ts'
TESTS = [
  'src/indexer/__tests__/constructed-interface-name.test.ts',
  'src/indexer/__tests__/bound-constant-edges.test.ts',
  'src/indexer/__tests__/returned-and-constant-edges.test.ts',
]

MUTANTS = [
  # D207
  ('M1 the names of constants are not stored before the types are placed', P, "  await inBatches(files, (file) => insertConstantNames(db, file.filePath, file.edges));\n", ""),
  ('M2 a name stored with no type keeps none', P, ".onConflict((oc) => oc.columns(['file_id', 'name']).doUpdateSet((eb) => ({ type_id: eb.ref('excluded.type_id') })))", ".onConflict((oc) => oc.doNothing())"),
  ('M3 the last record of a name says its type', P, "  for (const constant of constants) if (!typed.has(constant.name)) typed.set(constant.name, constant);", "  for (const constant of constants) typed.set(constant.name, constant);"),
  ('M4 a name the file exports a row under is stored as a constant', P, "  for (const name of names) if (!(await exportsARowNamed(db, file.id, name))) rows.push({ file_id: file.id, name, type_id: null });", "  for (const name of names) rows.push({ file_id: file.id, name, type_id: null });"),
  # D206
  ('M5 a call on `new X()` is placed whatever `X` is', P, "    if (edge.resolution === 'new_expression' && !(await constructsAClass(db, fromFile.id, placer, edge.toName))) continue;\n", ""),
  ('M7 `X` is placed as a type', P, "toName.slice(0, dot), null, 'value');\n  const row = placed === null ? undefined : await db.selectFrom('symbols').select('kind')", "toName.slice(0, dot), null, 'type');\n  const row = placed === null ? undefined : await db.selectFrom('symbols').select('kind')"),
  ('M9 a member or constant made with `new X()` is typed by an interface of the name', P, "(meaning === 'value' ? CONSTRUCTED_KINDS : TYPE_KINDS_WITH_MEMBERS).includes(row.kind)", "TYPE_KINDS_WITH_MEMBERS.includes(row.kind)"),
  ('M10 a field set from `new X()` is read as one declared `X`', X, "resolution: isAnnotated ? 'field_type' : 'new_expression', isStatic", "resolution: 'field_type', isStatic"),
  ('M11 an annotated field is read as one set from `new X()`', X, "resolution: isAnnotated ? 'field_type' : 'new_expression', isStatic", "resolution: 'new_expression', isStatic"),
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
