// usage: node compare.mjs <mast dump> <tsc out> <projectDir> [--missed]
import { readFileSync } from 'node:fs';
const [dump, tscOut, proj, flag] = process.argv.slice(2);
const mast = new Map(); const tsc = new Map(); const text = new Map();
let section = '';
for (const line of readFileSync(dump, 'utf8').split('\n')) {
  if (line.startsWith('## ')) { section = line; continue; }
  if (section !== '## edges' || !line.includes('POTENTIAL_CALL')) continue;
  const [at, to, how] = line.split('\t');
  mast.set(at, [...(mast.get(at) ?? []), { to, how }]);
}
for (const line of readFileSync(tscOut, 'utf8').split('\n')) {
  if (!line) continue;
  const [at, to, call] = line.split('\t');
  tsc.set(at, [...(tsc.get(at) ?? []), to]);
  text.set(at, [...(text.get(at) ?? []), call]);
}
const src = (at) => { const [f, l] = at.split(':'); try { return readFileSync(`${proj}/${f}`, 'utf8').split('\n')[Number(l) - 1].trim().slice(0, 150); } catch { return ''; } };
const norm = (t) => t.replace(/\?(sym|union)$/, '').replace(/\.constructor@/, '@');
for (const [at, edges] of [...mast].sort()) {
  const want = new Set((tsc.get(at) ?? []).map(norm));
  // names only, a class's constructor as the class
  const wantNames = new Set([...want].map((w) => w.replace(/@\d+$/, '')));
  for (const e of edges) {
    const name = e.to.replace(/@\d+$/, '').replace(/\.constructor$/, '');
    if (![...wantNames].some((w) => w === name || w.replace(/\.constructor$/, '') === name || w.split(':')[0] === name.split(':')[0] && w.split(':')[1].endsWith('.' + name.split(':')[1]))) console.log(`MAST-ONLY ${at}\t${e.to}\t[${e.how}]\n   tsc: ${[...(tsc.get(at) ?? [])].join(' , ') || '(no call on this line)'}\n   src: ${src(at)}`);
  }
}
if (flag === '--missed') for (const [at, tos] of [...tsc].sort()) {
  const have = new Set((mast.get(at) ?? []).map((e) => e.to.replace(/@\d+$/, '')));
  for (const t of tos) { const n = norm(t).replace(/@\d+$/, ''); if (!n.startsWith('<') && ![...have].some((h) => n === h || n.endsWith('.' + h.split(':')[1]))) console.log(`TSC-ONLY ${at}\t${t}\n   src: ${src(at)}`); }
}
