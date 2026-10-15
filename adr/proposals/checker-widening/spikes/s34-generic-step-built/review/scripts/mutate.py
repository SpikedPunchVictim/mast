#!/usr/bin/env python3
# usage: mutate.py   (run from review/); applies one mutation at a time to mut/src, runs the new test file, restores
import subprocess, os, sys
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
M = os.path.join(R, 'mut')
ORIG = '$R/src'
EX = 'ast/extractors/typescript.ts'; POP = 'graph/populate.ts'; REP = 'graph/importer-repair.ts'
MUTS = [
 ('own-type-parameter check', EX, "if (!typesIn(typeParameters).some((each) => each.childForFieldName('name')?.text === parameter)) return null;", ""),
 ('two constructor parameters (found !== null)', EX, "if (found !== null) return null;\n      found = position;", "found = position;"),
 ('T named in another parameter', EX, "} else if (annotation !== null && namesTheType(annotation, parameter)) return null;\n    else if (isRest && found === null) return null;", "} else if (isRest && found === null) return null;"),
 ('rest before the one found', EX, "    else if (isRest && found === null) return null;\n", ""),
 ('!isRest on the constructor parameter', EX, "if (type !== undefined && !isRest && PARAMETER_TYPES.has", "if (type !== undefined && PARAMETER_TYPES.has"),
 ('PARAMETER_TYPES on the constructor parameter', EX, "!isRest && PARAMETER_TYPES.has(nodeType(param)) && constructsOnly", "!isRest && constructsOnly"),
 ('this parameter takes no position', EX, "    if (pattern !== null && nodeType(pattern) === 'this') continue;\n    const annotation = findChildByType(param, 'type_annotation');", "    const annotation = findChildByType(param, 'type_annotation');"),
 ('return is a bare type identifier', EX, "if (returned === null || nodeType(returned) !== 'type_identifier' || typeParameters === null || params === null) return null;", "if (returned === null || typeParameters === null || params === null) return null;"),
 ('constructor type has type parameters of its own', EX, "return findChildByType(type, 'type_parameters') === null && (taken === null || !namesTheType(taken, parameter));", "return (taken === null || !namesTheType(taken, parameter));"),
 ('T among what the constructor takes', EX, "return findChildByType(type, 'type_parameters') === null && (taken === null || !namesTheType(taken, parameter));", "return findChildByType(type, 'type_parameters') === null;"),
 ('constructor makes T (made.text !== parameter)', EX, "if (made === null || nodeType(made) !== 'type_identifier' || made.text !== parameter) return false;", "if (made === null || nodeType(made) !== 'type_identifier') return false;"),
 ('union: every -> some', EX, "members.length > 0 && members.every((member) => constructsOnly(member, parameter, depth))", "members.length > 0 && members.some((member) => constructsOnly(member, parameter, depth))"),
 ('alias applied to one argument (others.length)', EX, "if (only === undefined || others.length > 0 || nodeType(only) !== 'type_identifier' || only.text !== parameter) return false;", "if (only === undefined || nodeType(only) !== 'type_identifier' || only.text !== parameter) return false;"),
 ('alias applied to T (only.text !== parameter)', EX, "if (only === undefined || others.length > 0 || nodeType(only) !== 'type_identifier' || only.text !== parameter) return false;", "if (only === undefined || others.length > 0 || nodeType(only) !== 'type_identifier') return false;"),
 ('alias name is a type parameter or declared in a block', EX, "  if (typeParameterAround(name, name.text) !== null || isDeclaredInABlock(name, name.text)) return false;\n", ""),
 ('alias has one parameter (more.length === 0)', EX, "ownName !== undefined && more.length === 0 && constructsOnly", "ownName !== undefined && constructsOnly"),
 ('alias depth limit', EX, "if (t !== 'generic_type' || depth >= MAX_CONSTRUCTOR_ALIASES) return false;", "if (t !== 'generic_type') return false;"),
 ('aliasOfFile: one declaration of the name', EX, "return only !== undefined && others.length === 0 && nodeType(only) === 'type_alias_declaration' ? only : null;", "return only !== undefined && nodeType(only) === 'type_alias_declaration' ? only : null;"),
 ('method: one signature (seen.length === 1)', EX, "if (first.argument !== null && seen.length === 1 && WRITTEN_MEMBER_NAMES.has(nodeType(first.name))) {", "if (first.argument !== null && WRITTEN_MEMBER_NAMES.has(nodeType(first.name))) {"),
 ('method: written member name', EX, "if (first.argument !== null && seen.length === 1 && WRITTEN_MEMBER_NAMES.has(nodeType(first.name))) {", "if (first.argument !== null && seen.length === 1) {"),
 ('function: one signature (seen.length === 1)', EX, "const argument = seen.length === 1 ? seen[0]?.argument ?? null : null;", "const argument = seen[0]?.argument ?? null;"),
 ('namesWrittenIn: type arguments written', EX, "if (list === null || nodeType(list) !== 'arguments' || call.childForFieldName('type_arguments') !== null) return null;", "if (list === null || nodeType(list) !== 'arguments') return null;"),
 ('namesWrittenIn: list is an arguments node', EX, "if (list === null || nodeType(list) !== 'arguments' || call.childForFieldName('type_arguments') !== null) return null;", "if (list === null || call.childForFieldName('type_arguments') !== null) return null;"),
 ('namesWrittenIn: spread', EX, "  if (written.some((argument) => nodeType(argument) === 'spread_element')) return null;\n", ""),
 ('withArgumentsRead: a local is not the import', EX, "if (declared !== null) return declared.imported === null ? null : { name: declared.imported.exported, importModule: declared.imported.module };\n    return names.ownParams", "if (declared !== null && declared.imported !== null) return { name: declared.imported.exported, importModule: declared.imported.module };\n    return names.ownParams"),
 ('withArgumentsRead: dynamic import placed by its module', EX, "if (declared !== null) return declared.imported === null ? null : { name: declared.imported.exported, importModule: declared.imported.module };\n    return names.ownParams", "if (declared !== null) return null;\n    return names.ownParams"),
 ('withArgumentsRead: own parameter', EX, "return names.ownParams.has(node.text) || site.nestedParams.has(node.text) ? null : { name: node.text };", "return site.nestedParams.has(node.text) ? null : { name: node.text };"),
 ('withArgumentsRead: nested parameter', EX, "return names.ownParams.has(node.text) || site.nestedParams.has(node.text) ? null : { name: node.text };", "return names.ownParams.has(node.text) ? null : { name: node.text };"),
 ('argumentsPlacedByImport: placed by the import binding', EX, "return binding === undefined ? { name: argument.name, importModule: null } : { name: binding.exported, importModule: binding.module };", "return { name: argument.name, importModule: null };"),
 ('argumentsPlacedByImport: exported name under an alias', EX, "return binding === undefined ? { name: argument.name, importModule: null } : { name: binding.exported, importModule: binding.module };", "return binding === undefined ? { name: argument.name, importModule: null } : { name: argument.name, importModule: binding.module };"),
 ('walk: the row is a class', POP, "current = row?.kind === 'class' ? row : undefined;", "current = row;"),
 ('chainKey: arguments in the key', POP, "`${step.member}${step.called === true ? `(${(step.args ?? []).map(written).join(',')})` : ''}${step.awaited === true ? '!' : ''}`", "`${step.member}${step.called === true ? '()' : ''}${step.awaited === true ? '!' : ''}`"),
 ('probe: an awaited row with a position', POP, "      if (only.argument !== null) return argumentAnswer(only.argument);\n", "      if (only.argument !== null) return argumentAnswer(0);\n"),
 ('repair: position in what is compared', REP, "${row.argument === null ? '' : `(${String(row.argument)})`}", ""),
 ('emitReturnTypes: row !== undefined', EX, "if (argument !== null && row !== undefined) {", "if (argument !== null && row !== undefined && false) {"),
]
only = sys.argv[1:] 
tests = os.environ.get('TESTS', 'src/indexer/__tests__/constructed-argument-edges.test.ts').split()
env = dict(os.environ, TMPDIR=os.path.join(M, 'tmp'))
for name, rel, old, new in MUTS:
    if only and not any(o in name for o in only): continue
    path = os.path.join(M, 'src', rel)
    src = open(os.path.join(ORIG, rel)).read()
    if src.count(old) != 1:
        print(f'SKIP (pattern found {src.count(old)} times): {name}'); continue
    open(path, 'w').write(src.replace(old, new))
    r = subprocess.run([os.path.join(M, 'node_modules/.bin/vitest'), 'run', *tests], cwd=M, env=env, capture_output=True, text=True)
    out = r.stdout + r.stderr
    failed = [l.strip() for l in out.splitlines() if 'FAIL' in l or '×' in l][:3]
    print(('KILLED  ' if r.returncode != 0 else 'SURVIVED') + f' {name}' + (f'   <- {' || '.join(f[-95:] for f in failed)}' if failed else ''))
    open(path, 'w').write(src)
