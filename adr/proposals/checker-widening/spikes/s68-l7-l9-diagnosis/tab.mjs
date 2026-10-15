#!/usr/bin/env node
// s68: print top-N tables of a jsonl by a key expression.  node tab.mjs <jsonl> <filter-js> <key-js> [N]
import fs from 'node:fs';
const rs = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const flt = new Function('o', 'return ' + process.argv[3]); const key = new Function('o', 'return ' + process.argv[4]);
const N = Number(process.argv[5] ?? 20); const m = new Map(); let t = 0;
for (const o of rs) if (flt(o)) { t++; const k = String(key(o)); m.set(k, (m.get(k) ?? 0) + 1); }
console.log(`total ${t}`); for (const [k, v] of [...m].sort((a, b) => b[1] - a[1]).slice(0, N)) console.log(String(v).padStart(6), k);
