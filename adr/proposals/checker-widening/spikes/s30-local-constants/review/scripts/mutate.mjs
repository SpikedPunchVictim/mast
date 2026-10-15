// usage: node mutate.mjs [wide]  -- applies each mutation to the scratch copy wt/, runs tests, restores
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const S = '$T/s32-review';
const wt = `${S}/wt`;
const M = [
  ['M01 findFilesWithEdgesInto without byChainRead', 'src/graph/populate.ts', '...byMemberType, ...byChainRead]', '...byMemberType]'],
  ['M02 findFilesWithEdgesInto without byMemberType', 'src/graph/populate.ts', '...byStar, ...byMemberType, ', '...byStar, '],
  ['M03 filesToResolveAfter without chain readers', 'src/indexer/edge-repair.ts', '...declaring, ...importing, ...reading]', '...declaring, ...importing]'],
  ['M04 no look at member types after the first group', 'src/indexer/edge-repair.ts', "  await queue(await readersOfChangedMemberTypes([...memo.memberTypePaths], new Set([...reExporterPaths, ...writtenPaths])));\n", ''],
  ['M05 no look at member types after a batch', 'src/indexer/edge-repair.ts', "    await queue(await readersOfChangedMemberTypes(batch, new Set(batch)));\n", ''],
  ['M06 holders not remembered before removal', 'src/indexer/edge-repair.ts', "  await rememberMemberTypes(db, memo, holders);\n", ''],
  ['M07 clearOutgoingEdges keeps chain_reads', 'src/graph/populate.ts', "  await db.deleteFrom('chain_reads').where('from_file_id', '=', file.id).execute();\n", ''],
  ['M08 memberTypeProbe never stops at an untyped declaration', 'src/graph/populate.ts', "return declares ? 'stop' : null;", 'return null;'],
  ['M09 memberTypeProbe ignores the side', 'src/graph/populate.ts', "      .where('m.is_static', '=', side === 'static' ? 1 : 0)\n", ''],
  ['M10 member types read a type parameter by its constraint', 'src/ast/extractors/typescript.ts', 'return constraint === null || !readsConstraint ? null', 'return constraint === null ? null'],
  ['M11 chainKey not in callKey', 'src/graph/populate.ts', '::${String(memberSideOf(e))}::${chainKey(e)}`', '::${String(memberSideOf(e))}`'],
  ['M12 the side stays the root side after a step', 'src/graph/populate.ts', "    side = 'instance';\n", ''],
  ['M13 no alias check on the chain root', 'src/graph/populate.ts', "  if (current?.kind === ALIAS_KIND && (rootSide === 'static' || !isDeclaredType)) return null;\n", ''],
  ['M14 two stored types: the first is taken', 'src/graph/populate.ts', "return typed.length === 1 && (only.awaited === 0 || step.awaited === true) ? only.type_id : 'stop';", 'return only.type_id;'],
  ['M15 parents read are not recorded', 'src/graph/populate.ts', "    reads?.set(parent.id, parent.file_id);\n", ''],
  ['M16 a file resolved again is not remembered first', 'src/indexer/edge-repair.ts', "          await rememberMemberTypes(db, memo, [path]);\n", ''],
  ['M17 a chain starts at a union too', 'src/ast/extractors/typescript.ts', ' || direct.callee.includes(UNION_SEPARATOR)) return null;', ') return null;'],
  ['M18 a chain starts at any resolution', 'src/ast/extractors/typescript.ts', 'direct === null || !CHAIN_ROOT_RESOLUTIONS.has(direct.resolution) ||', 'direct === null ||'],
  ['M19 a union member type is stored', 'src/ast/extractors/typescript.ts', ' || type === null || type.includes(UNION_SEPARATOR)) return;', ' || type === null) return;'],
  ['M20 a member type of any kind of row is stored', 'src/graph/populate.ts', 'row !== undefined && TYPE_KINDS_WITH_MEMBERS.includes(row.kind) ? placed : null', 'row !== undefined ? placed : null'],
  ['M21 own-file rows are stored as reads too', 'src/graph/populate.ts', '.filter(([, fileId]) => fileId !== fromFile.id)', ''],
  ['M22 a constructed member is placed as a type', 'src/graph/populate.ts', "member.constructed === true ? 'value' : 'type'", "'type'"],
  ['M23 the walk rows (current) are not recorded', 'src/graph/populate.ts', "  reads?.set(current.id, current.file_id);\n", ''],
  ['M24 the last row is not recorded', 'src/graph/populate.ts', "  if (current === undefined) return null;\n  reads.set(current.id, current.file_id);\n  const method", "  if (current === undefined) return null;\n  const method"],
  ['M25 the chain rows are not recorded in the loop', 'src/graph/populate.ts', "    if (current === undefined) return null;\n    reads.set(current.id, current.file_id);\n", "    if (current === undefined) return null;\n"],
  ['M26 clearOutgoingEdges keeps member_types', 'src/graph/populate.ts', "    .deleteFrom('member_types')\n    .where('owner_id', 'in', (qb) => qb.selectFrom('symbols').select('id').where('file_id', '=', file.id))", "    .deleteFrom('member_types')\n    .where('owner_id', 'in', (qb) => qb.selectFrom('symbols').select('id').where('file_id', '=', -1))"],
  ['M27 no `this.f.m()` fallback', 'src/ast/extractors/typescript.ts', "return field === undefined ? direct : resolveCallSite(", "return field === undefined || true ? direct : resolveCallSite("],
  ['M28 unwrapValue does not read `x!`', 'src/ast/extractors/typescript.ts', "t === 'parenthesized_expression' || t === 'non_null_expression' ? node.namedChildren[0]", "t === 'parenthesized_expression' ? node.namedChildren[0]"],
  ['M29 the method is looked for on the static side when the root is', 'src/graph/populate.ts', "const method = methodProbe(db, edge.toName.slice(dot), 'instance');", "const method = methodProbe(db, edge.toName.slice(dot), rootSide);"],
  ['M30 an awaited type is read without an await', 'src/graph/populate.ts', '(only.awaited === 0 || step.awaited === true)', 'true'],
  ['M31 member types compared by owner only (type text dropped)', 'src/graph/importer-repair.ts', '\\n${row.typePath}\\n${row.typeName}\\n\\n`', '\\n\\n`'],
  ['M32 the probe asks the row only for a field, not a method of the name', 'src/graph/populate.ts', "(await declaresField(db, row.file_id, row.name, side, step.member)) ||\n      (await resolveSameFileScoped(db, row.file_id, `${row.name}.${step.member}`, side)) !== null;", "(await declaresField(db, row.file_id, row.name, side, step.member));"],
];
const wide = process.argv[2] === 'wide';
const only = process.argv[3];
for (const [name, file, from, to] of M) {
  if (only && !name.startsWith(only)) continue;
  const path = `${wt}/${file}`;
  const original = readFileSync(path, 'utf8');
  if (!original.includes(from)) { console.log(`NOT APPLIED ${name} (text not found)`); continue; }
  writeFileSync(path, original.replace(from, to));
  try {
    const args = wide ? ['run', 'src/indexer', 'src/graph', 'src/ast', '--poolOptions.threads.maxThreads=3'] : ['run', 'src/indexer/__tests__/member-chain-edges.test.ts'];
    const r = spawnSync(`${wt}/node_modules/.bin/vitest`, args, { cwd: wt, encoding: 'utf8', env: { ...process.env, TMPDIR: `${S}/tmpdir`, NO_COLOR: '1' } });
    const out = r.stdout + r.stderr;
    const failed = [...out.matchAll(/^\s*(?:×|FAIL)\s+(.*)$/gm)].map((m) => m[1].trim());
    const summary = /Tests\s+(.*)/.exec(out)?.[1] ?? out.slice(-200);
    console.log(`${r.status === 0 ? 'SURVIVED' : 'killed  '} ${name}  [${summary.trim()}]${r.status === 0 ? '' : '\n      ' + [...new Set(failed)].slice(0, 4).join('\n      ')}`);
  } finally { writeFileSync(path, original); }
}
