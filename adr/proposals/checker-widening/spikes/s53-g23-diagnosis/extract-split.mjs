#!/usr/bin/env node
// Spike s53: for each G23 pair, does the tree-sitter extractor (dist/, the code the index ran) emit a
// POTENTIAL_CALL record from that caller whose method is the callee's? If it does, the loss is at store time
// (name -> row resolution in insertEdges); if not, it is at extraction.
//   node extract-split.mjs <g23.jsonl> <vscode-root> <nm.jsonl> <out.jsonl>
import fs from 'node:fs';
import path from 'node:path';
const R = '$R/dist/ast/';
const { parseSource } = await import(R + 'parser.js');
const { extractEdges } = await import(R + 'extractors/typescript.js');
const [, , g23, root, nmPath, outPath] = process.argv;
const recs = fs.readFileSync(g23, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const nm = fs.readFileSync(nmPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const cache = new Map();
const edgesOf = (file) => {
  if (!cache.has(file)) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    cache.set(file, extractEdges(parseSource(src, path.extname(file)), file, src).filter((e) => e.edgeType === 'POTENTIAL_CALL'));
  }
  return cache.get(file);
};
const nameOf = (k) => k.replace(/@\d+$/, '').slice(k.indexOf(':') + 1);
const bare = (n) => n.slice(n.lastIndexOf('.') + 1);
const out = []; const counts = {};
for (let i = 0; i < recs.length; i++) {
  const [ck, tk] = recs[i].pair.split(' > ');
  const file = ck.slice(0, ck.indexOf(':'));
  const from = nameOf(ck); const calleeName = nameOf(tk); const m = bare(calleeName);
  const es = edgesOf(file).filter((e) => e.fromName === from);
  const named = es.filter((e) => bare(e.toName) === m);
  // The first site: the records of that method name whose call line is the record's `at` line (or up to 3 below it, a call split over lines).
  const line = Number(recs[i].at.slice(recs[i].at.lastIndexOf(':') + 1));
  const atSite = named.filter((e) => e.callLine >= line && e.callLine <= line + 3);
  let cls;
  if (named.length === 0) cls = 'X2 no record of that method name from the caller';
  else if (atSite.length === 0) cls = 'X3 records of that name exist, none at the first site';
  else if (atSite.some((e) => e.toName === calleeName)) cls = 'X1a record at the site names exactly the compiler\'s callee; not stored';
  else cls = 'X1b record at the site names that method on another type';
  counts[cls] = (counts[cls] ?? 0) + 1;
  out.push({ pair: recs[i].pair, bucket: nm[i].bucket, cls, emitted: (atSite.length ? atSite : named).map((e) => `${e.toName} [${e.resolution}]${e.through ? ' through=' + JSON.stringify(e.through) : ''} @${e.callLine}`), fromEmitted: es.length });
}
fs.writeFileSync(outPath, out.map((o) => JSON.stringify(o)).join('\n') + '\n');
let tot = 0; for (const [k, v] of Object.entries(counts).sort()) { console.log(String(v).padStart(6), k); tot += v; }
console.log(String(tot).padStart(6), 'total');
