// usage: changed-names.mjs <built mast> <repo> <index of HEAD> <commits>
// For edits that change what others see of a file: how many of the files with links into it
// have one into a declaration that changed (or its class, or another member of that class)?
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path';
const [mast, repo, state, commits] = process.argv.slice(2);
const { extractFile } = await import(join(mast, 'dist/ast/extract.js'));
const db = new (createRequire(join(mast, 'package.json'))('better-sqlite3'))(join(state, 'graph.db'), { readonly: true });
const into = db.prepare('SELECT DISTINCT s.file_id f, t.name n FROM files f JOIN symbols t ON t.file_id=f.id JOIN edges e ON e.to_id=t.id JOIN symbols s ON s.id=e.from_id WHERE f.path=? AND s.file_id<>f.id');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const tmp = mkdtempSync(join(tmpdir(), 'names-'));
const HIDDEN = new Set(['line', 'fromLine', 'toLine', 'bodyHash', 'resolvedPath', 'toResolvedPath', 'isExternal']);
const shown = (k, v) => (HIDDEN.has(k) ? undefined : v);
const family = (name) => name.split('.')[0];
function faceOf(path, text) {
  const at = join(tmp, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text);
  const r = extractFile(at, tmp, 3, 200, 3); const rows = new Map();
  for (const s of r.symbols) rows.set('S' + JSON.stringify(s, shown), family(s.name));
  for (const e of r.edges) if (!/CALL/.test(e.edgeType)) rows.set('E' + JSON.stringify(e, shown), family(e.fromName));
  for (const s of r.starReExports) rows.set('R' + JSON.stringify(s, shown), '*');
  for (const i of r.imports) if (i.exportedAs) rows.set('I' + JSON.stringify(i, shown), '*');
  return rows;
}
const edits = []; let failed = 0;
for (const c of git('log', '--no-merges', `-${commits}`, '--format=%H').trim().split('\n')) {
  for (const row of git('diff-tree', '-r', '--no-commit-id', '--name-status', c).trim().split('\n')) {
    const [st, path] = row.split('\t'); if (st !== 'M' || !/\.(ts|tsx)$/.test(path) || path.endsWith('.d.ts')) continue;
    const links = into.all(path); if (links.length === 0) continue;
    try {
      const a = faceOf(path, git('show', `${c}^:${path}`)), b = faceOf(path, git('show', `${c}:${path}`));
      const names = new Set([...a].filter(([x]) => !b.has(x)).map(([, n]) => n)); if (names.size === 0) continue;
      // Names that changed for good are gone from the index of HEAD: their users cannot be counted here.
      const all = new Set(links.map((l) => l.f)); const hit = names.has('*') ? all : new Set(links.filter((l) => names.has(family(l.n))).map((l) => l.f));
      edits.push({ path: path.slice(-55), all: all.size, hit: hit.size, names: names.size });
    } catch { failed++; }
  }
}
rmSync(tmp, { recursive: true, force: true });
const sum = (k) => edits.reduce((n, e) => n + e[k], 0);
console.log('edits that change something', edits.length, 'files linked again', sum('all'), 'that use what changed', sum('hit'), 'could not read', failed);
console.table(edits.sort((x, y) => (y.all - y.hit) - (x.all - x.hit)).slice(0, 8));
