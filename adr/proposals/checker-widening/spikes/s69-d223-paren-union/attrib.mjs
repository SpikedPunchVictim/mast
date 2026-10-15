// usage: attrib.mjs <d223 card> <s64 card (L3)> <s65l4 card (L4)>
import { readFileSync } from 'node:fs';
const k = 'edge: POTENTIAL_CALL';
const load = (p) => JSON.parse(readFileSync(p, 'utf8')).items[k];
const [a, l3, l4] = process.argv.slice(2).map(load);
const prior = new Set([...l3.agree, ...l4.agree]);
const only = a.agree.filter((p) => !prior.has(p));
const priorWrong = new Set([...l3.wrong, ...l4.wrong]);
const wrongNew = a.wrong.filter((p) => !priorWrong.has(p));
console.log(`agree in D223 card: ${a.agree.length}; in neither L3 nor L4 card: ${only.length}; wrong: ${a.wrong.length}, new vs both: ${wrongNew.length}`);
const byCallee = new Map();
for (const p of only) { const c = p.split(' > ')[1].split(':').pop(); byCallee.set(c, (byCallee.get(c) ?? 0) + 1); }
console.log([...byCallee].sort((x, y) => y[1] - x[1]).slice(0, 15).map(([c, n]) => `${n}\t${c}`).join('\n'));
const nowAgree = new Set(a.agree);
const lost = l3.agree.filter((p) => !nowAgree.has(p));
console.log(`L3-card agree pairs not agreeing now: ${lost.length}`); console.log(lost.slice(0, 5).join('\n'));
