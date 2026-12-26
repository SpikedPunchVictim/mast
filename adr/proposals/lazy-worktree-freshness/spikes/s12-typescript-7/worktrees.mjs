// How much memory and time one TypeScript 7 process takes for the same package in 1, 5 and 20 worktrees.
// Usage: node worktrees.mjs <ts7 dir> <config json> <dir holding the worktrees> ; asks for every call's signature in each.
import { execFileSync } from 'node:child_process'; import { readdirSync, readFileSync } from 'node:fs'; import { join } from 'node:path'; import { pathToFileURL } from 'node:url';
const [tsDir, configPath, base] = process.argv.slice(2); const cfg = JSON.parse(readFileSync(configPath, 'utf8')); const imp = (p) => import(pathToFileURL(join(tsDir, 'node_modules/typescript/dist', p)));
const { API } = await imp('api/sync/api.js'); const is = await imp('ast/index.js'); const api = new API({ cwd: base }); const t0 = performance.now();
const rss = () => execFileSync('ps', ['-axo', 'ppid=,rss=,command=']).toString().split('\n').map((l) => l.trim().split(/\s+/)).filter((r) => r[0] === String(process.pid) && r[2] !== 'ps').reduce((s, r) => s + Number(r[1]), 0) / 1024;
let snapshot; const roots = readdirSync(base).filter((d) => d.startsWith('t')).sort();
for (const [i, d] of roots.entries()) { const root = join(base, d); const files = execFileSync('find', [join(root, cfg.prefix), '-name', '*.ts', '-not', '-name', '*.d.ts', '-type', 'f']).toString().trim().split('\n').sort(); const parsed = api.parseJsonConfigFileContent(cfg.json, { configFileName: join(root, cfg.configName) }); const params = { createPrograms: [{ rootFiles: files, compilerOptions: { ...parsed.options, noEmit: true } }] };
  const before = snapshot; snapshot = before ? before.update(params) : api.createSnapshot(params); before?.dispose(); /* held, every worktree's trees stay in this process too: out of memory at 4 GB */ const p = snapshot.operation.createdPrograms[0]; const c = snapshot.getProject(p.id).checker; let n = 0;
  for (let j = 0; j < files.length; j += 64) { const nodes = []; const walk = (x) => { if (is.isCallExpression(x)) nodes.push(x); x.forEachChild(walk); }; for (const sf of api.batch(...files.slice(j, j + 64).map((f) => p.getSourceFile.gen(f)))) walk(sf); n += api.batch(...nodes.map((x) => c.getResolvedSignature.gen(x))).filter((s) => s?.declaration).length; }
  api.clearSourceFileCache();
  if ([0, 1, 4, 9, 19].includes(i)) console.log(`${i + 1} worktrees: compiler ${Math.round(rss())} MB, this process ${Math.round(process.memoryUsage().rss / 1e6)} MB, ${((performance.now() - t0) / 1000).toFixed(1)} s in all, ${n} calls answered in the last`); }
api.close(); process.exit(0);
