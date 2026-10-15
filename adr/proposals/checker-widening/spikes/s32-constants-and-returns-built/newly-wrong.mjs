// Lists the call pairs that are wrong on the new card and were not wrong on the old one.
import { readFileSync } from 'node:fs';
const [a, b] = process.argv.slice(2).map((p) => JSON.parse(readFileSync(p, 'utf8')));
const find = (card) => { const out = new Set(); const walk = (o, path) => { if (Array.isArray(o)) { if (/wrong/.test(path) && /POTENTIAL_CALL|call/i.test(path)) for (const k of o) if (typeof k === 'string') out.add(k); else if (k && typeof k === 'object' && typeof k.key === 'string') out.add(k.key); return; } if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${path}/${k}`); }; walk(card, ''); return out; };
const [wa, wb] = [find(a), find(b)];
for (const k of [...wb].filter((k) => !wa.has(k)).sort()) console.log(k);
console.error(`wrong before ${wa.size}, after ${wb.size}`);
