// How many settings files decide where imports lead, what reading them costs, and what
// resolving every stored bare import again costs. Reads only.
// usage: cost.mjs <build> <repo> <graph.db>
import { performance } from 'node:perf_hooks';
import { dirname, join } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const [build, repo, dbPath] = process.argv.slice(2);
const require = createRequire(join(build, 'package.json'));
const Sqlite = require('better-sqlite3');
const { loadConfig } = require('tsconfig-paths');
const load = (p) => import(pathToFileURL(join(build, 'dist', p)).href);
const { getImportResolver, clearImportResolverCache } = await load('indexer/import-resolver.js');
const ms = (t) => `${(performance.now() - t).toFixed(0)} ms`;
const db = new Sqlite(dbPath, { readonly: true });
const files = db.prepare('select path from files').pluck().all();
const dirs = new Set();
for (const f of files) for (let d = dirname(f); ; d = dirname(d)) { if (dirs.has(d)) break; dirs.add(d); if (d === '.') break; }
let t = performance.now();
const withConfig = [...dirs].filter((d) => existsSync(join(repo, d, 'tsconfig.json')));
console.log(`files ${files.length}, directories ${dirs.size}, tsconfig.json ${withConfig.length}; looking for them ${ms(t)}`);
for (const round of [1, 2]) {
  t = performance.now();
  let paths = 0;
  for (const d of withConfig) { try { const c = loadConfig(join(repo, d)); if (c.resultType === 'success' && Object.keys(c.paths).length > 0) paths++; } catch { /* a fixture that does not parse */ } }
  console.log(`round ${round}: read every tsconfig ${ms(t)}, ${paths} with paths`);
  clearImportResolverCache();
  t = performance.now();
  getImportResolver(repo);
  console.log(`round ${round}: build resolver (workspace packages) ${ms(t)}`);
}
const rows = db.prepare("select f.path, i.module, i.resolved_path, i.is_external from imports i join files f on f.id = i.file_id").all();
const bare = rows.filter((r) => !r.module.startsWith('.') && !r.module.startsWith('/'));
const seen = new Map();
for (const r of bare) seen.set(`${dirname(r.path)}\0${r.module}`, r);
const resolver = getImportResolver(repo);
t = performance.now();
let differ = 0;
for (const r of seen.values()) if (resolver.resolve(r.module, r.path).resolvedPath !== r.resolved_path) differ++;
console.log(`import rows ${rows.length}, bare ${bare.length}, by directory ${seen.size}: resolved again ${ms(t)}, ${differ} differ`);
