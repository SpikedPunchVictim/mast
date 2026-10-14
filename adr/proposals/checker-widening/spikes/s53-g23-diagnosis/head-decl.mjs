#!/usr/bin/env node
// Spike s53: split the extractor-side residue (cause E10, receiver written a.b / a.b.b / a.b()) by the declaration of
// the receiver's head identifier, found by a text scan upwards from the first call site (<=150 lines, same file).
// Heuristic: first declaration-looking line wins; 'declaration not found' covers imports, params, outer scopes.
//   node head-decl.mjs <g23.jsonl> <cls.jsonl> <vscode-root> [cause-prefix]
import fs from 'node:fs';
const L = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const g = L(process.argv[2]); const cls = L(process.argv[3]); const R = process.argv[4]; const only = process.argv[5] ?? 'E10';
const cnt = {}; const ex = {};
g.forEach((r, i) => {
  if (!cls[i].cause.startsWith(only)) return;
  const f = r.at.slice(0, r.at.lastIndexOf(':')); const ln = Number(r.at.slice(r.at.lastIndexOf(':') + 1));
  const head = (r.text.match(/^[\s(!]*([A-Za-z_$][\w$]*)/) ?? [])[1];
  const src = fs.readFileSync(`${R}/${f}`, 'utf8').split('\n');
  let form = 'head not found in 150 lines above'; let line = '';
  if (head !== undefined) {
    if (head === 'this') form = 'head is this';
    for (let k = ln - 1; k >= Math.max(0, ln - 150) && head !== 'this'; k--) {
      const l = src[k]; const d = new RegExp(`\\b(const|let|var)\\s+${head}\\b\\s*(:[^=]*)?=?(.*)$`).exec(l);
      if (d) { line = l.trim(); const kw = d[1]; const ann = d[2] !== undefined; const rhs = (d[3] ?? '').trim();
        form = `${kw}${ann ? ' annotated' : ''}: ` + (kw !== 'const' ? 'let/var' : ann ? 'annotated const' : /^this\b/.test(rhs) ? 'const x = this' : /^\{/.test(rhs) ? 'object literal' : /\[[^\]]*\]\s*;?$/.test(rhs) ? 'element access' : /^await\b/.test(rhs) ? 'await ...' : /^new\s/.test(rhs) ? 'new X()' : /\bas\s/.test(rhs) ? 'cast' : /[\w$]\(/.test(rhs) ? 'call' : /^[\w$.]+;?$/.test(rhs) ? 'member / name' : 'other: ' + rhs.slice(0, 20));
        break; }
      if (new RegExp(`for\\s*\\((const|let|var)\\s+${head}\\b`).test(l)) { line = l.trim(); form = 'for-of/for-in var'; break; }
      if (new RegExp(`[(,]\\s*${head}\\s*[:?,)=]|^\\s*${head}\\s*[:?]`).test(l) && /function|=>|\(/.test(l)) { line = l.trim(); form = 'parameter (callback or function)'; break; }
    }
  }
  cnt[form] = (cnt[form] ?? 0) + 1; (ex[form] ??= []).push(`${f.split('/').pop()}:${ln} ${r.text.slice(0, 45)} <= ${line.slice(0, 70)}`);
});
for (const [k, v] of Object.entries(cnt).sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(5), k, '\n        e.g.', ex[k].slice(0, 2).join('\n        e.g. '));
