// Each mutation of the stage 2 code, applied to a copy of the repo, must fail the two chain test files.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const W = process.argv[2];
const X = `${W}/src/ast/extractors/typescript.ts`, P = `${W}/src/graph/populate.ts`;
const muts = [
  ['X04 await operand not unwrapped', X, "      awaited = true;\n      node = unwrapValue(inner);", "      awaited = true;\n      node = inner;"],
  ['X09 overload key ignores static', X, "const key = `${String(isStatic)} ${spelled}`;", "const key = `${spelled}`;"],
  ['X10 no isTypeNameOfFile on Promise', X, "if (typeParameterAround(name, name.text) !== null || isTypeNameOfFile(name, name.text)) return null;\n  const [only, ...others]", "if (typeParameterAround(name, name.text) !== null) return null;\n  const [only, ...others]"],
  ['X24 overloads agree whatever awaited says', X, " && each.type.awaited === type.awaited)", ")"],
  ['P06 chainKey ignores called', P, "${step.called === true ? '()' : ''}", ""],
  ['A1 quirk await always on the step', X, "if (closing !== null && closing !== node.parent) return null;\n        awaited = closing !== null;", "awaited = true;"],
  ['A1b quirk await on a later step read', X, "if (closing !== null && closing !== node.parent) return null;", ""],
  ['A2 other bodies not looked for', X, "if (hasAMethodNobodyCanName || !isDeclaredOnce(bodyNode, ownerName)) return;", "if (hasAMethodNobodyCanName) return;"],
  ['A2b computed method name ignored', X, "if (hasAMethodNobodyCanName || !isDeclaredOnce(bodyNode, ownerName)) return;", "if (!isDeclaredOnce(bodyNode, ownerName)) return;"],
  ['A2c grouped by the text of the name', X, "const key = `${String(isStatic)} ${spelled}`;", "const key = `${String(isStatic)} ${name.text}`;"],
  ['A3 quoted method not listed', X, "} else if (isUnderAnotherSpelling(member)) {", "} else if (false) {"],
  ['A4 intersection passes over', X, "      if (!readsConstraint) return null;\n", ""],
  ['A5 no then check', P, "if (step.awaited === true && current !== undefined && typed !== 'stop' && typed !== null) {", "if (false) {"],
  ['SELF moves to the owner', P, "return only.is_self === 1 ? SELF : only.type_id;", "return only.type_id;"],
  ['awaited not required', P, "(only.awaited === 1 && step.awaited !== true)", "false"],
];
for (const [name, file, from, to] of muts) {
  const src = readFileSync(file, 'utf8');
  if (src.split(from).length !== 2) { console.log(`NOT APPLIED  ${name}`); continue; }
  writeFileSync(file, src.replace(from, to));
  const r = spawnSync('pnpm', ['vitest', 'run', 'src/indexer/__tests__/member-call-chain-edges.test.ts', 'src/indexer/__tests__/member-chain-edges.test.ts'], { cwd: W, encoding: 'utf8' });
  writeFileSync(file, src);
  const failed = /(\d+) failed/.exec(r.stdout)?.[1] ?? '0';
  console.log(`${r.status === 0 ? 'SURVIVES' : 'killed  '}  ${name}  (${failed} failed)`);
}
