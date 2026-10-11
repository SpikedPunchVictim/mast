// Applies one mutation at a time to the working tree, runs the chain test file, restores the file.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const M = [
  ['M04', 'src/indexer/edge-repair.ts', "  await queue(await readersOfChangedMemberTypes([...memo.memberTypePaths], new Set([...reExporterPaths, ...writtenPaths])));\n", ''],
  ['M11', 'src/graph/populate.ts', '::${String(memberSideOf(e))}::${chainKey(e)}`', '::${String(memberSideOf(e))}`'],
  ['M12', 'src/graph/populate.ts', "    side = 'instance';\n", ''],
  ['M20', 'src/graph/populate.ts', 'row !== undefined && TYPE_KINDS_WITH_MEMBERS.includes(row.kind) ? placed : null', 'row !== undefined ? placed : null'],
  ['M26', 'src/graph/populate.ts', "    .deleteFrom('member_types')\n    .where('owner_id', 'in', (qb) => qb.selectFrom('symbols').select('id').where('file_id', '=', file.id))", "    .deleteFrom('member_types')\n    .where('owner_id', 'in', (qb) => qb.selectFrom('symbols').select('id').where('file_id', '=', -1))"],
  ['M31', 'src/graph/importer-repair.ts', '\\n${row.typePath}\\n${row.typeName}\\n\\n`', '\\n\\n`'],
  ['M32', 'src/graph/populate.ts', "(await declaresField(db, row.file_id, row.name, side, step.member)) ||\n      (await resolveSameFileScoped(db, row.file_id, `${row.name}.${step.member}`, side)) !== null;", "(await declaresField(db, row.file_id, row.name, side, step.member));"],
];
for (const [name, file, from, to] of M) {
  const original = readFileSync(file, 'utf8');
  if (original.split(from).length !== 2) { console.log(name, 'NOT APPLIED: the text is there', original.split(from).length - 1, 'times'); continue; }
  try {
    writeFileSync(file, original.replace(from, to));
    const run = spawnSync('pnpm', ['vitest', 'run', 'src/indexer/__tests__/member-chain-edges.test.ts'], { encoding: 'utf8' });
    const failed = [...(run.stdout + run.stderr).matchAll(/FAIL .*? > .*? > (.*)/g)].map((m) => m[1].replace(/\x1b\[[0-9;]*m/g, ''));
    console.log(name, run.status === 0 ? 'SURVIVES' : `killed by: ${[...new Set(failed)].join(' | ')}`);
  } finally { writeFileSync(file, original); }
}
