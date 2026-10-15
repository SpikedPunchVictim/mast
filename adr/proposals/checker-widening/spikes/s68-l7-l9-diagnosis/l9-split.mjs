#!/usr/bin/env node
// s68: split the still-lacking G23 pairs (L9) by (1) the card's own agree/wrong lists (does the caller already have an edge
// of the same bare method name, and is it right or wrong), (2) whether the CURRENT extractor (dist/) writes a record for
// the callee's bare method name at the first site (X1: yes / X2: no / X3: elsewhere in the caller), (3) for X1 the shape of
// the chain the record carries, (4) for X2 the receiver form from s52's root field (s53's E-rules).
//   node l9-split.mjs <g23.jsonl> <card json> <vscode root> <mast repo root (dist/)> <out.jsonl>
import fs from 'node:fs';
import path from 'node:path';
const [, , g23Path, cardPath, root, repo, outPath] = process.argv;
const { parseSource } = await import(path.join(repo, 'dist/ast/parser.js'));
const { extractEdges } = await import(path.join(repo, 'dist/ast/extractors/typescript.js'));
const recs = fs.readFileSync(g23Path, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const it = JSON.parse(fs.readFileSync(cardPath, 'utf8')).items['edge: POTENTIAL_CALL'];
const nameOfKey = (k) => k.replace(/@\d+$/, '').slice(k.indexOf(':') + 1);
const bare = (n) => n.slice(n.lastIndexOf('.') + 1);
const byCaller = (list) => { const m = new Map(); for (const p of list) { const [c, t] = p.split(' > '); (m.get(c) ?? m.set(c, new Set()).get(c)).add(bare(nameOfKey(t))); } return m; };
const agree = byCaller(it.agree), wrong = byCaller(it.wrong);
const cache = new Map();
const edgesOf = (file) => { if (!cache.has(file)) { const src = fs.readFileSync(path.join(root, file), 'utf8'); cache.set(file, extractEdges(parseSource(src, path.extname(file)), file, src).filter((e) => e.edgeType === 'POTENTIAL_CALL')); } return cache.get(file); };
const out = [];
for (const r of recs) {
  const [ck, tk] = r.pair.split(' > '); const file = ck.slice(0, ck.indexOf(':')); const m = bare(nameOfKey(tk));
  const line = Number(r.at.slice(r.at.lastIndexOf(':') + 1));
  const o = { pair: r.pair, at: r.at, root: r.root, detail: r.detail, shape: r.card_shape.replace('call written as ', ''), callee: nameOfKey(tk), text: r.text };
  o.cardSame = wrong.get(ck)?.has(m) ? 'caller has a WRONG edge of this bare name' : agree.get(ck)?.has(m) ? 'caller has an AGREE edge of this bare name' : 'none';
  const es = edgesOf(file).filter((e) => e.fromName === nameOfKey(ck));
  const named = es.filter((e) => bare(e.toName) === m);
  const at = named.filter((e) => e.callLine >= line && e.callLine <= line + 3);
  if (named.length === 0) o.x = 'X2'; else if (at.length === 0) o.x = 'X3'; else o.x = 'X1';
  if (at.length) { const e = at[0]; o.rec = `${e.toName} [${e.resolution}]`; o.res = e.resolution; o.through = e.through ?? null; o.steps = e.through?.length ?? 0; o.firstCalled = e.through?.[0]?.called ?? null; o.anyCalled = !!e.through?.some((s) => s.called); o.awaited = !!e.through?.some((s) => s.awaited); o.start = e.toName.slice(0, e.toName.indexOf('.')); o.exactName = e.toName === nameOfKey(tk); }
  out.push(o);
}
fs.writeFileSync(outPath, out.map((o) => JSON.stringify(o)).join('\n') + '\n');
console.log('records', out.length);
