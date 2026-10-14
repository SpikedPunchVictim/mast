// The pre-fix scan (git show HEAD:src/ast/extractors/markdown.ts, lines 82-99) re-typed: depth<=2 heading lines.
import { readFileSync } from 'node:fs';
const HEAD = /^(#{1,6})\s+(.*?)\s*#*\s*$/, FENCE = /^\s{0,3}(```|~~~)/;
for (const f of process.argv.slice(2)) { const out = []; let inF = false, mk = '';
  readFileSync(f, 'utf8').split('\n').forEach((l, i) => { const m = FENCE.exec(l);
    if (m) { if (!inF) { inF = true; mk = m[1]; } else if (m[1] === mk) inF = false; return; }
    if (inF) return; const h = HEAD.exec(l); if (h && h[1].length <= 2) out.push(`${i + 1}:${h[2].slice(0, 14)}`); });
  console.log(f.split('/').slice(-2).join('/'), out.length, out.join(' | ')); }
