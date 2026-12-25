// The index file is deleted, or deleted and made again, under a running server. Each way of
// serving, with questions in flight, and with more worktrees than a server keeps open.
// usage: TMPDIR=<empty folder> BUILD=<build> node replaced.mjs
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { mast, project, put, withServer, BUILD } from '../../../../../docs/defects/repro/2026-12-25-bug-hunt/lib.mjs';
const git = (r, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: r, stdio: 'pipe' });
const files = { 'a.ts': 'export function foo() { return 1; }\n', 'use.ts': "import { foo } from './a.js';\nexport function go() { return foo(); }\n", '.gitignore': '.mast\n' };
const use2 = { 'use2.ts': files['use.ts'].replace('go()', 'go2()') };
const say = (a) => a.failed ? `ERROR ${a.text.slice(0, 90)}` : JSON.stringify(a.body.verified_callers.map((c) => c.file_path)) + (a.notes.length ? ` + ${a.notes.length} note(s)` : '');
const ask = (s, root) => s.ask('mast_callers', { symbol: 'foo', include_potential: false, ...(root ? { root } : {}) });
const until = async (s, want) => { const t = Date.now(); let a; do { a = say(await ask(s)); } while (a !== want && Date.now() - t < 8000 && await new Promise((r) => setTimeout(r, 100, true))); return `${a} after ${Date.now() - t} ms`; };
const ways = { 'default': [], '--watch': ['--watch'], '--no-watch': ['--no-watch'], '--no-startup-reindex': ['--no-startup-reindex'] };
await Promise.all(Object.entries(ways).map(async ([name, args]) => {
  const r = project(files, { commit: true }); mast(r, 'index');
  await withServer({ build: BUILD, repo: r, args }, async (s) => {
    const before = say(await ask(s));
    rmSync(join(r, '.mast'), { recursive: true, maxRetries: 5 }); put(r, use2);
    const first = say(await ask(s));
    console.log(`${name.padEnd(22)} before ${before}  first after ${first}  then ${await until(s, '["use.ts","use2.ts"]')}`);
  });
}));
{ const r = project(files, { commit: true }); mast(r, 'index');
  await withServer({ build: BUILD, repo: r }, async (s) => {
    await ask(s);
    const seen = {};
    const flood = Promise.all(Array.from({ length: 60 }, async (_, i) => { await new Promise((ok) => setTimeout(ok, i * 5)); const a = say(await ask(s)); seen[a] = (seen[a] ?? 0) + 1; }));
    await new Promise((ok) => setTimeout(ok, 60)); let refused = '';
    try { rmSync(join(r, '.mast'), { recursive: true, force: true }); } catch (e) { refused = e.code; }
    put(r, use2);
    await flood; if (refused) console.log('deleting it failed:', refused); console.log('60 questions, index deleted among them:', JSON.stringify(seen), ' then', await until(s, '["use.ts","use2.ts"]'));
  }); }
{ const r = project(files, { commit: true }); mast(r, 'index');
  const trees = Array.from({ length: 12 }, (_, i) => `${r}-w${i}`); trees.forEach((t, i) => git(r, 'worktree', 'add', '-q', '-b', `w${i}`, t));
  await withServer({ build: BUILD, repo: r }, async (s) => {
    for (const t of trees) await ask(s, t);
    git(r, 'branch', 'other'); 
    for (const t of trees) { git(r, 'worktree', 'remove', '--force', t); git(r, 'worktree', 'add', '-q', '--force', '--detach', t, 'other'); put(t, use2); }
    const answers = {}; for (const t of [...trees, ...trees]) { const a = say(await ask(s, t)); answers[a] = (answers[a] ?? 0) + 1; }
    console.log('12 worktrees made again, asked twice:', JSON.stringify(answers), ' home', say(await ask(s)));
  }); }
