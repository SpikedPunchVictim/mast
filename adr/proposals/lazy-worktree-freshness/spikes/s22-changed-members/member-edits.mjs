// usage: member-edits.mjs <built mast> <repo> <commits>
// Over recent commits: edits to a file that add, remove or rename a class or interface member, and edits
// that change a class's recorded fields. An edit can be both. Reads git only, no index.
import { execFileSync } from 'node:child_process'; import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path';
const [mast, repo, commits] = process.argv.slice(2);
const { extractFile } = await import(join(mast, 'dist/ast/extract.js'));
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const tmp = mkdtempSync(join(tmpdir(), 'members-')); const n = { edits: 0, members: 0, fields: 0, fieldsOnly: 0, unread: 0 };
const read = (path, text) => { const at = join(tmp, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text);
  const r = extractFile(at, tmp, 3, 200, 3); return { members: new Set(r.symbols.map((s) => s.name).filter((x) => x.includes('.'))), fields: new Map(r.symbols.map((s) => [s.name, JSON.stringify(s.fields ?? null)])) }; };
for (const c of git('log', '--no-merges', `-${commits}`, '--format=%H').trim().split('\n')) {
  for (const row of git('diff-tree', '-r', '--no-commit-id', '--name-status', c).trim().split('\n')) {
    const [st, path] = row.split('\t'); if (st !== 'M' || !/\.(ts|tsx)$/.test(path) || path.endsWith('.d.ts')) continue;
    try { const a = read(path, git('show', `${c}^:${path}`)), b = read(path, git('show', `${c}:${path}`)); n.edits++;
      const kept = (name) => a.fields.has(name) && b.fields.has(name);
      const members = [...a.members].some((m) => !b.members.has(m) && kept(m.split('.')[0])) || [...b.members].some((m) => !a.members.has(m) && kept(m.split('.')[0]));
      const fields = [...a.fields].some(([name, f]) => kept(name) && b.fields.get(name) !== f);
      n.members += members; n.fields += fields; n.fieldsOnly += fields && !members;
    } catch { n.unread++; } } }
rmSync(tmp, { recursive: true, force: true }); console.log(repo.split('/').at(-1), n);
