#!/usr/bin/env node
// s68: print source context for every k-th record of a class prefix.
//   node sample-sites.mjs <jsonl> <vscode root> <filter-js on o> <count> [before] [after]
import fs from 'node:fs';
import path from 'node:path';
const [, , inPath, root, flt, count, b = '3', a = '3'] = process.argv;
const f = new Function('o', 'return ' + flt);
const rs = fs.readFileSync(inPath, 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter(f);
const step = Math.max(1, Math.floor(rs.length / Number(count)));
for (let i = 0, n = 0; i < rs.length && n < Number(count); i += step, n++) {
  const o = rs[i]; const at = o.at ?? o.pair; const file = at.slice(0, at.lastIndexOf(':')); const line = Number(at.slice(at.lastIndexOf(':') + 1));
  console.log(`\n### ${o.cls ?? o.cause ?? ''} | ${o.pair.split(' > ')[1].split(':').pop()}  <- ${file}:${line}`);
  const L = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
  for (let j = Math.max(1, line - Number(b)); j <= Math.min(L.length, line + Number(a)); j++) console.log(String(j).padStart(5) + (j === line ? ' > ' : '   ') + L[j - 1].slice(0, 150));
}
