// Groups the pairs the classifier marks "plus a generic step" by the call the step is read off.
//   node generic-callees.mjs <pairs.jsonl> <corpus root>
// The call is found in the text: in the call itself for `expr.m()`, in the initializer of the
// constant or the field for `ident.m()` and `this.field.m()`. Where the text has none, "not found".
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const [pairsPath, root] = process.argv.slice(2);
const records = readFileSync(pairsPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.verdict.includes('generic step'));
const files = new Map();
const linesOf = (p) => { if (!files.has(p)) files.set(p, readFileSync(join(root, p), 'utf8').split('\n')); return files.get(p); };
const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const print = (title, map) => { console.log(`\n${title}`); for (const [k, n] of [...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) console.log(`${String(n).padStart(7)}  ${k}`); };
// The callee of the first call that has a type argument or an argument starting with a capital.
const GENERIC_CALL = /((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*)\s*(<[^()]*>)?\(\s*([A-Za-z_$][\w$.]*)?/g;
const calleeIn = (text) => {
  for (const m of text.matchAll(GENERIC_CALL)) {
    if (m[2] !== undefined) return `${m[1]}<X>()`;
    if (m[3] !== undefined && /^[A-Z]/.test(m[3].split('.').pop())) return `${m[1]}(X)`;
  }
  return null;
};
const byForm = new Map(); const byFlag = new Map(); const byCallee = new Map(); const byRoot = new Map(); const notFound = [];
for (const r of records) {
  const form = r.card_shape.replace(/^call written as /, '').replace(/, .*/, '');
  count(byForm, form);
  for (const f of r.flags) count(byFlag, f);
  count(byRoot, `${form} | ${r.root} | ${r.detail}`);
  const [path, lineText] = [r.at.slice(0, r.at.lastIndexOf(':')), Number(r.at.slice(r.at.lastIndexOf(':') + 1))];
  const lines = linesOf(path);
  let callee = null;
  if (form === 'expr.m()') callee = calleeIn(r.text);
  else {
    const name = form === 'ident.m()' ? r.text.split(/[.?!(]/, 1)[0] : (r.text.match(/^this\.([\w$]+)/)?.[1] ?? '');
    const decl = form === 'ident.m()' ? new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\b[^=]*=(.*)`) : new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b\\s*(?::[^=]*)?=(?!=)(.*)`);
    for (let i = lineText - 1; i >= 0 && callee === null; i--) {
      const m = lines[i].match(decl);
      if (m !== null) { callee = calleeIn(m[1] + (lines[i + 1] ?? '')) ?? 'declaration found, no such call in it'; }
    }
  }
  if (callee === null) { callee = 'not found'; notFound.push(`${r.at}  ${r.text.slice(0, 80)}  [${r.root}]`); }
  count(byCallee, `${form} | ${callee}`);
}
console.log(`${records.length} pairs marked "plus a generic step"`);
print('by how the call is written', byForm);
print('by the classifier\'s flag', byFlag);
print('by what the receiver is', byRoot);
print('by the call the step is read off (callee as written)', byCallee);
print('not found, first 40', new Map(notFound.slice(0, 40).map((l) => [l, 1])));
