// usage: [HIDE_SIGNATURE=1] how-wide.mjs <built mast> <repo> <index> <commits>
// affected.mjs of s21, which also says how many files each edit makes link again. HIDE_SIGNATURE leaves
// out the hash of the signature text, to see what it alone is responsible for.
//
// As changed-names.mjs, but counted in the index from before the commits, so that a removed name still has
// its users, and with the files that only read the declaration on the way (chain_reads) or
// that link to a class below the changed one. A changed re-export, or a changed parent, counts as every file.
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path';
const [mast, repo, state, commits] = process.argv.slice(2);
const { extractFile } = await import(join(mast, 'dist/ast/extract.js'));
const db = new (createRequire(join(mast, 'package.json'))('better-sqlite3'))(join(state, 'graph.db'), { readonly: true });
const rowsOf = db.prepare('SELECT t.id, t.name FROM files f JOIN symbols t ON t.file_id=f.id WHERE f.path=?');
const usersOf = db.prepare('SELECT s.file_id f FROM edges e JOIN symbols s ON s.id=e.from_id WHERE e.to_id=? UNION SELECT from_file_id FROM chain_reads WHERE to_id=?');
const holdersOf = db.prepare('SELECT DISTINCT s.file_id f FROM files f JOIN symbols t ON t.file_id=f.id JOIN edges e ON e.to_id=t.id JOIN symbols s ON s.id=e.from_id WHERE f.path=? AND s.file_id<>f.id');
const below = db.prepare("SELECT from_id id FROM edges WHERE to_id=? AND edge_type IN ('EXTENDS','IMPLEMENTS')");
const membersOf = db.prepare("SELECT m.id FROM symbols c JOIN symbols m ON m.file_id=c.file_id AND (m.name=c.name OR substr(m.name,1,length(c.name)+1)=c.name||'.') WHERE c.id=?");
const fileId = db.prepare('SELECT id FROM files WHERE path=?');
/** Files that use a row of `names` in `path`, or of a class below one. */
function usersOfNames(path, names) {
  const todo = rowsOf.all(path).filter((x) => names.has(x.name) || names.has(family(x.name))).map((x) => x.id); const seen = new Set(todo); const files = new Set();
  while (todo.length) { const id = todo.pop(); for (const { f } of usersOf.all(id, id)) files.add(f);
    for (const { id: child } of below.all(id)) for (const { id: m } of membersOf.all(child)) if (!seen.has(m)) { seen.add(m); todo.push(m); } }
  return files;
}
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const tmp = mkdtempSync(join(tmpdir(), 'names-'));
const HIDDEN = new Set([...(process.env.HIDE_SIGNATURE ? ['declarationHash'] : []), 'line', 'fromLine', 'toLine', 'bodyHash', 'resolvedPath', 'toResolvedPath', 'isExternal']);
const shown = (k, v) => (HIDDEN.has(k) ? undefined : v);
const family = (name) => name.split('.')[0];
// BY=class counts a changed member as its whole class; otherwise a member is on its own, and a changed class is all of it.
const unit = process.env.BY === 'class' ? family : (name) => name;
function faceOf(path, text) {
  const at = join(tmp, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text);
  const r = extractFile(at, tmp, 3, 200, 3); const rows = new Map();
  for (const s of r.symbols) rows.set('S' + JSON.stringify(s, shown), unit(s.name));
  for (const e of r.edges) if (!/CALL/.test(e.edgeType)) rows.set('E' + JSON.stringify(e, shown), /EXTENDS|IMPLEMENTS/.test(e.edgeType) ? '*' : unit(e.fromName));
  for (const s of r.starReExports) rows.set('R' + JSON.stringify(s, shown), '*');
  for (const i of r.imports) if (i.exportedAs) rows.set('I' + JSON.stringify(i, shown), '*');
  return rows;
}
const edits = []; let failed = 0;
for (const c of git('log', '--no-merges', `-${commits}`, '--format=%H').trim().split('\n')) {
  for (const row of git('diff-tree', '-r', '--no-commit-id', '--name-status', c).trim().split('\n')) {
    const [st, path] = row.split('\t'); if (st !== 'M' || !/\.(ts|tsx)$/.test(path) || path.endsWith('.d.ts')) continue;
    const all = new Set(holdersOf.all(path).map((x) => x.f)); if (all.size === 0) continue;
    try {
      const a = faceOf(path, git('show', `${c}^:${path}`)), b = faceOf(path, git('show', `${c}:${path}`));
      const names = new Set([...a].filter(([x]) => !b.has(x)).map(([, n]) => n)); if (names.size === 0) continue;
      const own = fileId.get(path).id; const users = names.has('*') ? all : usersOfNames(path, names); users.delete(own);
      const hit = users;
      edits.push({ path: path.slice(-55), all: all.size, hit: hit.size, names: names.size, every: names.has('*') });
    } catch { failed++; }
  }
}
rmSync(tmp, { recursive: true, force: true });
const sum = (k) => edits.reduce((n, e) => n + e[k], 0);
console.log('edits that change something', edits.length, 'files linked again', sum('all'), 'that use what changed', sum('hit'), 'could not read', failed, 'edits that count as every file', edits.filter((e) => e.every).length);
const hits = edits.map((e) => e.hit).sort((a, b) => b - a);
console.log('files per edit, largest first:', hits.slice(0, 15).join(' '), '| median', hits[hits.length >> 1], '| over 100:', hits.filter((n) => n > 100).length, '| over 50:', hits.filter((n) => n > 50).length, '| of', hits.length);
