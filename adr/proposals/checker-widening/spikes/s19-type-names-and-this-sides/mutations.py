import sys,subprocess,shutil
F='src/ast/extractors/typescript.ts'; keep=sys.argv[1]
muts={
 'depth guard': ("  if (depth > 8) return null;\n","  if (depth > 800000) return null;\n"),
 'switch case flattening': ("nodeNamedChildren(node).flatMap((child) => (nodeType(child) === 'switch_case' || nodeType(child) === 'switch_default' ? nodeNamedChildren(child) : [child]))","nodeNamedChildren(node)"),
 'field side': (" || (b.isStatic === true) !== (said.side === 'static'))",")"),
 'InstanceType of an instance': ("return made !== null && made.side === 'static' ? { name: made.name, side: 'instance' } : null;","return made !== null ? { name: made.name, side: 'instance' } : null;"),
 'union of two': ("return present.length === 1 ? read(present[0]) : null;","return read(present[0]);"),
 'wrappers': ("new Set(['Readonly', 'Required', 'Partial', 'NonNullable', 'Pick', 'Omit'])","new Set(['Readonly'])"),
 'intersection first': ("membersOf(type).map(read).find((side) => side !== null) ?? null","membersOf(type).map(read).reverse().find((side) => side !== null) ?? null"),
 'fields of another class': ("said.name !== className || ","false || "),
 'typeof a parameter': (" && !isParameterAround(type, named.text)",""),
 'shadowed wrapper': (" && !isTypeNameOfFile(name, name.text)",""),
 'decorator outside': ("if (outside !== null && node.id === outside.id) continue;",""),
 'type parameter (D169)': ("return typeParameterAround(child, name) !== null || isDeclaredInABlock(child, name) ? null : name;","return isDeclaredInABlock(child, name) ? null : name;"),
 'local declaration (D169)': ("return typeParameterAround(child, name) !== null || isDeclaredInABlock(child, name) ? null : name;","return typeParameterAround(child, name) !== null ? null : name;"),
 'unconstrained type parameter': ("return constraint === null ? null : read(typesIn(constraint)[0]);","return constraint === null ? { name: type.text, side: 'instance' } : read(typesIn(constraint)[0]);"),
 'static initializer': ("classScopeBindings, onCallSite, isStaticMember(member));","classScopeBindings, onCallSite);"),
 'Record': ("    if (isTheLibrarys && name.text === 'Record') return null;\n",""),
 'import clause only': ("(findChildByType(statement, 'import_clause')?.text ?? '')","statement.text"),
 'import alias': ("if (t === 'import_alias') return findChildByType(statement, 'identifier')?.text === name;",""),
 'ambient': ("exported !== null && nodeType(exported) === 'ambient_declaration' ? exported.namedChildren[0] ?? null : exported","exported"),
 'export statement': ("t === 'export_statement' ? statement.childForFieldName('declaration') : statement","statement"),
 'a function is not a type': ("declaration !== null && LOCAL_TYPE_DECLARATION_TYPES.has(nodeType(declaration)) && declaration","declaration !== null && declaration"),
 'parenthesized': ("  if (t === 'parenthesized_type') return read(typesIn(type)[0]);\n",""),
 'null in a union': ("(member.text === 'undefined' || member.text === 'null')","(member.text === 'undefined')"),
 'typeof a.B': ("named !== undefined && nodeType(named) === 'identifier' && ","named !== undefined && "),
 'comment in arguments': ("const first = typeArguments === null ? undefined : typesIn(typeArguments)[0];","const first = typeArguments === null ? undefined : nodeNamedChildren(typeArguments)[0];"),
 'comment in constraint': ("read(typesIn(constraint)[0])","read(nodeNamedChildren(constraint)[0])"),
 'comment after typeof': ("const named = typesIn(type)[0];","const named = nodeNamedChildren(type)[0];"),
 'comment in annotation': ("return annotation === null ? null : typesIn(annotation)[0] ?? null;","return annotation === null ? null : nodeNamedChildren(annotation)[0] ?? null;"),
 'own side in a static': ("said.name === own?.name && said.side === own.side","said.name === own?.name"),
 'ctor property is an instance field': ("resolution: 'field_type', isStatic: isStaticMember(member) });","resolution: 'field_type' });"),
 'members flattened': ("(nodeType(member) === nodeType(type) ? membersOf(member) : [member])","[member]"),
}
for k,(a,b) in muts.items():
    s=open(keep).read()
    assert s.count(a)==1,k
    open(F,'w').write(s.replace(a,b))
    r=subprocess.run('pnpm vitest run src/indexer/__tests__/type-name-scope-edges.test.ts src/indexer/__tests__/this-parameter-edges.test.ts',shell=True,capture_output=True,text=True)
    out=r.stdout+r.stderr
    import re
    m=re.search(r'Tests .*',out)
    print(k,'=>','KILLED' if r.returncode!=0 else 'SURVIVED', re.sub(r'\x1b\[[0-9;]*m','',m.group(0)) if m else '')
shutil.copy(keep,F)
