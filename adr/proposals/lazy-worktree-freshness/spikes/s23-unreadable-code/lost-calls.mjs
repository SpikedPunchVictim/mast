// usage: lost-calls.mjs <mast> <repo>... : files with a parse error, how many have calls at top level, how many the narrower rule would read
import { createRequire } from 'node:module'; import { readFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; import { join } from 'node:path';
const r = createRequire(join(process.argv[2], 'package.json')); const P = r('tree-sitter'); const L = r('tree-sitter-typescript'); const p = new P();
const BODY = /function|method_definition|class_body|arrow/;
const braces = (n) => { let d = 0, low = 0; const go = (x) => { if (x.type === '{' || x.type === '${') d++; if (x.type === '}') { d--; low = Math.min(low, d); } x.children.forEach(go); }; go(n); return d !== 0 || low !== 0; };
for (const root of process.argv.slice(3)) {
  const files = execFileSync('git', ['-C', root, 'ls-files', '*.ts', '*.tsx'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter((f) => f && !f.endsWith('.d.ts'));
  let bad = 0, withCalls = 0, lost = 0, regained = 0, regainedCalls = 0; const why = {}; const kept = [];
  for (const f of files) { let src; try { src = readFileSync(join(root, f), 'utf8'); } catch { continue; } p.setLanguage(f.endsWith('x') ? L.tsx : L.typescript);
    const t = p.parse(src, undefined, { bufferSize: Math.max(32768, src.length * 4) }); if (!t.rootNode.hasError) continue; bad++;
    let calls = 0; const count = (n) => { if (BODY.test(n.type)) return; if (n.type === 'call_expression' || n.type === 'new_expression') calls++; n.children.forEach(count); }; count(t.rootNode);
    let reason = null; for (const c of t.rootNode.children) if (c.type === 'ERROR') reason = 'error at top level';
    const walk = (n) => { if (reason || (!n.hasError && !n.isMissing)) return; if (n.isMissing && (n.type === '}' || n.type === '{')) reason = 'missing brace'; else if (n.type === 'ERROR' && braces(n)) reason = 'unbalanced brace in error'; n.children.forEach(walk); }; walk(t.rootNode);
    if (calls === 0) continue; withCalls++; lost += calls; if (reason) why[reason] = (why[reason] ?? 0) + 1; else { regained++; regainedCalls += calls; if (!/test|fixture/i.test(f)) kept.push(f); } }
  console.log(root.split('/').at(-1), { bad, withCalls, lost, regained, regainedCalls, why }, kept.slice(0, 6)); }
