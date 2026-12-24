// usage: face.mjs <built mast> <repo> <index of HEAD> <commits>
// For each file a recent commit modified: does what other files can see of it stay the same,
// and how many files hold links into it, which mast links again after such an edit?
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path';
const [mast, repo, state, commits] = process.argv.slice(2);
const { extractFile } = await import(join(mast, 'dist/ast/extract.js'));
const db = new (createRequire(join(mast, 'package.json'))('better-sqlite3'))(join(state, 'graph.db'), { readonly: true });
const holders = db.prepare('SELECT COUNT(DISTINCT s.file_id) n FROM files f JOIN symbols t ON t.file_id=f.id JOIN edges e ON e.to_id=t.id JOIN symbols s ON s.id=e.from_id WHERE f.path=? AND s.file_id<>f.id');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const tmp = mkdtempSync(join(tmpdir(), 'face-'));
const noLines = (k, v) => (/line$/i.test(k) || k === 'bodyHash' ? undefined : v);
function faceOf(path, text) {
  const at = join(tmp, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text);
  const r = extractFile(at, tmp, 3, 200, 3);
  const rows = new Set();
  for (const s of r.symbols) rows.add('S' + JSON.stringify(s, noLines));
  for (const e of r.edges) if (!/CALL/.test(e.edgeType)) rows.add('E' + JSON.stringify(e, noLines));
  for (const s of r.starReExports ?? []) rows.add('R' + JSON.stringify(s, noLines));
  for (const i of r.imports) if (i.exportedAs) rows.add('I' + JSON.stringify(i));
  return rows;
}
const count = {}; const add = (k, n) => { const c = (count[k] ??= { edits: 0, holders: 0, widely: 0 }); c.edits++; c.holders += n; if (n >= 50) c.widely++; };
const kinds = {}; let failed = 0;
for (const c of git('log', '--no-merges', `-${commits}`, '--format=%H').trim().split('\n')) {
  for (const row of git('diff-tree', '-r', '--no-commit-id', '--name-status', c).trim().split('\n')) {
    const [st, path] = row.split('\t'); if (st !== 'M' || !/\.(ts|tsx)$/.test(path) || path.endsWith('.d.ts')) continue;
    const n = holders.get(path).n; if (n === 0) { add('nobody links to it', 0); continue; }
    try {
      const a = faceOf(path, git('show', `${c}^:${path}`)), b = faceOf(path, git('show', `${c}:${path}`));
      const lost = [...a].filter((x) => !b.has(x)), gained = [...b].filter((x) => !a.has(x));
      add(lost.length ? 'something changed' : gained.length ? 'only additions' : 'same', n);
      if (lost.length) for (const k of new Set(lost.map((x) => x[0] === 'S' ? 'symbol ' + JSON.parse(x.slice(1)).kind : x[0] === 'E' ? 'edge ' + JSON.parse(x.slice(1)).edgeType : x[0]))) kinds[k] = (kinds[k] ?? 0) + 1;
    } catch { failed++; }
  }
}
rmSync(tmp, { recursive: true, force: true });
console.table(count); console.log('what changed, by edits', JSON.stringify(kinds), 'could not read', failed);
