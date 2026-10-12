#!/usr/bin/env python3
"""Single mutations of the step 2 code (several edges for one call), each run against its tests.

    python3 mutants.py            (from the repository root)

Each mutant replaces one piece of text in one source file, runs the test files below with
vitest (which reads src/, not dist/), and puts the file back. A mutant no test fails for is
printed as SURVIVED.
"""
import re, subprocess, sys

X = 'src/ast/extractors/typescript.ts'
P = 'src/graph/populate.ts'
Q = 'src/graph/queries.ts'
S = 'src/search/potential-matches.ts'
TESTS = [
  'src/indexer/__tests__/union-several-edges.test.ts',
  'src/indexer/__tests__/union-receiver-edges.test.ts',
  'src/indexer/__tests__/alias-receiver-edges.test.ts',
  'src/mcp/tools/__tests__/one-of-callers.test.ts',
]

MUTANTS = [
  # The guard, in the extractor.
  ('X1 instanceof is no test', X, "      if (operator === 'instanceof') noteRead(tests, node.childForFieldName('left'), at);\n", ""),
  ('X2 in is no test', X, "      if (operator === 'in') noteRead(tests, node.childForFieldName('right'), at);\n", ""),
  ('X3 typeof is no test', X, "      noteRead(tests, node.childForFieldName('argument'), at);\n", ""),
  ('X4 an assignment is no test', X, "      if (left !== null) note(tests, left, at);\n", ""),
  ('X5 a compound assignment is no test', X, "t === 'assignment_expression' || t === 'augmented_assignment_expression'", "t === 'assignment_expression'"),
  ('X6 the left of && || ?? is no condition', X, "      if (LOGICAL_OPERATORS.has(operator)) return [node.childForFieldName('left')];\n", ""),
  ('X7 ?? is no condition', X, "new Set(['&&', '||', '??'])", "new Set(['&&', '||'])"),
  ('X8 || is no condition', X, "new Set(['&&', '||', '??'])", "new Set(['&&', '??'])"),
  ('X9 a do is no condition', X, "new Set(['if_statement', 'while_statement', 'do_statement', 'for_statement'])", "new Set(['if_statement', 'while_statement', 'for_statement'])"),
  ('X10 a while is no condition', X, "new Set(['if_statement', 'while_statement', 'do_statement', 'for_statement'])", "new Set(['if_statement', 'do_statement', 'for_statement'])"),
  ('X11 an if is no condition', X, "new Set(['if_statement', 'while_statement', 'do_statement', 'for_statement'])", "new Set(['while_statement', 'do_statement', 'for_statement'])"),
  ('X12 a switch is no condition', X, "    if (t === 'switch_statement' || t === 'switch_case') return", "    if (t === 'switch_case') return"),
  ('X13 a conditional expression is no condition', X, "    if (t === 'ternary_expression') return [node.childForFieldName('condition')];\n", ""),
  ('X15 a test for being there is a test', X, "noteRead(tests, node, condition, isPresenceTest(node) ? 1 : 0);", "noteRead(tests, node, condition, 0);"),
  ('X16 every bare mention in a condition is a test for being there', X, "  if (t === 'if_statement' || t === 'while_statement' || t === 'ternary_expression') return true;\n  if (t !== 'binary_expression') return false;", "  if (t === 'if_statement' || t === 'while_statement' || t === 'ternary_expression') return true;\n  if (t !== 'binary_expression') return true;"),
  ('X17 a comparison with anything is a test for being there', X, "  return other !== null && (other.text === 'null' || other.text === 'undefined');", "  return other !== null;"),
  ('X18 a negation is not read through', X, " || (nodeType(top.parent) === 'unary_expression' && operatorOf(top.parent) === '!'))) top = top.parent;", ")) top = top.parent;"),
  ('X19 a test after the call counts', X, "?.get(text) ?? Infinity) < call.startIndex) return true;", "?.get(text) ?? Infinity) < Infinity) return true;"),
  ('X20 an arrow is no scope of its own', X, "const TEST_SCOPE_TYPES: ReadonlySet<string> = new Set([\n  'arrow_function', 'function_declaration',", "const TEST_SCOPE_TYPES: ReadonlySet<string> = new Set([\n  'function_declaration',"),
  ('X21 only the function the call is in is looked at', X, "    if ((byScope.get(scopeKey(scope))?.get(text) ?? Infinity) < call.startIndex) return true;\n  }\n  return false;", "    return (byScope.get(scopeKey(scope))?.get(text) ?? Infinity) < call.startIndex;\n  }\n  return false;"),
  ('X22 no call is marked', X, "        ...(isTested ? { receiverTested: true as const } : {}),\n", ""),
  ('X23 a field receiver is not looked at', X, "(resolved.resolution === 'parameter_type' || resolved.resolution === 'field_type') && resolved.through === undefined && isReceiverTested(call)", "resolved.resolution === 'parameter_type' && resolved.through === undefined && isReceiverTested(call)"),
  ('X24 a property is not read through', X, "at = t === 'member_expression' || t === 'subscript_expression' ? at.childForFieldName('object')", "at = t === 'subscript_expression' ? at.childForFieldName('object')"),
  ('X25 a call is not read through', X, "      : t === 'call_expression' ? at.childForFieldName('function')\n", ""),
  ('X26 the brackets of a statement are part of the condition', X, "    if (CONDITION_STATEMENT_TYPES.has(t)) return [bracketed(node.childForFieldName('condition'))];", "    if (CONDITION_STATEMENT_TYPES.has(t)) return [node.childForFieldName('condition')];"),
  # The forms added after the review (D198).
  ('X27 a comparison outside a condition is no test', X, "      if (EQUALITY_OPERATORS.has(operator)) return [node.childForFieldName('left'), node.childForFieldName('right')];\n", ""),
  ('X28 a for is no condition', X, "new Set(['if_statement', 'while_statement', 'do_statement', 'for_statement'])", "new Set(['if_statement', 'while_statement', 'do_statement'])"),
  ('X29 a case is no condition', X, "    if (t === 'switch_statement' || t === 'switch_case') return", "    if (t === 'switch_statement') return"),
  ('X30 a call given the receiver is no test', X, "        if (value !== null) note(tests, value, at);\n", ""),
  ('X31 a property kept in a constant is no test', X, "        else if (nodeType(value) === 'member_expression' || nodeType(value) === 'subscript_expression') noteRead(tests, value, at, 1);\n", ""),
  ('X32 a pattern is no test', X, "        if (PATTERN_TYPES.has(nodeType(name))) noteRead(tests, value, at);\n        else if", "        if"),
  ('X33 a constant set to the receiver itself is a test', X, "noteRead(tests, value, at, 1);", "noteRead(tests, value, at, 0);"),
  ('X34 any constant set from the receiver is a test', X, "        else if (nodeType(value) === 'member_expression' || nodeType(value) === 'subscript_expression') noteRead(tests, value, at, 1);", "        else noteRead(tests, value, at, 0);"),
  ('X35 a test in a function written inside is a test outside it', X, "      for (const child of nodeNamedChildren(node)) visit(child, own, null);\n      return;", "      for (const child of nodeNamedChildren(node)) visit(child, tests, null);\n      return;"),
  ('X36 a property name is read as a receiver', X, "new Set(['identifier', 'this', 'member_expression', 'subscript_expression'])", "new Set(['identifier', 'property_identifier', 'this', 'member_expression', 'subscript_expression'])"),
  # The writer.
  ('P1 the guard is not read', P, "    return targets.size > 1 && e.receiverTested === true ? 0 : targets.size;", "    return targets.size;"),
  ('P2 a tested receiver has no edge at all', P, "    return targets.size > 1 && e.receiverTested === true ? 0 : targets.size;", "    return e.receiverTested === true ? 0 : targets.size;"),
  ('P3 a member not placed is passed over', P, "    if (targets === null || own.length === 0) unionTargets.set(unionKey(e), null);\n    else unionTargets", "    if (targets === null) unionTargets.set(unionKey(e), null);\n    else unionTargets"),
  ('P4 no edge is marked', P, "        one_of: targetCount > 1 ? targetCount : null,", "        one_of: null,"),
  ('P5 the first row written is kept', P, """      .onConflict((oc) =>
        oc
          .columns(['from_id', 'to_id', 'edge_type'])
          .doUpdateSet((eb) => ({
            resolution: eb.ref('excluded.resolution'),
            call_line: eb.ref('excluded.call_line'),
            context: eb.ref('excluded.context'),
            one_of: eb.ref('excluded.one_of'),
          }))
          .where('edges.one_of', 'is not', null)
          .where(sql<boolean>`excluded.one_of IS NULL OR excluded.one_of < edges.one_of`),
      )""", "      .onConflict((oc) => oc.doNothing())"),
  ('P6 a marked row replaces a marked row', P, "          .where(sql<boolean>`excluded.one_of IS NULL OR excluded.one_of < edges.one_of`),\n", ""),
  ('P7 an alias is not opened', P, "    if (several !== null) callToSeveral.set(key, several);\n", ""),
  ('P8 an alias is opened for any rule', P, "if (side !== 'instance' || dot === -1 || (resolution !== 'field_type' && resolution !== 'parameter_type')) return null;", "if (side !== 'instance' || dot === -1) return null;"),
  ('P9 an alias is opened in a chain', P, "    const several = targetId === null && edge.through === undefined\n", "    const several = targetId === null\n"),
  ('P10 a member written out in the alias', P, "  if (await declaresField(db, alias.file_id, alias.name, 'instance', member.slice(1))) return null;\n  if (await declaresField(db, alias.file_id, alias.name, 'instance', UNLISTED_MEMBERS)) return null;\n  const parents = await parentsOf(db, alias.id);", "  if (await declaresField(db, alias.file_id, alias.name, 'instance', UNLISTED_MEMBERS)) return null;\n  const parents = await parentsOf(db, alias.id);"),
  ('P11 a part of the alias nobody read', P, "  if (await declaresField(db, alias.file_id, alias.name, 'instance', UNLISTED_MEMBERS)) return null;\n  const parents = await parentsOf(db, alias.id);", "  const parents = await parentsOf(db, alias.id);"),
  ('P12 an intersection is opened like a union', P, "  if (parents.length === 0 || (!isUnion && parents.length !== 1)) return null;", "  if (parents.length === 0) return null;"),
  ('P13 a member with no row is passed over', P, "    if (parent.edge_type === EdgeType.UNPLACED_PARENT) return null;\n    const one = (await probe(parent))", "    if (parent.edge_type === EdgeType.UNPLACED_PARENT) continue;\n    const one = (await probe(parent))"),
  ('P14 a member that leads to none is passed over', P, "    if (several === null) return null;\n    found.push(...several);", "    if (several === null) continue;\n    found.push(...several);"),
  ('P15 a member that is a union is not opened', P, "    const several = parent.kind === ALIAS_KIND ? await everyMemberAbove(db, parent, member, within) : null;", "    const several = null as readonly number[] | null;"),
  ('P16 an alias that comes back to itself', P, "  if (passed.has(alias.id)) return null;\n  const within", "  const within"),
  ('P17 the same row twice is two', P, "  const rows = found === null ? [] : [...new Set(found)];", "  const rows = found === null ? [] : [...found];"),
  ('P18 two marked edges keep the first', P, "excluded.one_of IS NULL OR excluded.one_of < edges.one_of", "excluded.one_of IS NULL"),
  ('P19 the plain call does not bring its line', P, "            call_line: eb.ref('excluded.call_line'),\n", ""),
  # The readers.
  ('S3 a verdict of the checker pass hides the site', S, "several === undefined ? verdictByKey.get(`${c.file_path}:${c.start_line}`) : undefined;", "verdictByKey.get(`${c.file_path}:${c.start_line}`);"),
  ('Q1 a marked edge is a verified caller', Q, "      .where('e.edge_type', '=', EdgeType.POTENTIAL_CALL)\n      .where('e.one_of', 'is', null)\n      .execute();", "      .where('e.edge_type', '=', EdgeType.POTENTIAL_CALL)\n      .execute();"),
  ('Q2 a marked edge begins a walk', Q, "        .where('edge_type', '=', EdgeType.POTENTIAL_CALL)\n        .where('one_of', 'is', null)\n", "        .where('edge_type', '=', EdgeType.POTENTIAL_CALL)\n"),
  ('Q3 a marked edge is walked through', Q, "            .where('e.edge_type', '=', EdgeType.POTENTIAL_CALL)\n            .where('e.one_of', 'is', null),", "            .where('e.edge_type', '=', EdgeType.POTENTIAL_CALL),"),
  ('Q4 every edge is one of several', Q, "    .where('e.one_of', 'is not', null)\n", ""),
  ('S1 the site is not said to be one of several', S, "    const several = oneOf.find((site) =>", "    const several = [...oneOf].slice(0, 0).find((site) =>"),
  ('S2 any chunk of the file is the site', S, "      site.file_path === c.file_path &&\n      (site.caller_line === c.start_line || (site.caller_symbol === c.chunk_symbol_name && site.line >= c.start_line && site.line <= c.end_line)));", "      site.file_path === c.file_path);"),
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
