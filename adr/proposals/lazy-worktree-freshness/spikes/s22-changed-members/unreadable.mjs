// usage: unreadable.mjs <mast> <repo> [file] : files whose tree has an error, by what is wrong
import { createRequire } from 'node:module'; import { readFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; import { join } from 'node:path';
const r = createRequire(join(process.argv[2], 'package.json')); const P = r('tree-sitter'); const L = r('tree-sitter-typescript');
const root = process.argv[3]; const show = process.argv[4]; const files = execFileSync('git', ['-C', root, 'ls-files', '*.ts', '*.tsx', ...(show ? [show] : [])], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter((f) => f && (!show || f === show) && !f.endsWith('.d.ts'));
const p = new P(); const kinds = new Map(); let bad = 0, onlyMissing = 0, onlyBang = 0, withTop = 0;
for (const f of files) { let src; try { src = readFileSync(join(root, f), 'utf8'); } catch { continue; } p.setLanguage(f.endsWith('x') ? L.tsx : L.typescript);
  let t; try { t = p.parse(src, undefined, { bufferSize: Math.max(32768, src.length * 4) }); } catch { continue; } if (!t.rootNode.hasError) continue; bad++;
  const seen = new Set(); const walk = (n) => { if (!n.hasError && !n.isMissing) return; if (n.type === 'ERROR') { seen.add('ERROR'); if (show) console.log(n.startPosition.row + 1, 'ERROR', JSON.stringify(n.text.slice(0, 90))); } if (n.isMissing) { seen.add('missing ' + n.type); if (show) console.log(n.startPosition.row + 1, 'missing', n.type, JSON.stringify(src.split('\n')[n.startPosition.row].slice(0, 160))); } for (const c of n.children) walk(c); }; walk(t.rootNode);
  const k = [...seen].sort().join(' + '); kinds.set(k, (kinds.get(k) ?? 0) + 1); if (![...seen].includes('ERROR')) onlyMissing++; if (k === 'missing !') onlyBang++;
  if (/\btest|fixture/i.test(f) === false) withTop++; }
console.log(root.split('/').at(-1), 'files', files.length, 'with an error', bad, 'outside tests', withTop, [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 8));
