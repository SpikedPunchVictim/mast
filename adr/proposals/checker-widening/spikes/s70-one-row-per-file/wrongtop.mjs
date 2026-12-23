import { gunzipSync } from 'node:zlib'; import { readFileSync } from 'node:fs';
const c = JSON.parse(gunzipSync(readFileSync(process.argv[2])));
const find = (o, path = '') => { if (Array.isArray(o)) { if (o.some((x) => JSON.stringify(x).includes('<top level> > '))) console.log('LIST', path, o.length); return; } if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) find(v, `${path}/${k}`); };
find(c);
const strings = (o) => Array.isArray(o) ? o.map((x) => typeof x === 'string' ? x : JSON.stringify(x)) : Object.keys(o ?? {});
const walk = (o) => { if (!o || typeof o !== 'object') return []; return Object.entries(o).flatMap(([k, v]) => k === 'wrong' ? strings(v) : walk(v)); };
const w = [...new Set(walk(c).filter((x) => x.includes('<top level> > ')))]; const by = {};
for (const x of w) { const f = x.split(':<top level>')[0]; by[f] = (by[f] ?? 0) + 1; }
console.log('wrong top level', w.length, by); console.log(w.filter((x) => !x.includes('test-checker.ts')).slice(0, 20));
