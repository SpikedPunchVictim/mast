import subprocess, sys, os, shutil
WT = sys.argv[1]; OUT = sys.argv[2]
TS='src/ast/extractors/typescript.ts'; PO='src/graph/populate.ts'; IR='src/graph/importer-repair.ts'; ER='src/indexer/edge-repair.ts'; DB='src/graph/db.ts'
M = [
 ('M01',TS,"if (!isJavaScript) emitReturnTypes(topLevel, edges);","emitReturnTypes(topLevel, edges);"),
 ('M02',TS,"  'static_method',\n  'return_type',\n]);","  'static_method',\n]);"),
 ('M03',TS,"if (called === null || site.nestedParams.has(called.callee)) return null;\n  return { ...called, callee: `${called.callee}.${parsed.method}`, resolution: 'return_type' };","if (called === null) return null;\n  return { ...called, callee: `${called.callee}.${parsed.method}`, resolution: 'return_type' };"),
 ('M05',TS,"if (called && nodeType(node) === 'identifier') {","if (nodeType(node) === 'identifier') {"),
 ('M06',TS,"if (called && nodeType(node) === 'identifier') {","if (called) {"),
 ('M07',TS,"through.unshift({ member: RETURNED, called: true, ...(awaited ? { awaited: true as const } : {}) });","through.unshift({ member: RETURNED, called: true });"),
 ('M07b',TS,"through.unshift({ member: RETURNED, called: true, ...(awaited ? { awaited: true as const } : {}) });","through.unshift({ member: RETURNED, called: true, awaited: true as const });"),
 ('M08',TS,"if (t === 'function_declaration' || t === 'generator_function_declaration' || t === 'function_signature') {\n      name = declNode.childForFieldName('name')?.text ?? null;\n      written = declNode;","if (t === 'function_declaration' || t === 'function_signature') {\n      name = declNode.childForFieldName('name')?.text ?? null;\n      written = declNode;"),
 ('M09',TS,"if (t === 'function_declaration' || t === 'generator_function_declaration' || t === 'function_signature') {\n      name = declNode.childForFieldName('name')?.text ?? null;\n      written = declNode;","if (t === 'function_declaration' || t === 'generator_function_declaration') {\n      name = declNode.childForFieldName('name')?.text ?? null;\n      written = declNode;"),
 ('M10',TS,"} else if (t === 'lexical_declaration' || t === 'variable_declaration') {\n      const declarator = findChildByType(declNode, 'variable_declarator');\n      const value = declarator?.childForFieldName('value') ?? null;\n      // An annotation","} else if (t === 'lexical_declaration') {\n      const declarator = findChildByType(declNode, 'variable_declarator');\n      const value = declarator?.childForFieldName('value') ?? null;\n      // An annotation"),
 ('M11',TS,"if (declarator != null && isFunctionValue(value) && findChildByType(declarator, 'type_annotation') === null) {","if (declarator != null && isFunctionValue(value)) {"),
 ('M12',TS,"if (t === 'lexical_declaration' && nodeType(node) === 'export_statement') emitConstantTypes(declNode, edges);","if (t === 'lexical_declaration') emitConstantTypes(declNode, edges);"),
 ('M13',TS,"if (t === 'lexical_declaration' && nodeType(node) === 'export_statement') emitConstantTypes(declNode, edges);","if (nodeType(node) === 'export_statement') emitConstantTypes(declNode, edges);"),
 ('M14',TS,"isSignature: t === 'function_signature' && !isAmbientFunction(declNode)","isSignature: t === 'function_signature'"),
 ('M15',TS,"const seen = declared.some((each) => each.isSignature) ? declared.filter((each) => each.isSignature) : declared;\n    const type = seen[0]?.type ?? null;\n    const row","const seen = declared;\n    const type = seen[0]?.type ?? null;\n    const row"),
 ('M16',TS,"if (type === null || type.name === null || row === undefined) continue;","if (type === null || row === undefined) continue;"),
 ('M17',TS,"if (!seen.every((each) => each.type !== null && each.type.name === type.name && each.type.awaited === type.awaited)) continue;\n    edges.push({ fromName: name, fromLine: row.line","edges.push({ fromName: name, fromLine: row.line"),
 ('M18',TS,"each.type.name === type.name && each.type.awaited === type.awaited)) continue;\n    edges.push({ fromName: name, fromLine: row.line","each.type.name === type.name)) continue;\n    edges.push({ fromName: name, fromLine: row.line"),
 ('M19',TS,"each.type !== null && each.type.name === type.name && each.type.awaited === type.awaited)) continue;\n    edges.push({ fromName: name, fromLine: row.line","each.type !== null && each.type.awaited === type.awaited)) continue;\n    edges.push({ fromName: name, fromLine: row.line"),
 ('M20',TS,"member: { name: RETURNED, isStatic: false, isCall: true, awaited: type.awaited } });","member: { name: RETURNED, isStatic: false, isCall: true, awaited: false } });"),
 ('M21',TS,"member: { name: RETURNED, isStatic: false, isCall: true, awaited: type.awaited } });","member: { name: RETURNED, isStatic: false, isCall: false, awaited: type.awaited } });"),
 ('M21b',TS,"member: { name: RETURNED, isStatic: false, isCall: true, awaited: type.awaited } });","member: { name: RETURNED, isStatic: true, isCall: true, awaited: type.awaited } });"),
 ('M22',TS,"const row = declared.find((each) => !each.isSignature);","const row = declared[0];"),
 ('M23',TS,"if (!nodeChildren(declNode).some((child) => nodeType(child) === 'const')) return;\n  for (const declarator of nodeNamedChildren(declNode)) {\n    const name = nodeType(declarator) === 'variable_declarator' ? declarator.childForFieldName('name') : null;\n    const value","for (const declarator of nodeNamedChildren(declNode)) {\n    const name = nodeType(declarator) === 'variable_declarator' ? declarator.childForFieldName('name') : null;\n    const value"),
 ('M24',TS,"if (name === null || nodeType(name) !== 'identifier' || isFunctionValue(value)) continue;","if (name === null || nodeType(name) !== 'identifier') continue;"),
 ('M25',TS,"if (name === null || nodeType(name) !== 'identifier' || isFunctionValue(value)) continue;","if (name === null || isFunctionValue(value)) continue;"),
 ('M26',TS,"const made = annotation === null ? (constructionIn(value)?.className ?? null) : null;","const made = constructionIn(value)?.className ?? null;"),
 ('M27',TS,"const typeName = type !== null && !type.awaited ? type.name : made;","const typeName = type !== null ? type.name : made;"),
 ('M28',TS,"constant: true, ...(made === null ? {} : { constructed: true as const }) };","constant: true };"),
 ('M28b',TS,"isStatic: false, isCall: false, awaited: false, constant: true,","isStatic: true, isCall: true, awaited: true, constant: true,"),
 ('M32',PO,"(edge.resolution === 'static_method' ? await resolveThroughChain(db, fromFile.id, placer, edge, [], chainReads) : null);","(await resolveThroughChain(db, fromFile.id, placer, edge, [], chainReads));"),
 ('M33',PO,"const rootSide = startsAtACall ? 'instance' : memberSideOf(edge);","const rootSide = memberSideOf(edge);"),
 ('M34',PO,"const constant = edge.resolution === 'static_method' && !(current !== undefined && VALUE_KINDS.has(current.kind))","const constant = !(current !== undefined && VALUE_KINDS.has(current.kind))"),
 ('M35',PO,"const constant = edge.resolution === 'static_method' && !(current !== undefined && VALUE_KINDS.has(current.kind))","const constant = edge.resolution === 'static_method'"),
 ('M35b',PO,"const constant = edge.resolution === 'static_method' && !(current !== undefined && VALUE_KINDS.has(current.kind))","const constant = edge.resolution === 'static_method' && current === undefined"),
 ('M36',PO,"    current = constant;\n    side = 'instance';","    current = constant;"),
 ('M37',PO,"    if (through.length === 0) return null;\n","\n"),
 ('M38',PO,"    if (startsAtACall !== (current?.kind === 'function')) return null;\n","\n"),
 ('M39',PO,"if (startsAtACall !== (current?.kind === 'function')) return null;","if (startsAtACall && current?.kind !== 'function') return null;"),
 ('M40',PO,"if (startsAtACall !== (current?.kind === 'function')) return null;","if (!startsAtACall && current?.kind === 'function') return null;"),
 ('M41',PO,"new Set(['class', 'function']);","new Set(['class']);"),
 ('M42',PO,"new Set(['class', 'function']);","new Set(['function']);"),
 ('M43',PO,"if (lookup === null || lookup.resolvedPath === null) return null;\n  const file = await db.selectFrom('files').select('id').where('path', '=', lookup.resolvedPath).executeTakeFirst();\n  if (file === undefined) return null;\n  const exportersOf","if (lookup === null || lookup.resolvedPath === null) return null;\n  const file = await db.selectFrom('files').select('id').where('path', '=', lookup.resolvedPath).executeTakeFirst();\n  if (file === undefined) return null;\n  if (lookup.resolvedPath === null) return null;\n  const exportersOf"),
 ('M44',PO,".where((eb) => eb.or([eb('is_exported', '=', 1), eb('kind', '=', 'export')]))\n        .execute();\n      for (const row of declared)",".where('is_exported', '=', 1)\n        .execute();\n      for (const row of declared)"),
 ('M45',PO,".where((eb) => eb.or([eb('is_exported', '=', 1), eb('kind', '=', 'export')]))\n        .execute();\n      for (const row of declared)",".where('kind', '=', 'export')\n        .execute();\n      for (const row of declared)"),
 ('M45b',PO,".where((eb) => eb.or([eb('is_exported', '=', 1), eb('kind', '=', 'export')]))\n        .execute();\n      for (const row of declared)",".execute();\n      for (const row of declared)"),
 ('M46',PO,"for (const row of declared) found.set(row.file_id, null);","void declared;"),
 ('M47',PO,"for (const row of constants) if (!found.has(row.file_id)) found.set(row.file_id, row.type_id);","for (const row of constants) found.set(row.file_id, row.type_id);"),
 ('M48',PO,"if (own.size > 0) return own.get(file.id) ?? null;","if (own.get(file.id) != null) return own.get(file.id) ?? null;"),
 ('M49',PO,"return only === undefined || others.length > 0 ? null : only[1];","return only === undefined ? null : only[1];"),
 ('M50',PO,".innerJoin('re_export_chain', 're_export_chain.file_id', 'rf.from_file_id')\n            .select('rf.to_file_id as file_id'),\n        ),\n    )\n    .selectFrom('re_export_chain')\n    .select('file_id')\n    .distinct()\n    .execute();\n  const [only",".innerJoin('re_export_chain', 're_export_chain.file_id', 'rf.to_file_id')\n            .select('rf.to_file_id as file_id'),\n        ),\n    )\n    .selectFrom('re_export_chain')\n    .select('file_id')\n    .distinct()\n    .execute();\n  const [only"),
 ('M51',PO,"...byChainRead, ...byConstantType]) holders.add(row.path);","...byChainRead]) holders.add(row.path);"),
 ('M52',PO,"  await db.deleteFrom('constant_types').where('file_id', '=', file.id).execute();\n","\n"),
 ('M53',PO,"if (owner_id !== null && member.self === true) {","if (member.self === true && owner_id !== null && true) {"),
 ('M54',IR,"read.set(`${classKey(owner)}\\0constant`,","read.set(classKey(owner),"),
 ('M55',IR,"members: `${row.typePath}\\n${row.typeName}`, isConstant: true });","members: `${row.typePath}\\n${row.typeName}`, isConstant: false });"),
 ('M56',IR,"members: `${row.typePath}\\n${row.typeName}`, isConstant: true });","members: `${row.typeName}`, isConstant: true });"),
 ('M57',IR,"members: `${row.typePath}\\n${row.typeName}`, isConstant: true });","members: `${row.typePath}`, isConstant: true });"),
 ('M58',IR,"(entry.isConstant ? constants : owners).push(entry.owner);","owners.push(entry.owner);"),
 ('M59',ER,"await rememberMemberTypes(db, memo, [...holders, ...paths]);","await rememberMemberTypes(db, memo, holders);"),
 ('M60',ER,"if (changed.owners.length === 0 && changed.constants.length === 0) return [];","if (changed.owners.length === 0) return [];"),
 ('M61',ER,"const importing = changed.constants.length === 0\n      ? []\n      : await findImportersOfNames(","const importing = true\n      ? []\n      : await findImportersOfNames("),
 ('M62',ER,"sources: [...new Set(changed.constants.map((ref) => ref.path))] });","sources: [] });"),
 ('M63',ER,"names: [...new Set(changed.constants.map((ref) => ref.name))],","names: [],"),
 ('M64',DB,"  type_id  INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,\n  PRIMARY KEY (file_id, name)","  type_id  INTEGER NOT NULL,\n  PRIMARY KEY (file_id, name)"),
 ('M65',DB,"  file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,\n  name     TEXT NOT NULL,\n  type_id","  file_id  INTEGER NOT NULL,\n  name     TEXT NOT NULL,\n  type_id"),
]
only = sys.argv[3:] 
tests = sys.argv and ['src/indexer/__tests__/returned-and-constant-edges.test.ts','src/indexer/__tests__/member-call-chain-edges.test.ts','src/indexer/__tests__/member-chain-edges.test.ts','src/indexer/__tests__/local-binding-chain-edges.test.ts','src/ast']
extra = os.environ.get('EXTRA_TESTS','').split()
out = open(OUT,'a')
for mid, f, old, new in M:
    if only and mid not in only: continue
    path = os.path.join(WT, f); src = open(path).read()
    n = src.count(old)
    if n != 1:
        out.write(f"{mid}\tSKIP (pattern occurs {n} times)\n"); out.flush(); continue
    open(path,'w').write(src.replace(old,new))
    try:
        r = subprocess.run(['pnpm','vitest','run',*(extra or tests)], cwd=WT, capture_output=True, text=True, timeout=600)
        tail = [l for l in r.stdout.split('\n') if 'Tests ' in l]
        failed = [l.strip() for l in r.stdout.split('\n') if l.strip().startswith('FAIL') or ' × ' in l][:4]
        status = 'KILLED' if r.returncode != 0 else 'SURVIVED'
        import re
        clean = lambda s: re.sub(r'\x1b\[[0-9;]*m','',s)
        out.write(f"{mid}\t{status}\t{clean(' '.join(tail)).strip()}\t{clean(' | '.join(failed))[:300]}\n"); out.flush()
    finally:
        open(path,'w').write(src)
