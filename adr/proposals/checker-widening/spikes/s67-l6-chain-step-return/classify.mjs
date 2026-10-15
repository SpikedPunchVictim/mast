#!/usr/bin/env node
// Spike s67: classify the lacking URI.toString/URI.with pairs whose receiver chain (directly, or through a local const's initializer) holds a call.
//   node classify.mjs <sites.jsonl> > classify.out.txt
import fs from 'node:fs';
const rs = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const steps = (s) => [...(s.steps.filter((x) => x.call).map((x) => x.info).filter(Boolean)), ...(s.initCalls ?? [])];
const cause = (i) => {
  if (i.decl === 'none') return 'X0 callee not resolved by the compiler';
  if (['Parameter', 'PropertySignature', 'PropertyDeclaration'].includes(i.decl)) return 'F  function-typed property / parameter property called';
  if (i.decl === 'FunctionDeclaration' && i.gp === 'ModuleDeclaration') return 'N  function inside a namespace';
  if (i.decl === 'FunctionDeclaration' && /^(parse|generate)/.test(i.name) && i.parent === 'ModuleBlock') return 'N  function inside a namespace';
  if (['MethodDeclaration', 'FunctionDeclaration', 'MethodSignature'].includes(i.decl) && i.parent === 'ModuleBlock') return 'N  function inside a namespace';
  if (i.decl === 'MethodDeclaration' && (i.parent === 'ObjectLiteralExpression' || i.gp === 'NewExpression' || i.parent === 'ClassExpression')) return 'O  method of an object literal / anonymous class';
  if (['ImportSpecifier', 'VariableDeclaration'].includes(i.decl)) return 'V  imported or const-bound function (no declared type on the name)';
  if (i.decl === 'MethodSignature' && i.type && /^(T|T \|)/.test(i.type)) return 'G  generic interface method returning its type parameter';
  if (['MethodDeclaration', 'FunctionDeclaration', 'MethodSignature'].includes(i.decl) && i.type === null) return 'I  declared member, return type inferred';
  if (i.type && /\|/.test(i.type)) return 'U  declared return type is a union';
  if (i.type && /^Promise|Thenable/.test(i.type)) return 'P  declared return is a Promise';
  return 'D  declared member with a declared single return type (' + i.decl + ' in ' + i.parent + ': ' + i.type + ')';
};
const tally = new Map(); const rows = []; let n = 0;
for (const r of rs) {
  if (!r.nsites) continue;
  const s = r.sites[0]; const cs = steps(s); if (cs.length === 0) continue; n++;
  // the step nearest the root of the chain is the last one listed; report it, and every cause present
  const pre = s.declKeyword && s.declKeyword !== 'const' ? 'E1 receiver root is a let/var (a different, known cause)' : (s.rootDecl ?? '').startsWith('BindingElement') ? 'E9 receiver root is destructured' : null;
  const causes = pre ? [pre] : [...new Set(cs.map(cause))];
  const key = causes.join(' + ');
  tally.set(key, (tally.get(key) ?? 0) + 1);
  rows.push(`${r.pair.split(' > ')[0].replace(/^.*\/(?=[^/]+:)/, '')} (${s.line}) ${s.recv.slice(0, 50)} <= ${s.init ? s.init.slice(0, 60) : ''} :: ${cs.map((c) => c.name + '[' + c.decl + (c.type ? ': ' + c.type : ': inferred') + ']').join(' / ')}`);
}
console.log('pairs whose first site has a call in the receiver chain or its local initializer:', n);
for (const [k, v] of [...tally].sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(4), k);
console.log('\n' + rows.join('\n'));
