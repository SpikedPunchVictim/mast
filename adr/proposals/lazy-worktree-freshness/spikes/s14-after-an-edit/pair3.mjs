// usage: node slow.mjs <mast> <repo> <state> <pause ms> ; times each edit->search and says what the file is
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [mast, repo, state, pause, ...only] = process.argv.slice(2);
const req = createRequire(join(mast, 'package.json'));
const { Client } = await import(req.resolve('@modelcontextprotocol/sdk/client/index.js'));
const { StdioClientTransport } = await import(req.resolve('@modelcontextprotocol/sdk/client/stdio.js'));
const Database = req('better-sqlite3');
const db = new Database(join(state, 'graph.db'), { readonly: true });
const rows = db.prepare(`SELECT s.name, f.path FROM symbols s JOIN files f ON f.id = s.file_id WHERE s.kind IN ('function','method') AND EXISTS (SELECT 1 FROM edges e WHERE e.to_id = s.id AND e.edge_type='POTENTIAL_CALL') ORDER BY f.path, s.line`).all();
const paths = only;
const importers = (p) => db.prepare(`SELECT COUNT(DISTINCT s.file_id) n FROM edges e JOIN symbols s ON s.id=e.from_id JOIN symbols t ON t.id=e.to_id JOIN files f ON f.id=t.file_id WHERE f.path=? AND s.file_id<>t.file_id`).get(p).n;
const facts = paths.map((p) => ({ p, importers: importers(p), kb: Math.round(statSync(join(repo, p)).size / 1024) }));
const c = new Client({ name: 'x', version: '1' });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(mast, 'dist/cli/index.js'), 'serve'], cwd: repo, env: { ...process.env, MAST_STATE_DIR: state }, stderr: 'inherit' }));
const ask = async (q) => { const t = performance.now(); const r = await c.callTool({ name: 'mast_search', arguments: { query: q } }); return [Math.round(performance.now() - t), JSON.parse(r.content[0].text), r.content.length > 1 ? 'NOTE' : 'no note']; };
await ask('createDecorator'); await ask('createDecorator');
const tag = `Slow${process.pid}`;
for (const [i, f] of facts.entries()) {
  appendFileSync(join(repo, f.p), `\nexport function ${tag}n${i}(): number { return ${i}; }\n`);
  process.stderr.write(`T ${Date.now()} ask ${f.p.split('/').at(-1)}\n`); const [ms, body, note] = await ask(`${tag}n${i}`);
  console.log(String(ms).padStart(6), 'ms', body.results?.some((r) => r.file_path === f.p) ? 'found' : 'MISSING', note, `users ${f.importers}`.padEnd(11), `${f.kb} KB`.padEnd(8), f.p);
  await new Promise((r) => setTimeout(r, Number(pause)));
}
for (const symbol of ['ExtUri.basename', 'ExtUri.isEqualOrParent', 'ExtUri.basename']) { const t = performance.now(); const r = await c.callTool({ name: 'mast_callers', arguments: { symbol } }); const b = JSON.parse(r.content[0].text); console.log(String(Math.round(performance.now() - t)).padStart(6), 'ms callers', symbol, r.content.length > 1 ? 'NOTE' : 'no note', JSON.stringify({ verified: b.summary?.verified_count, pending: b.pending_edge_repairs, naming: b.pending_edge_repairs_naming_symbol })); }
{ const { pid } = c.transport; console.log('server memory MB', Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString()) / 1024)); }
await c.close(); execFileSync('git', ['-C', repo, 'checkout', '-q', '--', ...paths]);
