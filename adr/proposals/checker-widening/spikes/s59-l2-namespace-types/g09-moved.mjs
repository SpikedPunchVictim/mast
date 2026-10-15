// s59: how many of s52's G09 pairs moved between two scorecards. G09 is the group of s52's tally.mjs rules (first match
// wins) that the group-09 rule gets, so the rules are read from tally.mjs itself and not copied.
//   node g09-moved.mjs <tally.mjs> <why-lacking-pairs.jsonl.gz> <before-card.json> <after-card.json>
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
const [tallyPath, pairsPath, beforePath, afterPath] = process.argv.slice(2);
const rs = gunzipSync(fs.readFileSync(pairsPath)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const has = (r, s) => r.links.some((l) => l.includes(s));
const flag = (r, s) => r.flags.some((f) => f.startsWith(s));
void has; void flag;
const src = fs.readFileSync(tallyPath, 'utf8');
const body = src.slice(src.indexOf('const rules = ['), src.indexOf('];', src.indexOf('const rules = [')) + 2);
const rules = eval(`(() => { const callee = (r) => r.pair.split(' > ')[1]; const meth = (r) => callee(r).split(':').pop().split('.').pop(); ${body}; return rules; })()`);
const g09 = rs.filter((r) => { for (const [n, f] of rules) if (f(r)) return n.startsWith('G09 '); return false; });
const pairs = [...new Set(g09.map((r) => r.pair))];
console.log(`G09 records ${g09.length}, distinct pairs ${pairs.length}`);
const card = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).items['edge: POTENTIAL_CALL'];
const A = card(beforePath), B = card(afterPath);
const sets = new Map();
const S = (x, k) => { let m = sets.get(x); if (!m) sets.set(x, (m = {})); return (m[k] ??= new Set(x[k] ?? [])); };
const st = (x, p) => ['agree', 'wrong', 'lacks', 'extra', 'unjudged'].find((k) => S(x, k).has(p)) ?? 'absent';
const moved = {};
for (const p of pairs) { const k = `${st(A, p)} -> ${st(B, p)}`; moved[k] = (moved[k] ?? 0) + 1; }
console.log('G09 pairs, state in the before card -> state in the after card:', moved);
const callee = (p) => p.split(' > ')[1];
const still = {};
for (const p of pairs) if (st(B, p) === 'lacks') still[callee(p)] = (still[callee(p)] ?? 0) + 1;
console.log('G09 pairs still lacking, by callee (top 8):', Object.entries(still).sort((a, b) => b[1] - a[1]).slice(0, 8));
