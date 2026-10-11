// usage: node newedges.mjs <new dump> <base dump> <tsc out> <projDir> [--all]
// Every POTENTIAL_CALL edge in one dump and not the other, with the compiler's targets on that line.
import { readFileSync } from 'node:fs';
const [nd, bd, tscOut, proj, flag] = process.argv.slice(2);
const edges = (f) => { const s = new Set(); let sec = ''; for (const l of readFileSync(f, 'utf8').split('\n')) { if (l.startsWith('## ')) { sec = l; continue; } if (sec === '## edges' && l.includes('POTENTIAL_CALL')) s.add(l); } return s; };
const N = edges(nd), B = edges(bd);
const tsc = new Map();
for (const l of readFileSync(tscOut, 'utf8').split('\n')) { if (!l) continue; const [at, to] = l.split('\t'); tsc.set(at, [...(tsc.get(at) ?? []), to]); }
const src = (at) => { const [f, l] = at.split(':'); try { return readFileSync(`${proj}/${f}`, 'utf8').split('\n')[Number(l) - 1].trim().slice(0, 230); } catch { return ''; } };
const norm = (t) => t.replace(/\?(sym|union)$/, '').replace(/@\d+$/, '').replace(/\.constructor$/, '');
let added = 0, agree = 0, lost = 0;
for (const l of [...N].sort()) { if (B.has(l)) continue; added++; const [at, to, how] = l.split('\t'); const want = (tsc.get(at) ?? []).map(norm); const ok = want.includes(norm(to)); if (ok) agree++; if (!ok || flag === '--all') console.log(`${ok ? 'ok   ' : 'WRONG'} ${at}\t${to}\t[${how}]\n      tsc: ${(tsc.get(at) ?? []).join(' , ')}\n      src: ${src(at)}`); }
for (const l of [...B].sort()) { if (N.has(l)) continue; lost++; const [at, to, how] = l.split('\t'); console.log(`LOST  ${at}\t${to}\t[${how}]\n      tsc: ${(tsc.get(at) ?? []).join(' , ')}\n      src: ${src(at)}`); }
console.log(`added ${added}, compiler agrees ${agree}, lost ${lost}`);
