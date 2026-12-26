// Throwaway spike. usage: node probe.mjs <mast-dir> <repo> <work-dir> <commits-behind>
// Q1 what a git freshness check costs beside mast's own walk, warm.
// Q2 whether git's file list equals mast's walk.
// Q3 whether clone + restamp-from-git-diff seeds a worktree cheaply, and leaves the graph a full index leaves.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rmSync, statSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
const [mast, repo, work, behind] = process.argv.slice(2);
const load = (p) => import(pathToFileURL(join(mast, 'dist', p)).href);
const { walkProject } = await load('indexer/walker.js');
const { openDatabase, sql } = await load('graph/db.js');
const { resolveConfig } = await load('store/config.js');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (root, ...a) => execFileSync('git', ['--no-optional-locks', '-C', root, ...a], { env, encoding: 'utf8', maxBuffer: 1 << 30 });
const med = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const timed = async (f, n = 5) => { await f(); const t = []; for (let i = 0; i < n; i++) { const s = performance.now(); await f(); t.push(performance.now() - s); } return `median ${med(t).toFixed(1)} ms, max ${Math.max(...t).toFixed(1)} (n=${n})`; };
const cli = (...a) => { const s = performance.now(); const r = spawnSync('node', [join(mast, 'dist/cli/index.js'), 'index', ...a], { env: { ...env, NO_COLOR: '1' }, encoding: 'utf8' }); return { s: ((performance.now() - s) / 1000).toFixed(2), rc: r.status, out: (r.stdout + r.stderr).trim().split('\n').slice(-4).join(' | ') }; };
const cfg = (root, state) => resolveConfig({ projectRoot: root, stateDir: state });
const cliAsync = (...a) => new Promise((ok) => { const s = performance.now(); let out = ''; const p = spawn('node', [join(mast, 'dist/cli/index.js'), 'index', ...a], { env: { ...env, NO_COLOR: '1' } }); p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d)); p.on('close', (rc) => ok({ s: ((performance.now() - s) / 1000).toFixed(2), rc, out: out.trim().split('\n').slice(-4).join(' | ') })); });
writeFileSync(join(repo, '.git/info/exclude'), '.mast*\n'); rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true });
// The committed comparator's dump is not exported; a copy with one export added keeps this spike on the same 16-table reading.
const patched = join(work, 'replay-check-copy.mjs');
writeFileSync(patched, readFileSync(join(mast, 'eval-suite/replay-check.mjs'), 'utf8').replaceAll("from './", `from '${mast}/eval-suite/`).replaceAll("from '../", `from '${mast}/`) + '\nexport { dumpGraph };\n');
const { dumpGraph, diffDumps } = await import(pathToFileURL(patched).href);
const mainState = join(work, 'main'), wt = join(work, 'wt');
const seeded = join(wt, '.mast'), full = join(wt, '.mast-full');

console.log(`# ${repo}  tracked ${git(repo, 'ls-files').split('\n').length - 1}`);
let c; try { c = await cfg(repo, mainState); } catch (e) { console.log('config', e.message); process.exit(1); }
const walked = await walkProject(c);
console.log('Q1 mast walk            ', walked.length, 'files', await timed(() => walkProject(c)));
console.log('Q1 git rev-parse HEAD^{tree}', await timed(() => git(repo, 'rev-parse', 'HEAD^{tree}')));
console.log('Q1 git status -uall     ', await timed(() => git(repo, 'status', '--porcelain=v1', '-z', '-uall')));
console.log('Q1 git status -uno      ', await timed(() => git(repo, 'status', '--porcelain=v1', '-z', '-uno')));
const tracked = new Set(git(repo, 'ls-files', '-z').split('\0'));
const notInGit = walked.filter((e) => !tracked.has(e.relativePath));
console.log('Q2 walked by mast, not tracked by git', notInGit.length, notInGit.slice(0, 3).map((e) => e.relativePath));

if (behind === 'latency') process.exit(0);
git(repo, 'worktree', 'prune');
let s = performance.now(); git(repo, 'worktree', 'add', '-q', '--detach', wt, `HEAD~${behind}`); console.log('Q3 worktree add', ((performance.now() - s) / 1000).toFixed(2), 's, behind', behind);
// The two full indexes run together: neither is a timing this spike rests on, and each says it was contended.
const [a, f] = await Promise.all([cliAsync(repo, '--state-dir', mainState), cliAsync(wt, '--state-dir', full)]);
console.log('Q3 full index of main (contended)', a.s, 's rc', a.rc, a.out);
console.log('Q3 full index of worktree (contended)', f.s, 's rc', f.rc, f.out);
s = performance.now();
execFileSync('cp', ['-c', '-R', mainState, seeded]);
const changed = new Set(git(repo, 'diff-tree', '-r', '-z', '--no-renames', '--name-only', git(repo, 'rev-parse', 'HEAD').trim(), git(wt, 'rev-parse', 'HEAD').trim()).split('\0').filter(Boolean));
for (const p of git(wt, 'status', '--porcelain=v1', '-z', '-uall').split('\0').filter(Boolean)) changed.add(p.slice(3));
const db = openDatabase(seeded);
const manPath = join(seeded, 'file_manifest.json'); const man = JSON.parse(readFileSync(manPath, 'utf8'));
let stamped = 0;
const rows = (await sql`SELECT path FROM files`.execute(db)).rows;
await db.transaction().execute(async (t) => { for (const { path } of rows) { if (changed.has(path)) continue; const m = statSync(join(wt, path)).mtimeMs / 1000; await sql`UPDATE files SET mtime = ${m} WHERE path = ${path}`.execute(t); man[path] = m; stamped++; } });
for (const p of changed) if (p in man) man[p] = 0; // force: a changed file is re-read whatever its mtime
await sql`UPDATE files SET mtime = 0 WHERE path IN (SELECT value FROM json_each(${JSON.stringify([...changed])}))`.execute(db);
await db.destroy(); writeFileSync(manPath, JSON.stringify(man));
console.log('Q3 clone + restamp', ((performance.now() - s) / 1000).toFixed(2), 's; restamped', stamped, 'changed paths', changed.size);
const inc = cli(wt, '--incremental', '--state-dir', seeded); console.log('Q3 catch-up', inc.s, 's rc', inc.rc, inc.out);
console.log('Q3 state size', execFileSync('du', ['-sh', full], { encoding: 'utf8' }).split('\t')[0]);
const noop = cli(wt, '--incremental', '--state-dir', seeded); console.log('Q3 no-op incremental', noop.s, 's', noop.out);

const lib = { openDatabase, sql }; const A = (await dumpGraph(lib, seeded)).lines, B = (await dumpGraph(lib, full)).lines; const { missing, extra } = diffDumps(A, B);
console.log(`Q3 graph: seeded ${A.length} lines, full ${B.length}; missing ${missing.length} extra ${extra.length}`);
for (const l of [...missing.slice(0, 3), ...extra.slice(0, 3)]) console.log('   ', l.slice(0, 220));

appendFileSync(join(wt, walked.map((e) => e.relativePath).find((p) => p.endsWith('.ts') && rows.some((r) => r.path === p) && !changed.has(p))), '\nexport function lazyProbe() { return 1; }\n');
console.log('Q1 worktree status -uall, 1 dirty', await timed(() => git(wt, 'status', '--porcelain=v1', '-z', '-uall')));
const one = cli(wt, '--incremental', '--state-dir', seeded); console.log('Q3 incremental after 1 edit', one.s, 's', one.out);
git(repo, 'worktree', 'remove', '--force', wt);
