// For each lacking pair whose receiver is an imported constant: does the file the import
// resolves to declare the constant itself, or pass it on?
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const [pairsFile, dbPath, corpus] = process.argv.slice(2);
const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = readFileSync(pairsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  .filter((r) => r.card_shape.startsWith('call written as ident.m()') && r.root === 'named import of a constant');
const importsOf = db.prepare('select i.module, i.symbols, i.aliases, i.resolved_path from imports i join files f on f.id = i.file_id where f.path = ?');
const tally = new Map(); const examples = new Map();
for (const r of rows) {
  const file = r.at.slice(0, r.at.lastIndexOf(':'));
  const name = r.text.split(/[.?!]/)[0].trim();
  let kind = 'no import row names it';
  for (const i of importsOf.all(file)) {
    const names = JSON.parse(i.symbols); const aliases = i.aliases ? JSON.parse(i.aliases) : {};
    const local = names.includes(name) || Object.values(aliases).includes(name) || Object.keys(aliases).includes(name);
    if (!local) continue;
    if (i.resolved_path === null) { kind = 'import not resolved to a file'; break; }
    const p = join(corpus, i.resolved_path);
    const src = existsSync(p) ? readFileSync(p, 'utf8') : '';
    const imported = Object.entries(aliases).find(([k, v]) => v === name || k === name);
    const declared = new RegExp(`(^|\\n)\\s*(export\\s+)?(declare\\s+)?const\\s+${name}\\b`).test(src);
    const named = new RegExp(`export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from`).test(src);
    const local2 = new RegExp(`export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*;?\\s*(\\n|$)`).test(src);
    kind = (imported ? 'aliased import; ' : '') + (declared ? 'the file declares the constant' : named ? 'the file re-exports it by name from another' : local2 ? 'the file exports it in a list' : /export \* from/.test(src) ? 'behind an export *' : 'other') + (declared && local2 ? ' and exports it in a list' : '');
    break;
  }
  tally.set(kind, (tally.get(kind) ?? 0) + 1);
  if (!examples.has(kind)) examples.set(kind, `${r.at}  ${r.text.slice(0, 60)}`);
}
console.log(`${rows.length} pairs, ident.m() on a named import of a constant`);
for (const [k, n] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(6)}  ${k}\n          e.g. ${examples.get(k)}`);
