import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const [file, ...details] = process.argv.slice(2);
const raw = readFileSync(file);
const text = file.endsWith('.gz') ? gunzipSync(raw).toString() : raw.toString();
const rows = text.trim().split('\n').map((l) => JSON.parse(l));
for (const detail of details) {
  const sel = rows.filter((r) => r.card_shape.startsWith('call written as ident.m()') && r.root.includes(detail));
  console.log(`== ident.m(), root has "${detail}": ${sel.length} pairs`);
  const by = (f) => { const m = new Map(); for (const r of sel) { const k = f(r); m.set(k, (m.get(k) ?? 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]); };
  console.log(' by verdict'); for (const [k, n] of by((r) => r.verdict)) console.log(`  ${String(n).padStart(5)}  ${k}`);
  console.log(' by detail'); for (const [k, n] of by((r) => `${r.verdict} | ${r.detail.replace(/, (same package|other workspace package|same file)$/, '')}`).slice(0, 25)) console.log(`  ${String(n).padStart(5)}  ${k}`);
  console.log(' by receiver name . method > callee (declared only), top 40');
  const d = sel.filter((r) => r.verdict === 'declared');
  const m = new Map(); for (const r of d) { const recv = r.text.split('.')[0].trim(); const k = `${recv}  >  ${r.pair.split(' > ')[1]}`; m.set(k, (m.get(k) ?? 0) + 1); }
  const sorted = [...m].sort((a, b) => b[1] - a[1]);
  for (const [k, n] of sorted.slice(0, 40)) console.log(`  ${String(n).padStart(5)}  ${k}`);
  console.log(`  (${sorted.length} distinct receiver/callee, ${new Set(d.map((r) => r.text.split('.')[0].trim())).size} distinct receiver names)`);
}
