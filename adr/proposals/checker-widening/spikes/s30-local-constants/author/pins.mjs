// usage: node pins.mjs <copy of the repo>  -- one mutation at a time, the local-binding test file, restore
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const wt = process.argv[2];
const X = 'src/ast/extractors/typescript.ts';
const SAME = "return atA.scope.startIndex === atB.scope.startIndex && atA.scope.endIndex === atB.scope.endIndex;";
const READ = "const readAsValue = isConst && declarator.childForFieldName('type') === null && !isTypedByAComment(node) && (value === null || !isTypedByAComment(value));";
const M = [
  ['M00 control', "const MAX_LOCAL_SOURCES = 4;", "const MAX_LOCAL_SOURCES = 4;"],
  ['M02 annotated const read as its value', READ, READ.replace("declarator.childForFieldName('type') === null", "true")],
  ['M07 no depth guard', "  if (depth >= MAX_LOCAL_SOURCES) return null;\n", ""],
  ['M08 depth 4 -> 2', "const MAX_LOCAL_SOURCES = 4;", "const MAX_LOCAL_SOURCES = 2;"],
  ['M08b depth 4 -> 40', "const MAX_LOCAL_SOURCES = 4;", "const MAX_LOCAL_SOURCES = 40;"],
  ['M16b scope end only', SAME, "return atA.scope.endIndex === atB.scope.endIndex;"],
  ['M17b two declared always same', SAME, "return true;"],
  ['M20 value not unwrapped', "const value = unwrapValue(source.value);", "const value = source.value;"],
  ['M31 paramSources over a local that hides it', "  if (declared !== null && !declared.isNestedParam) {\n    if (receiver !== root) return null;", "  if (declared !== null && !declared.isNestedParam && !names.paramSources.has(root)) {\n    if (receiver !== root) return null;"],
  ['M32 paramSources before nested parameters', "  if (site.nestedParams.has(root)) {\n    const type = site.nestedParams.get(root) ?? null;", "  if (site.nestedParams.has(root) && !names.paramSources.has(root)) {\n    const type = site.nestedParams.get(root) ?? null;"],
  ['M33 nested pattern keeps no outer path', "else if (t === 'object_pattern') for (const child of nodeNamedChildren(node)) visit(child, path);", "else if (t === 'object_pattern') for (const child of nodeNamedChildren(node)) visit(child, []);"],
  ['F1a @type on the declaration not looked at', READ, READ.replace(" && !isTypedByAComment(node)", "")],
  ['F1b @type cast of the value not looked at', READ, READ.replace(" && (value === null || !isTypedByAComment(value))", "")],
  ['F2a awaited receiver read through a constant', "return declared.from === undefined || isOnAnAwaited(site.call) ? null", "return declared.from === undefined ? null"],
  ['F2b awaited receiver read through a destructured parameter', "    if (isOnAnAwaited(site.call)) return null;\n", ""],
  ['F3 intersection-annotated parameter read', " || nodeType(written) === 'intersection_type') continue;", ") continue;"],
];
const original = readFileSync(`${wt}/${X}`, 'utf8');
for (const [name, from, to] of M) {
  if (original.split(from).length !== 2) { console.log(`${name}: NOT APPLIED (${original.split(from).length - 1} matches)`); continue; }
  writeFileSync(`${wt}/${X}`, original.replace(from, to));
  const run = spawnSync('pnpm', ['vitest', 'run', 'src/indexer/__tests__/local-binding-chain-edges.test.ts'], { cwd: wt, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  const tests = /Tests\s+(.*)/.exec(run.stdout + run.stderr)?.[1] ?? 'no test line';
  console.log(`${name}: ${run.status === 0 ? 'SURVIVES' : 'killed'} (${tests.trim()})`);
}
writeFileSync(`${wt}/${X}`, original);
