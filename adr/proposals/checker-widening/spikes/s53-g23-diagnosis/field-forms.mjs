#!/usr/bin/env node
// Spike s53: for chain pairs that start at `this` with one step, read the field's declaration text in the caller's
// file and classify its form. Heuristic text match (first declaration of the name in the file), counts are of
// pairs whose declaration was found AND matched a form; the rest are listed as 'not found'.
//   node field-forms.mjs <g23.jsonl> <chain.jsonl> <vscode-root>
import fs from 'node:fs';
const L = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const g = new Map(L(process.argv[2]).map((r) => [r.pair, r]));
const chain = L(process.argv[3]); const R = process.argv[4];
const cnt = {}; const ex = {};
for (const x of chain.filter((c) => c.res === 'this_method' && !c.hasFirst && c.steps.length === 1 && c.steps[0].called !== true)) {
  const r = g.get(x.pair); const f = r.at.slice(0, r.at.lastIndexOf(':'));
  const src = fs.readFileSync(`${R}/${f}`, 'utf8').split('\n');
  const m = x.steps[0].member.replace('#', '\\#');
  const re = new RegExp(`^\\s*(?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:(?:private|protected|public|readonly|static|declare|override)\\s+)*${m}\\s*[?!]?\\s*(:|=)(.*)$`);
  const reParam = new RegExp(`(?:private|protected|public)\\s+(?:readonly\\s+)?${m}\\s*[?]?\\s*:\\s*([^,)=]*)`);
  let form = 'declaration not found'; let line = '';
  for (const l of src) {
    const a = re.exec(l); const b = reParam.exec(l);
    if (a) { line = l.trim(); const rest = a[2].trim();
      if (a[1] === ':') form = /^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$.]*(<.*>)?\s*(=|;|$)/.test(rest) ? 'annotation is a qualified name ns.T' : /^[^=;|]*\|/.test(rest) ? 'annotation is a union' : 'annotation is a plain name/generic';
      else form = /^new\s/.test(rest) ? 'initialiser new X()' : /^[\w$.]+(<[^>]*>)?\(/.test(rest) ? 'initialiser is a call' : 'initialiser other';
      break; }
    if (b) { line = l.trim(); form = /^[A-Za-z_$][\w$]*\.[A-Za-z_$]/.test(b[1].trim()) ? 'ctor parameter property, qualified type ns.T' : 'ctor parameter property, plain type'; break; }
  }
  cnt[form] = (cnt[form] ?? 0) + 1; (ex[form] ??= []).push(`${f.split('/').pop()}: ${line.slice(0, 100)}`);
}
for (const [k, v] of Object.entries(cnt).sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(5), k, '\n        e.g.', ex[k].slice(0, 2).join('\n        e.g. '));
