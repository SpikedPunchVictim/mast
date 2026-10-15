#!/usr/bin/env node
// s68: for every k-th record matching a filter print the call line and the nearest preceding line declaring the receiver's root name.
//   node sample-decl.mjs <jsonl> <vscode root> <filter-js> <count>
import fs from 'node:fs'; import path from 'node:path';
const [, , inPath, root, flt, count] = process.argv; const f = new Function('o', 'return ' + flt);
const rs = fs.readFileSync(inPath, 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter(f);
const step = Math.max(1, Math.floor(rs.length / Number(count)));
for (let i = 0, n = 0; i < rs.length && n < Number(count); i += step, n++) {
  const o = rs[i]; const file = o.at.slice(0, o.at.lastIndexOf(':')); const line = Number(o.at.slice(o.at.lastIndexOf(':') + 1));
  const L = fs.readFileSync(path.join(root, file), 'utf8').split('\n'); const text = o.text; const head = /^[\w$]+/.exec(text.replace(/^[(!]+/, ''))?.[0];
  console.log(`\n### ${o.cause ?? ''} | ${o.callee} <- ${file}:${line}\n  call  ${line}: ${L[line - 1].trim().slice(0, 150)}`);
  if (head) for (let j = line - 1; j >= Math.max(0, line - 120); j--) if (new RegExp(`(const|let|var|\\(|,|\\{)\\s*\\[?\\{?\\s*${head}\\b\\s*[:=,)}\\]]|\\b${head}\\s*[:?]\\s*[\\w.<]+`).test(L[j]) && j !== line - 1) { console.log(`  decl  ${j + 1}: ${L[j].trim().slice(0, 150)}`); break; }
  console.log(`  root=${o.root} detail=${o.detail.slice(0, 70)}`);
}
