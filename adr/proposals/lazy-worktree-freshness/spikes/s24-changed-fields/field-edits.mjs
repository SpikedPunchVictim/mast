// usage: field-edits.mjs <built mast> <repo> <index> <commits>
// Edits where all that changed of a declaration, as others see it, is its recorded `fields` (a class's or
// interface's members without a row, or a function's parameters). By kind of declaration: how many files are
// linked again today (its users, with those of its members and of classes below), and how many of them
// contain a name that changed. Users come from the index as given, so a declaration it does not hold is skipped.
import { createRequire } from 'node:module'; import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path';
const [mast, repo, state, commits] = process.argv.slice(2);
const { extractFile } = await import(join(mast, 'dist/ast/extract.js'));
const db = new (createRequire(join(mast, 'package.json'))('better-sqlite3'))(join(state, 'graph.db'), { readonly: true });
const rowsOf = db.prepare('SELECT t.id, t.name FROM files f JOIN symbols t ON t.file_id=f.id WHERE f.path=?');
const usersOf = db.prepare('SELECT s.file_id f FROM edges e JOIN symbols s ON s.id=e.from_id WHERE e.to_id=? UNION SELECT from_file_id FROM chain_reads WHERE to_id=?');
const below = db.prepare("SELECT from_id id FROM edges WHERE to_id=? AND edge_type IN ('EXTENDS','IMPLEMENTS')");
const membersOf = db.prepare("SELECT m.id FROM symbols c JOIN symbols m ON m.file_id=c.file_id AND (m.name=c.name OR substr(m.name,1,length(c.name)+1)=c.name||'.') WHERE c.id=?");
const pathOf = db.prepare('SELECT path FROM files WHERE id=?');
function usersOfName(path, name) {
  const todo = rowsOf.all(path).filter((x) => x.name === name || x.name.startsWith(`${name}.`)).map((x) => x.id); const seen = new Set(todo); const files = new Set();
  while (todo.length) { const id = todo.pop(); for (const { f } of usersOf.all(id, id)) files.add(pathOf.get(f).path);
    for (const { id: child } of below.all(id)) for (const { id: m } of membersOf.all(child)) if (!seen.has(m)) { seen.add(m); todo.push(m); } }
  files.delete(path); return files;
}
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const tmp = mkdtempSync(join(tmpdir(), 'fields-'));
const rest = (k, v) => (['line', 'bodyHash', 'fields'].includes(k) ? undefined : v);
const read = (path, text) => { const at = join(tmp, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text);
  return new Map(extractFile(at, tmp, 3, 200, 3).symbols.map((s) => [`${s.kind} ${s.name}`, { s, rest: JSON.stringify(s, rest), fields: JSON.stringify(s.fields ?? null) }])); };
/** Every string in a `fields` value that is in only one of the two. */
const words = (json) => new Set((json.match(/"((?:[^"\\]|\\.)*)"/g) ?? []).map((w) => w.slice(1, -1)).filter((w) => /^[\w$]+$/.test(w)));
const n = { edits: 0, unread: 0 }; const by = {}; const list = [];
for (const c of git('log', '--no-merges', `-${commits}`, '--format=%H').trim().split('\n')) {
  for (const row of git('diff-tree', '-r', '--no-commit-id', '--name-status', c).trim().split('\n')) {
    const [st, path] = row.split('\t'); if (st !== 'M' || !/\.(ts|tsx)$/.test(path) || path.endsWith('.d.ts')) continue;
    let a, b; try { a = read(path, git('show', `${c}^:${path}`)); b = read(path, git('show', `${c}:${path}`)); n.edits++; } catch { n.unread++; continue; }
    for (const [key, was] of a) { const is = b.get(key); if (!is || is.fields === was.fields || is.rest !== was.rest) continue;
      const users = [...usersOfName(path, was.s.name)]; const k = (by[was.s.kind] ??= { changed: 0, used: 0, linked: 0, naming: 0, noName: 0 }); k.changed++; if (!users.length) continue;
      const x = words(was.fields), y = words(is.fields); const changed = [...x].filter((w) => !y.has(w)).concat([...y].filter((w) => !x.has(w)));
      let naming = users.length;
      if (changed.length) { const r = spawnSync('git', ['-C', repo, 'grep', '-lwF', ...changed.flatMap((w) => ['-e', w]), `${c}^`, '--', ...users], { encoding: 'utf8', maxBuffer: 1 << 28 }); naming = r.stdout.split('\n').filter(Boolean).length; } else k.noName++;
      k.used++; k.linked += users.length; k.naming += naming; list.push({ name: was.s.name, kind: was.s.kind, linked: users.length, naming, changed: changed.slice(0, 4).join(' ') }); } } }
rmSync(tmp, { recursive: true, force: true }); console.log(repo.split('/').at(-1), n); console.table(by); console.table(list.sort((x, y) => y.linked - x.linked).slice(0, 10));
