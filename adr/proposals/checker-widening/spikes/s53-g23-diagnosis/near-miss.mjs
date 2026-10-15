#!/usr/bin/env node
// Spike s53: for each G23 pair, what does mast store from the caller's row(s)?
//   node near-miss.mjs <g23.jsonl> <graph.db> <out-per-pair.jsonl>
// Keys follow eval-suite/graph-scorecard.mjs: `path:name`, and `path:name@line` when the key names more than one
// non-marker row (sharedKeys / rowKeyOf). Read-only.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('$R/package.json');
const Database = require('better-sqlite3');
const recs = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const db = new Database(process.argv[3], { readonly: true, fileMustExist: true });
const files = new Map(db.prepare('SELECT id, path FROM files').all().map((f) => [f.id, f.path]));
const syms = db.prepare('SELECT id, name, kind, file_id, line FROM symbols').all().map((s) => ({ ...s, path: files.get(s.file_id) }));
const byId = new Map(syms.map((s) => [s.id, s]));
const base = (s) => `${s.path}:${s.name}`;
const seen = new Set(); const shared = new Set();
for (const s of syms) if (s.kind !== 'export') { if (seen.has(base(s))) shared.add(base(s)); seen.add(base(s)); }
const rowKey = (s) => (s.kind !== 'export' && shared.has(base(s)) ? `${base(s)}@${s.line}` : base(s));
const rowsOfKey = new Map();
for (const s of syms) { const k = rowKey(s); (rowsOfKey.get(k) ?? rowsOfKey.set(k, []).get(k)).push(s); }
const edgesFrom = new Map();
for (const e of db.prepare('SELECT from_id, to_id, edge_type, COALESCE(resolution,\'\') AS resolution, call_line FROM edges').all()) (edgesFrom.get(e.from_id) ?? edgesFrom.set(e.from_id, []).get(e.from_id)).push(e);
const bare = (name) => name.slice(name.lastIndexOf('.') + 1);
const nameOfKey = (k) => k.replace(/@\d+$/, '').slice(k.indexOf(':') + 1);
const out = [];
const counts = {};
for (const r of recs) {
  const [ck, tk] = r.pair.split(' > ');
  const callerRows = rowsOfKey.get(ck) ?? [];
  const calleeRows = rowsOfKey.get(tk) ?? [];
  const want = bare(nameOfKey(tk));
  const o = { pair: r.pair, callerRows: callerRows.length, calleeRows: calleeRows.length };
  let bucket;
  if (callerRows.length === 0) bucket = '1 caller row missing';
  else {
    const calls = callerRows.flatMap((c) => (edgesFrom.get(c.id) ?? []).filter((e) => e.edge_type === 'POTENTIAL_CALL').map((e) => ({ ...e, to: byId.get(e.to_id) })));
    const sameType = callerRows.flatMap((c) => (edgesFrom.get(c.id) ?? []).filter((e) => e.edge_type !== 'POTENTIAL_CALL' && calleeRows.some((t) => t.id === e.to_id)));
    o.callEdges = calls.length; o.otherTypeToCallee = sameType.length;
    const named = calls.filter((e) => e.to && bare(e.to.name) === want);
    o.named = named.map((e) => `${rowKey(e.to)} [${e.resolution}]`);
    if (named.length) {
      bucket = '3 caller has edge to same bare name, different key';
      const t = named[0].to; const c = calleeRows[0];
      o.relation = c === undefined ? 'callee row missing' : t.file_id === c.file_id ? 'same file as callee' : 'other file';
    } else if (calls.length) bucket = '4 caller has call edges, none with that name';
    else bucket = '5 caller has no call edges';
    o.callerKinds = [...new Set(callerRows.map((c) => c.kind))].join(',');
  }
  o.bucket = bucket; o.calleeMissing = calleeRows.length === 0;
  counts[bucket] = (counts[bucket] ?? 0) + 1;
  out.push({ ...o, at: r.at, root: r.root, shape: r.card_shape });
}
fs.writeFileSync(process.argv[4], out.map((o) => JSON.stringify(o)).join('\n') + '\n');
let tot = 0;
for (const [k, v] of Object.entries(counts).sort()) { console.log(String(v).padStart(6), k); tot += v; }
console.log(String(tot).padStart(6), 'total (records', recs.length + ')');
console.log('callee row missing (any bucket):', out.filter((o) => o.calleeMissing).length);
console.log('caller rows >1:', out.filter((o) => o.callerRows > 1).length, ' callee rows >1:', out.filter((o) => o.calleeRows > 1).length);
console.log('other-edge-type to the callee:', out.filter((o) => o.otherTypeToCallee > 0).length);
