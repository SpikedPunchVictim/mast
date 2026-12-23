// Which tables does each read tool touch? Records the SQL of real calls. usage: tables.mjs <mast dir> <indexed project>
import { join } from 'node:path'; import { createRequire } from 'node:module';
const [, , mast, project] = process.argv; const m = (p) => import(join(mast, 'dist', p));
const Database = createRequire(join(mast, 'package.json'))('better-sqlite3');
const TABLES = ['edges', 'potential_matches', 'edge_repair_pending', 'imports', 'symbols', 'chunks', 'chunks_fts', 'files'];
let seen = new Map(); let named = new Set();
const prepare = Database.prototype.prepare;
Database.prototype.prepare = function (sql) { for (const [, t] of sql.matchAll(/(?:from|join|into|update)\s+"?([a-z_]+)"?/gi)) named.add(t); return prepare.call(this, sql); };
const { resolveConfig } = await m('store/config.js'); const { openServedRoot } = await m('mcp/root-index.js'); const { createTurns } = await m('mcp/turns.js');
const CALLS = {
  mast_search: [{ query: 'runIndex' }, { query: 'freshness walk config' }],
  mast_signature: [{ symbol: 'runIndex' }, { symbol_name: 'runIndex' }, { name: 'runIndex' }],
  mast_callers: [{ symbol: 'runIndex' }, { symbol_name: 'runIndex' }],
  mast_exports: [{ module: 'src/indexer/index.ts' }, { file_path: 'src/indexer/index.ts' }, { module_path: 'src/indexer/index.ts' }],
  mast_implementors: [{ interface_name: 'ChunkStore' }, { symbol_name: 'ChunkStore' }],
  mast_outline: [{ file_path: 'README.md' }], mast_section: [{ file_path: 'README.md', heading: 'Install' }],
  mast_dependencies: [{ file_path: 'src/indexer/index.ts' }], mast_project_skeleton: [{}], mast_status: [{}],
  mast_rename_impact: [{ symbol_name: 'runIndex' }, { symbol: 'runIndex' }],
};
const root = await openServedRoot(resolveConfig({ projectRoot: project }), createTurns());
await root.beforeQuery();
for (const [name, tool] of root.tools) {
  named = new Set(); let used = 'no call succeeded';
  for (const args of CALLS[name] ?? []) {
    const keys = Object.keys(args); if (!keys.every((k) => k in tool.schemaShape)) continue;
    try { const r = await tool.handler(args); used = `${JSON.stringify(args)} -> ${r.content.map((c) => c.text).join('').length} chars`; } catch (err) { used = `failed: ${String(err).slice(0, 120)}`; }
  }
  console.log(name.padEnd(22), used.padEnd(60), [...named].sort().join(' '), '| schema', Object.keys(tool.schemaShape).join(','));
}
await root.close();
