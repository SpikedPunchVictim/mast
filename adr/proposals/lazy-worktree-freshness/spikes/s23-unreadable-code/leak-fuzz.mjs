// usage: leak-fuzz.mjs <built mast> <repo> <files> <breaks per file>
// Breaks one token inside a function or class body of a real file, and asks mast's extractor who makes each
// call. Wrong: a callee is called from the top level more often than before the break, and from a declaration less often.
import { readFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; import { join } from 'node:path';
const [mast, repo, wanted, breaks] = process.argv.slice(2);
const { parseSource } = await import(join(mast, 'dist/ast/parser.js')); const { extractEdges } = await import(join(mast, 'dist/ast/extractors/typescript.js'));
const { FILE_TOP_LEVEL } = await import(join(mast, 'dist/ast/types.js'));
let seed = Number(process.env.SEED ?? 7); const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >> 8) % n; };
const all = execFileSync('git', ['-C', repo, 'ls-files', '*.ts'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter((f) => f && !f.endsWith('.d.ts') && (process.env.TESTS || !/test|spec|e2e/.test(f)));
const callsOf = (tree, src, top) => { const out = new Map(); for (const e of extractEdges(tree, '/p/a.ts', src)) if (e.edgeType === 'POTENTIAL_CALL' && (e.fromName === FILE_TOP_LEVEL) === top) out.set(e.toName, (out.get(e.toName) ?? 0) + 1); return out; };
const n = { files: 0, tried: 0, unreadable: 0, givenCalls: 0, wrong: 0, wrongCalls: 0 }; const shown = [];
for (let i = 0; n.files < Number(wanted) && i < Number(wanted) * 30; i++) {
  const f = all[rand(all.length)]; const src = readFileSync(join(repo, f), 'utf8'); if (src.length > 40000) continue;
  const tree = parseSource(src, '.ts'); if (tree.hasError) continue; const tokens = [];
  const go = (x, inside) => { const now = inside || /^(statement_block|class_body)$/.test(x.type); if (x.children.length === 0 && inside && x.endIndex > x.startIndex) tokens.push([x.startIndex, x.endIndex]); x.children.forEach((c) => go(c, now)); }; go(tree.rootNode, false);
  if (tokens.length < 20) continue; n.files++; const before = callsOf(tree, src, true), within = callsOf(tree, src, false);
  for (let b = 0; b < Number(breaks); b++) { const [from, to] = tokens[rand(tokens.length)]; const cut = src.slice(0, from) + (b % 3 === 2 ? src.slice(from, to).repeat(2) : '') + src.slice(to); n.tried++;
    const broken = parseSource(cut, '.ts'); if (!broken.hasError) continue; n.unreadable++; const after = callsOf(broken, cut, true), left = callsOf(broken, cut, false); n.givenCalls += after.size > 0;
    const leaked = [...after].filter(([k, c]) => c > (before.get(k) ?? 0) && (left.get(k) ?? 0) < (within.get(k) ?? 0)); if (leaked.length === 0) continue;
    n.wrong++; n.wrongCalls += leaked.length; if (shown.length < 5) shown.push({ f: f.slice(-50), cut: src.slice(from, to).slice(0, 20), twice: b % 3 === 2, around: src.slice(Math.max(0, from - 60), to + 30), leaked: leaked.slice(0, 3).map(([k]) => k) }); } }
console.log(repo.split('/').at(-1), n, shown);
