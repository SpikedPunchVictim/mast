# One-line mutants of the stage 3b code, each run against the stage's test file.
import subprocess, sys
X='src/ast/extractors/typescript.ts'; P='src/graph/populate.ts'; R='src/graph/importer-repair.ts'; E='src/indexer/edge-repair.ts'
M=[
 ('M01 typed constants in JavaScript', X, "if (!isConst || isJavaScript) {", "if (!isConst) {"),
 ('M01b return types in JavaScript', X, "if (!isJavaScript) emitReturnTypes(topLevel, edges);", "emitReturnTypes(topLevel, edges);"),
 ('M08 generator declarations', X, "if (t === 'function_declaration' || t === 'generator_function_declaration' || t === 'function_signature') {", "if (t === 'function_declaration' || t === 'function_signature') {"),
 ('M10 var set to a function', X, "} else if (t === 'lexical_declaration' || t === 'variable_declaration') {\n      const declarator = findChildByType(declNode, 'variable_declarator');\n      const value = declarator?.childForFieldName('value') ?? null;\n      // An annotation on the constant", "} else if (t === 'lexical_declaration') {\n      const declarator = findChildByType(declNode, 'variable_declarator');\n      const value = declarator?.childForFieldName('value') ?? null;\n      // An annotation on the constant"),
 ('M11 annotated function constant', X, "isFunctionValue(value) && findChildByType(declarator, 'type_annotation') === null) {", "isFunctionValue(value)) {"),
 ('M12 names of statements that are not exports', X, "    if (nodeType(node) !== 'export_statement') continue;\n    const line", "    const line"),
 ('M18 overloads agreeing on awaited', X, "if (!seen.every((each) => each.type !== null && each.type.name === type.name && each.type.awaited === type.awaited)) continue;\n    edges.push({ fromName: name, fromLine: row.line", "if (!seen.every((each) => each.type !== null && each.type.name === type.name)) continue;\n    edges.push({ fromName: name, fromLine: row.line"),
 ('M22 row is the first declaration', X, "const row = declared.find((each) => !each.isSignature);\n    if (type === null || type.name === null || row === undefined) continue;", "const row = declared[0];\n    if (type === null || type.name === null || row === undefined) continue;"),
 ('N01 using is no declaration', X, "if (t === 'assignment_expression' && nodeChildren(node).some((child) => nodeType(child) === 'using')) declare(node.childForFieldName('left'), block);", ""),
 ('N02 no untyped let', X, "          if (!isConst || isJavaScript) {\n            push(name.text);\n            continue;\n          }", "          if (!isConst) continue;\n          if (isJavaScript) {\n            push(name.text);\n            continue;\n          }"),
 ('N03 no pattern names', X, "            for (const bound of namesBoundBy(name)) push(bound);\n", ""),
 ('N04 no untyped const', X, "push(name.text, typeName ?? UNTYPED, typeName !== null && made !== null);", "if (typeName !== null) push(name.text, typeName, made !== null);"),
 ('N05 no namespace export', X, "        push(findChildByType(declNode, 'identifier')?.text);\n      } else if (t === 'export_clause'", "      } else if (t === 'export_clause'"),
 ('N06 no list export', X, "for (const specifier of nodeNamedChildren(declNode)) push((specifier.childForFieldName('alias') ?? specifier.childForFieldName('name'))?.text);", ""),
 ('N07 no namespace', X, "if (name !== null && nodeType(name) !== 'string') push(name.text.split('.', 1)[0]);", ""),
 ('N08 ambient not unwrapped', X, "const declNode = nodeType(child) === 'ambient_declaration' ? (nodeNamedChildren(child)[0] ?? child) : child;\n      const t = nodeType(declNode);\n      if (t === 'namespace_export')", "const declNode = child;\n      const t = nodeType(declNode);\n      if (t === 'namespace_export')"),
 ('N09 list export with a source counted', X, "} else if (t === 'export_clause' && node.childForFieldName('source') === null) {", "} else if (t === 'export_clause') {"),
 ('N10 own file not stopped at', P, "  if (rowless.includes(targetFile.id)) return direct === undefined ? null : declarationBehindLocalAlias(db, direct.id);\n", ""),
 ('N11 star chain not stopped at', P, "    if (behind !== undefined) return null;\n", ""),
 ('N12 name stored beside an exported row', P, "      if (await exportsARowNamed(db, file.id, member.name)) continue;\n", ""),
 ('N13 untyped not stored', P, "        constants.push({ file_id: file.id, name: member.name, type_id: null });\n        continue;", "        continue;"),
 ('N14 unresolved type not stored', P, "    if (owner_id === null) {\n      constants.push({ file_id: file.id, name: member.name, type_id });\n      continue;\n    }\n    if (type_id === null) continue;", "    if (type_id === null) continue;\n    if (owner_id === null) {\n      constants.push({ file_id: file.id, name: member.name, type_id });\n      continue;\n    }"),
 ('N15 surface without row-less names', R, ", ...rowless.map((row) => `${row.name}|constant`)]),", "]),"),
 ('N16 written file surface without them', E, "withRowlessNames(await readExportSurface(db, path), writtenData.get(path)?.edges ?? [])", "await readExportSurface(db, path)"),
 ('N17 names through stars without them', R, "    for (const row of rowless) names.add(row.name);\n", ""),
 ('N18 rows filter in withRowlessNames', R, "record.member?.constant === true && !rows.has(record.member.name)", "record.member?.constant === true"),
 ('M45 own filter exported half', P, "        .where((eb) => eb.or([eb('is_exported', '=', 1), eb('kind', '=', 'export')]))\n        .execute();\n      for (const row of declared) found.set(row.file_id, null);", "        .where('kind', '=', 'export')\n        .execute();\n      for (const row of declared) found.set(row.file_id, null);"),
 ('M46 own declarations not null', P, "      for (const row of declared) found.set(row.file_id, null);\n", ""),
 ('M48 own.size', P, "  if (own.size > 0) return own.get(file.id) ?? null;\n", ""),
 ('M50 nested stars', P, "  const [only, ...others] = [...(await exportersOf(behindStars.map((row) => row.file_id)))];", "  const [only, ...others] = [...(await exportersOf((await db.selectFrom('re_export_files').select('to_file_id as file_id').where('from_file_id', '=', file.id).execute()).map((row) => row.file_id)))];"),
 ('M56 typePath in constant text', R, "members: `${row.typePath}\\n${row.typeName}`, isConstant: true", "members: `${row.typeName}`, isConstant: true"),
]
only=sys.argv[1:] 
for name,f,old,new in M:
    if only and not any(name.startswith(o) for o in only): continue
    src=open(f).read()
    if src.count(old)!=1:
        print(f'{name}: NOT APPLIED ({src.count(old)} matches)'); continue
    open(f,'w').write(src.replace(old,new,1))
    try:
        r=subprocess.run(['pnpm','vitest','run','src/indexer/__tests__/returned-and-constant-edges.test.ts'],capture_output=True,text=True)
        out=r.stdout+r.stderr
        import re
        m=re.search(r'Tests\s+(.*)',re.sub(r'\x1b\[[0-9;]*m','',out))
        print(f"{name}: {'killed' if r.returncode!=0 else 'SURVIVED'} ({m.group(1).strip() if m else 'no summary'})")
    finally:
        open(f,'w').write(src)
