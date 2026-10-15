#!/usr/bin/env python3
"""Single mutations of the code of stage 7 (a member typed with an intersection), each run against its tests.

    python3 adr/proposals/checker-widening/spikes/s43-intersection-member-types-built/mutants.py   (from the repository root)

Each mutant replaces one piece of text in one source file, runs the test files below with
vitest (which reads src/, not dist/), and puts the file back. A mutant no test fails for is
printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
TESTS = [
  'src/indexer/__tests__/intersection-member-edges.test.ts',
  'src/indexer/__tests__/member-call-chain-edges.test.ts',
]
ASK = "      if (answer !== null) return answer;\n    }\n    return null;\n  };"

MUTANTS = [
  # What is recorded.
  ('M1 a part that names no type is passed over', X, "    if (name === null || name.includes(UNION_SEPARATOR)) break;\n    named.push(name);", "    if (name === null || name.includes(UNION_SEPARATOR)) continue;\n    named.push(name);"),
  ('M2 the parts of what a promise gives are recorded', X, "more: promised === null ? namedUpToTheFirstUnread(later) : [] };", "more: namedUpToTheFirstUnread(later) };"),
  ('M3 `Omit<X>` as a later part is read as `X`', X, "    const name = leavesMembersOut(part) ? null : instanceNameOf(part, false);", "    const name = instanceNameOf(part, false);"),
  ('M19 `Omit<X>` as the first part is read as `X`', X, "  if (first !== undefined && later.length > 0 && leavesMembersOut(first)) return null;", ""),
  ('M20 an intersection in parentheses is one part', X, "    return inner !== undefined && others.length === 0 ? intersectionPartsOf(inner) : [type];", "    return [type];"),
  ('M21 a member two object types of an alias declare is read from the first', X, "|| declared.get(name.text) !== 1) continue;", ") continue;"),
  ('M22 what a method of an alias returns is recorded', X, "    if (nodeType(member) !== 'property_signature' || name === null", "    if (name === null"),
  ('M4 the object types of a union are read', X, "  return t === 'intersection_type' ? membersOf(type).flatMap(objectTypesOf) : [];", "  return t === 'intersection_type' || t === 'union_type' ? membersOf(type).flatMap(objectTypesOf) : [];"),
  ('M5 an object type in parentheses is not read', X, "  if (t === 'parenthesized_type') return typesIn(type).slice(0, 1).flatMap(objectTypesOf);", "  if (t === 'parenthesized_type') return [];"),
  ('M6 two signatures that differ in a later part are taken as one', X, " && each.type.more.join(UNION_SEPARATOR) === type.more.join(UNION_SEPARATOR))) {", ")) {"),
  ('M7 no later part of a class or interface member is recorded', X, "    for (const [at, later] of type.more.entries()) edges.push({ fromName: ownerName,", "    for (const [at, later] of ([] as string[]).entries()) edges.push({ fromName: ownerName,"),
  ('M23 no later part of an alias member is recorded', X, "    for (const [at, later] of type.more.entries()) edges.push({ fromName: aliasName,", "    for (const [at, later] of ([] as string[]).entries()) edges.push({ fromName: aliasName,"),
  # What is stored.
  ('M8 every part is stored as the first', P, "type_argument: member.typeArgument ?? null, part });", "type_argument: member.typeArgument ?? null, part: 0 });"),
  ('M9 a part that was not placed does not end the parts', P, "      if (part === 0 ? partsOf.has(said) : partsOf.get(said) !== part) {", "      if (part === 0 && partsOf.has(said)) {"),
  ('M10 a member said a second time is read again', P, "      if (part === 0 ? partsOf.has(said) : partsOf.get(said) !== part) {", "      if (part !== 0 && partsOf.get(said) !== part) {"),
  # What is read.
  ('M24 a value of several parts is not asked for a `then`', P, "    if (step.awaited === true && parts.length > 0 && typed !== 'stop' && typed !== null) {", "    if (step.awaited === true && parts.length === 1 && typed !== 'stop' && typed !== null) {"),
  ('M11 a member is its first part and no other', P, "      if (typed.length > 1) return partsAnswer(several, typed.map((each) => each.type_id));", ""),
  ('M12 only the first part is asked', P, ASK, ASK.replace("if (answer !== null) return answer;", "return answer;")),
  ('M13 a part that stops the walk is passed over', P, ASK, ASK.replace("if (answer !== null) return answer;", "if (typeof answer === 'number') return answer;")),
  ('M14 two rows of a name that say different parts are read as the first', P, "said.some((rows) => text(rows) !== text(typed)) || ", ""),
  ('M15 the parts are asked last first', P, "    for (const row of rows) {\n      reads.set(row.id, row.file_id);", "    for (const row of [...rows].reverse()) {\n      reads.set(row.id, row.file_id);"),
  ('M16 a part asked is not recorded as read', P, "    for (const row of rows) {\n      reads.set(row.id, row.file_id);", "    for (const row of rows) {"),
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
