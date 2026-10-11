// usage: node table.mjs <mast dump> <tsc out> <file filter>
import { readFileSync } from 'node:fs';
const [dump, tscOut, filter] = process.argv.slice(2);
const mast = new Map(); const tsc = new Map();
let section = '';
for (const line of readFileSync(dump, 'utf8').split('\n')) {
  if (line.startsWith('## ')) { section = line; continue; }
  if (section !== '## edges' || !line.includes('POTENTIAL_CALL')) continue;
  const [at, to, how] = line.split('\t');
  mast.set(at, [...(mast.get(at) ?? []), `${to.replace('src/', '')}[${how.split(' ')[1]}]`]);
}
for (const line of readFileSync(tscOut, 'utf8').split('\n')) {
  if (!line) continue;
  const [at, to, call] = line.split('\t');
  tsc.set(at, [...(tsc.get(at) ?? []), `${to.replace('src/', '')} <${call}>`]);
}
const keys = [...new Set([...mast.keys(), ...tsc.keys()])].filter((k) => k.startsWith(filter)).sort((a, b) => Number(a.split(':')[1]) - Number(b.split(':')[1]));
for (const k of keys) console.log(`${k}\n   mast: ${(mast.get(k) ?? ['-']).join(' , ')}\n   tsc:  ${(tsc.get(k) ?? ['-']).join(' , ')}`);
