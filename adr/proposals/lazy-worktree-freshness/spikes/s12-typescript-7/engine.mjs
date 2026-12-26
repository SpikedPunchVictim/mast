// Asks one TypeScript engine what every call and `new` in a set of files refers to, times it, and writes the pairs mast could store.
// Usage: node engine.mjs <5|7> <dir holding node_modules/typescript of that version> <repo> <config json> <graph.db> <out.json> [file to edit]
// <config json>: { "prefix": "packages/cli/src/", "json": { compilerOptions }, "workspace": true, "configName": "packages/cli/tsconfig.json" }
import { createRequire } from 'node:module'; import { existsSync, readFileSync, writeFileSync } from 'node:fs'; import { dirname, join, relative } from 'node:path'; import { pathToFileURL } from 'node:url'; import { execFileSync } from 'node:child_process';
const [version, tsDir, repo, configPath, dbPath, out, edit] = process.argv.slice(2);
const inRepoKey = (p) => p.toLowerCase().startsWith(repo.toLowerCase() + "/") && !p.includes("/node_modules/");
const cfg = JSON.parse(readFileSync(configPath, 'utf8')); const require = createRequire(join(tsDir, 'x.js'));
const sql = (q) => JSON.parse(execFileSync('sqlite3', ['-json', dbPath, q], { maxBuffer: 1 << 30 }).toString() || '[]');
const files = sql(`select path from files where language='typescript' and path like '${cfg.prefix}%' and path not like '%.d.ts' order by path`).map((r) => join(repo, r.path));
const declared = new Set(sql("select f.path||':'||s.name k from symbols s join files f on f.id=s.file_id where s.kind<>'export'").map((r) => r.k));
const configName = join(repo, cfg.configName); const json = structuredClone(cfg.json);
if (cfg.workspace) { const paths = {}; for (const m of execFileSync('git', ['-C', repo, 'ls-files', 'packages/**/package.json']).toString().trim().split('\n')) { const dir = join(repo, dirname(m)); if (!existsSync(join(dir, 'src'))) continue; const manifest = JSON.parse(readFileSync(join(repo, m), 'utf8')); const name = manifest.name; if (!name || paths[name]) continue; const entry = String(manifest.types ?? manifest.main ?? 'index').replace(/^\.\//, '').replace(/(\.d)?\.[cm]?[jt]s$/, '').replace(/^(dist|build|lib)(\/(esm|cjs))?\//, 'src/'); paths[name] = [[`${entry}.ts`, `${entry}/index.ts`].map((f) => join(dir, f)).find(existsSync) ?? join(dir, 'src/index.ts')]; paths[`${name}/*`] = [join(dir, 'src/*')]; } json.compilerOptions.paths = { ...paths, ...json.compilerOptions.paths }; }
const ms = {}; const time = async (name, f) => { const t = performance.now(); const r = await f(); ms[name] = Math.round(performance.now() - t); return r; };
let close = () => {}; let is, program, ask, sourceFiles, edited, isAlias; const inRepo = (p) => p.startsWith(repo + '/') && !p.includes('/node_modules/');
if (version === '5') {
  const ts = require('typescript'); is = ts; const parsed = ts.parseJsonConfigFileContent(json, ts.sys, dirname(configName), {}, configName);
  const options = { ...parsed.options, noEmit: true, configFilePath: configName }; console.log('config errors', parsed.errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, ' ')).slice(0, 5));
  program = await time('program', () => ts.createProgram({ rootNames: files, options }));
  const asker = (program) => { const c = program.getTypeChecker(); const real = (s) => { while (s && s.flags & ts.SymbolFlags.Alias) { const n = c.getAliasedSymbol(s); if (n === s) break; s = n; } return s; };
    return (nodes) => nodes.map((n) => (is.isNewExpression(n) ? real(c.getSymbolAtLocation(n.expression))?.declarations?.find(is.isClassDeclaration) : c.getResolvedSignature(n)?.declaration)).map((d) => (d && inRepo(d.getSourceFile().fileName) ? { node: d, path: d.getSourceFile().fileName } : null)); };
  ask = asker(program); sourceFiles = (fs) => fs.map((f) => program.getSourceFile(f));
  edited = () => { const next = ts.createProgram({ rootNames: files, options, oldProgram: program }); program = next; ask = asker(next); };
} else {
  const { API } = await import(pathToFileURL(join(tsDir, 'node_modules/typescript/dist/api/sync/api.js'))); is = await import(pathToFileURL(join(tsDir, 'node_modules/typescript/dist/ast/index.js')));
  const api = await time('start', () => new API({ cwd: repo })); const parsed = api.parseJsonConfigFileContent(json, { configFileName: configName }); console.log('config errors', JSON.stringify(parsed.errors).slice(0, 700));
  let snapshot = await time('program', () => api.createSnapshot({ createPrograms: [{ rootFiles: files, compilerOptions: { ...parsed.options, noEmit: true } }] })); program = snapshot.operation.createdPrograms[0]; const id = program.id;
  const SymbolFlagsAlias = 1 << 21;
  ask = (nodes) => { const c = snapshot.getProject(id).checker; const news = nodes.filter(is.isNewExpression); const calls = nodes.filter((n) => !is.isNewExpression(n));
    const sigs = calls.length ? api.batch(...calls.map((n) => c.getResolvedSignature.gen(n))) : []; let syms = news.length ? api.batch(...news.map((n) => c.getSymbolAtLocation.gen(n.expression))) : [];
    const aliased = syms.map((s, i) => [s, i]).filter(([s]) => s && s.flags & SymbolFlagsAlias); if (aliased.length) { const r = api.batch(...aliased.map(([s]) => c.getAliasedSymbol.gen(s))); aliased.forEach(([, i], j) => { syms[i] = r[j]; }); }
    const handle = new Map(); calls.forEach((n, i) => handle.set(n, sigs[i]?.declaration)); news.forEach((n, i) => handle.set(n, syms[i]?.declarations?.find((d) => d.kind === is.SyntaxKind.ClassDeclaration)));
    return nodes.map((n) => { const h = handle.get(n); if (!h || !inRepoKey(h.path)) return null; /* `path` is a lower-cased key here, not a file name */ const node = h.resolve(); return node ? { node, path: node.getSourceFile().fileName } : null; }); };
  sourceFiles = (fs) => api.batch(...fs.map((f) => snapshot.getProgram(id).getSourceFile.gen(f)));
  edited = () => { snapshot = snapshot.update({ fileNotifications: { changed: [edit] }, ensurePrograms: true }); };
  close = () => api.close();
}
const nameOf = (m) => (!m.name ? null : is.isIdentifier(m.name) || is.isStringLiteral(m.name) || is.isPrivateIdentifier(m.name) ? m.name.text : m.name.getText());
const top = (n) => n.parent && is.isSourceFile(n.parent); const kindIs = (n, ...ks) => ks.some((k) => n.kind === is.SyntaxKind[k]);
const key = (n, path) => { const p = `${relative(repo, path)}:`;
  if ((kindIs(n, 'ArrowFunction', 'FunctionExpression')) && n.parent && kindIs(n.parent, 'VariableDeclaration') && n.parent.initializer === n) return key(n.parent, path);
  if (kindIs(n, 'Constructor') && top(n.parent) && n.parent.name) return `${p}${n.parent.name.text}.constructor`;
  if (kindIs(n, 'MethodDeclaration', 'GetAccessor', 'SetAccessor', 'MethodSignature') && n.parent && kindIs(n.parent, 'ClassDeclaration', 'InterfaceDeclaration') && top(n.parent) && n.parent.name) return `${p}${n.parent.name.text}.${nameOf(n)}`;
  if (kindIs(n, 'FunctionDeclaration', 'ClassDeclaration', 'InterfaceDeclaration') && top(n) && n.name) return p + n.name.text;
  if (kindIs(n, 'VariableDeclaration') && kindIs(n.parent.parent, 'VariableStatement') && top(n.parent.parent) && is.isIdentifier(n.name)) return p + n.name.text; return null; };
const targetKey = (d) => { if (kindIs(d.node, 'ClassDeclaration')) { const c = d.node.members.find((m) => kindIs(m, 'Constructor')); if (c) return key(c, d.path); } return key(d.node, d.path); };
const pairsOf = (fs) => { const pairs = new Set(); let calls = 0; let answered = 0; const sfs = sourceFiles(fs); sfs.forEach((sf, i) => { const nodes = []; const walk = (n) => { if (is.isCallExpression(n) || is.isNewExpression(n)) nodes.push(n); n.forEachChild(walk); }; walk(sf); calls += nodes.length;
    ask(nodes).forEach((d, j) => { if (d === null) return; answered++; const to = targetKey(d); if (to === null || !declared.has(to)) return; for (let n = nodes[j].parent; n; n = n.parent) { const k = key(n, fs[i]); if (k !== null && declared.has(k)) { pairs.add(`${k} => ${to}`); break; } } }); }); return { pairs, calls, answered }; };

const CHUNK = 64; const all = new Set(); let calls = 0; let answered = 0;
await time('calls', () => { for (let i = 0; i < files.length; i += CHUNK) { const r = pairsOf(files.slice(i, i + CHUNK)); calls += r.calls; answered += r.answered; for (const p of r.pairs) all.add(p); } });
if (edit) { const pairs0 = pairsOf([edit]).pairs.size; const before = readFileSync(edit, 'utf8'); try { writeFileSync(edit, process.env.HALF_WRITTEN ? `${before.slice(0, before.length / 2)}\n const x = foo(` : `${before}\nexport function spikeAdded(): number { return 1; }\n`); await time('edit: program', edited); console.log('pairs in that file: before', pairs0, 'after', (await time('edit: that file', () => pairsOf([edit]))).pairs.size); await time('edit: every file', () => { for (let i = 0; i < files.length; i += CHUNK) pairsOf(files.slice(i, i + CHUNK)); }); } finally { writeFileSync(edit, before); } }
console.log(`TypeScript ${version}`, JSON.stringify({ files: files.length, calls, answered, pairs: all.size, ms, nodeRssMb: Math.round(process.memoryUsage().rss / 1e6), nodePeakMb: Math.round(process.resourceUsage().maxRSS / 1024) }));
writeFileSync(out, JSON.stringify([...all].sort())); close(); process.exit(0);
