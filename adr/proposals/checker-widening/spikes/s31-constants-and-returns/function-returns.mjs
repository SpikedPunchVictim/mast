// Counts the lacking pairs whose receiver is a call of a function that declares its return type.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const rows = gunzipSync(readFileSync(process.argv[2])).toString().trim().split('\n').map((l) => JSON.parse(l));
const m = new Map();
for (const r of rows) {
  if (!/call of a function.*DECLARED return type/.test(r.detail) && !(r.root.startsWith('a()') && r.verdict === 'declared')) continue;
  const what = r.root.startsWith('a()') ? r.root : `${r.root} ${r.detail.replace(/ \((same|other)[^)]*\)/, '')}`;
  const k = `${r.card_shape.replace('call written as ', '').replace(/, .*/, '')} | ${r.verdict} | ${what}`;
  m.set(k, (m.get(k) ?? 0) + 1);
}
let declared = 0;
for (const [k, n] of [...m].sort((a, b) => b[1] - a[1])) { console.log(String(n).padStart(5), k); if (k.includes('| declared |')) declared += n; }
console.log(`verdict "declared", total ${declared}`);
