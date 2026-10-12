#!/usr/bin/env node
/**
 * Spike s20 for checker-widening: for every call pair the compiler has and the stored
 * graph lacks, WHY the heuristic resolver (MAST_SPEC §10.3.1) has no edge.
 *
 *   node why-lacking.mjs <corpus root> <graph.db> <s1 summary.json> <s1 work dir of cards> <scratch dir> <out dir> [--jobs N]
 *
 *   e.g.  node why-lacking.mjs $T/n8n-ref $T/s19c/n8n/graph.db \
 *              ../s19-type-names-and-this-sides/n8n-80.json $T/s19c/work-n8n $T/s20 .
 *
 * Reads (never writes): the corpus, the graph.db (read-only), the summary `s1-cost-yield/run.mjs`
 * wrote and the per-project scorecards it left in its work dir. The projects, their order,
 * their tsconfig and prefix are taken from those cards, so this needs no `dist/`.
 * Writes: `<out dir>/n8n.json` and `<out dir>/summary.txt`; per-project results and the
 * per-pair records (`pairs.jsonl`) go to the scratch dir.
 *
 * How a pair is formed is `eval-suite/graph-scorecard.mjs`'s business. That file runs on
 * import (it parses argv and exits), so it cannot be imported: the part of `runScore`
 * that builds the compiler's call list (program options, `--workspace-src` paths,
 * `keyOfDecl`, `targetKeyOfDecl`, `callerOf`, `heldBy`, `shapeOf`, the visit) is COPIED
 * below, marked "copied". `workspacePackageDirs` and `sourceBesideDeclaration` are
 * imported. The copy is checked, not trusted: for each project every pair its card lacks
 * must be found again with the same "written as" shape (reported as `cross_check`).
 *
 * The union is s1's: a pair is lacking when some project's card lacks it and no project's
 * card agrees on it. A pair is classified by its FIRST call site in the first project (in
 * s1's order) whose card lacks it, which is the site the scorecard's "written as" shape
 * came from; all its sites in that project are counted beside.
 *
 * Two things are recorded per pair:
 *   1. what the receiver IS, read off the syntax (`root`, `detail`), and what the callee is;
 *   2. a verdict from a SIMULATED resolver that follows only what is DECLARED: annotations
 *      of fields (inherited ones too), parameters and variables, declared return types,
 *      `new X()`, `extends`/interface `extends`, type aliases, `Promise<T>` under `await`,
 *      `T[]` under an index or `for…of`. It never asks the checker for a type. It does ask
 *      the checker which declaration a NAME binds to (imports, re-exports, path mapping,
 *      scope), which is the part mast does with import rows. So `declared` is an UPPER
 *      BOUND on what a syntactic resolver could reach: perfect name binding is assumed.
 *      `needs inference` names the first step at which no declaration says the type.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..', '..', '..');
const CALLS = 'edge: POTENTIAL_CALL';

if (process.argv[2] === '--child') await child(JSON.parse(readFileSync(process.argv[3], 'utf8')));
else await parent();

// ============================================================================ parent
async function parent() {
  const args = process.argv.slice(2);
  const jobs = args.includes('--jobs') ? Number(args[args.indexOf('--jobs') + 1]) : 3;
  const [rootArg, db, summaryPath, cardsDir, scratch, outDir] = args.filter((a, i) => a !== '--jobs' && args[i - 1] !== '--jobs');
  if (!rootArg || !db || !summaryPath || !cardsDir || !scratch || !outDir) {
    console.error('usage: why-lacking.mjs <corpus root> <graph.db> <s1 summary.json> <cards dir> <scratch dir> <out dir> [--jobs N]');
    process.exit(2);
  }
  const root = resolve(rootArg);
  mkdirSync(scratch, { recursive: true });
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  const projects = summary.projects.filter((p) => p.exit === 0).map((p) => p.project);

  // s1's union, recomputed from the cards.
  const agree = new Set();
  const lacksIn = new Map(); // pair -> [project index]
  const cardShape = new Map(); // pair -> "written as" name of the first project that lacks it
  const shapeNames = new Map(); // pair -> Set of names over all projects
  const metas = [];
  for (const [i, project] of projects.entries()) {
    const card = JSON.parse(readFileSync(join(cardsDir, `${project.replace(/[^A-Za-z0-9]+/g, '_') || 'root'}.json`), 'utf8'));
    metas.push({ project, tsconfig: card.meta.tsconfig, prefix: card.meta.prefix });
    for (const key of card.items[CALLS].agree) agree.add(key);
    for (const key of card.items[CALLS].lacks) lacksIn.set(key, [...(lacksIn.get(key) ?? []), i]);
    for (const [name, b] of Object.entries(card.breakdowns)) {
      if (!name.startsWith('call written as')) continue;
      for (const key of b.lacks) {
        if (!cardShape.has(key)) cardShape.set(key, name);
        shapeNames.set(key, (shapeNames.get(key) ?? new Set()).add(name));
      }
    }
  }
  for (const key of agree) { lacksIn.delete(key); }
  const unionLacks = [...lacksIn.keys()];
  const want = metas.map(() => []);
  for (const [key, where] of lacksIn) want[where[0]].push(key);
  console.error(`union: agree ${agree.size}, lacks ${unionLacks.length}; ${want.filter((w) => w.length > 0).length} projects hold a first site`);

  // One process per project, as s1 ran them.
  const queue = metas.map((m, i) => ({ ...m, i })).filter((m) => want[m.i].length > 0);
  const results = new Map();
  const runOne = (m) => new Promise((done) => {
    const slug = m.project.replace(/[^A-Za-z0-9]+/g, '_') || 'root';
    const job = join(scratch, `${slug}.job.json`);
    const out = join(scratch, `${slug}.out.json`);
    writeFileSync(job, JSON.stringify({ root, db: resolve(db), tsconfig: m.tsconfig, prefix: m.prefix, pairs: want[m.i], shapes: Object.fromEntries(want[m.i].map((k) => [k, cardShape.get(k)])), out }));
    const started = Date.now();
    // 4096 holds any one n8n project; a corpus scored as one program (vscode, s39) needs more.
    const childMb = process.env.WHY_LACKING_CHILD_MB ?? '4096';
    const proc = spawn(process.execPath, [`--max-old-space-size=${childMb}`, fileURLToPath(import.meta.url), '--child', job], { stdio: ['ignore', 'inherit', 'inherit'] });
    proc.on('exit', (code) => {
      console.error(`${m.project}: exit ${code}, ${Date.now() - started} ms, ${want[m.i].length} pairs wanted`);
      if (code === 0 && existsSync(out)) results.set(m.i, JSON.parse(readFileSync(out, 'utf8')));
      else results.set(m.i, { failed: code, records: [], missing: want[m.i], shape_mismatch: [] });
      done();
    });
  });
  const workers = Array.from({ length: jobs }, async () => { while (queue.length > 0) await runOne(queue.shift()); });
  await Promise.all(workers);

  const records = [];
  const missing = [];
  const shapeMismatch = [];
  const failed = [];
  for (const [i, r] of [...results].sort((a, b) => a[0] - b[0])) {
    if (r.failed !== undefined) failed.push({ project: metas[i].project, exit: r.failed });
    records.push(...r.records);
    missing.push(...r.missing);
    shapeMismatch.push(...r.shape_mismatch);
  }
  const scrub = (s) => s.split(root).join('$N8N');
  writeFileSync(join(scratch, 'pairs.jsonl'), records.map((r) => scrub(JSON.stringify(r))).join('\n') + '\n');
  report({ records, missing, shapeMismatch, failed, summary, unionLacks, shapeNames, outDir, projects: metas.length });
}

function report({ records, missing, shapeMismatch, failed, summary, unionLacks, shapeNames, outDir, projects }) {
  const formOf = (r) => r.card_shape.replace(/^call written as /, '').replace(/, (same|other) file$/, '');
  const tally = (keyFn, list = records) => {
    const m = new Map();
    for (const r of list) {
      const k = keyFn(r);
      const e = m.get(k) ?? { pairs: 0, sites: 0, examples: [] };
      e.pairs += 1; e.sites += r.sites;
      if (e.examples.length < 5) e.examples.push(`${r.at}  ${r.text}  => ${r.pair.split(' > ')[1]}`);
      m.set(k, e);
    }
    return Object.fromEntries([...m].sort((a, b) => b[1].pairs - a[1].pairs));
  };
  const counts = (keyFn, list = records) => Object.fromEntries(Object.entries(tally(keyFn, list)).map(([k, v]) => [k, v.pairs]));
  const forms = [...new Set(records.map(formOf))].sort();
  const byForm = {};
  for (const form of forms) {
    const mine = records.filter((r) => formOf(r) === form);
    byForm[form] = {
      pairs: mine.length,
      sites: mine.reduce((n, r) => n + r.sites, 0),
      by_verdict: counts((r) => r.verdict, mine),
      by_reason: counts((r) => `${r.verdict}: ${r.reason}`, mine),
      declared_by_what_it_took: counts((r) => (r.flags.length ? r.flags.join(' + ') : '(nothing beyond the plain rules)'), mine.filter((r) => r.verdict.startsWith('declared'))),
      by_root_and_verdict: counts((r) => `${r.root} | ${r.verdict}`, mine),
      by_root: counts((r) => r.root, mine),
      by_where_the_call_sits: counts((r) => r.context || '(nowhere special)', mine),
      a_rule_of_10_3_1_seems_to_apply_so_unexplained_here: tally((r) => `${r.root} | ${r.detail} | ${r.reason}`, mine.filter((r) => r.rule_seems_to_apply)),
      top_callees: Object.fromEntries(Object.entries(counts((r) => r.pair.split(' > ')[1], mine)).slice(0, 12)),
      by_callee: counts((r) => `${r.callee.kind}, ${r.callee.where}`, mine),
      categories: tally((r) => `${r.root} | ${r.detail} | ${r.verdict}: ${r.reason}${r.verdict.startsWith('declared') && r.flags.length ? ` | took: ${r.flags.join(' + ')}` : ''}${r.context ? ` | SITS ${r.context}` : ''}`, mine),
    };
  }
  // The cross-check against s1's summary.
  const s1 = summary.lacks_and_agree_by_how_the_call_is_written;
  const mineByShape = counts((r) => r.card_shape);
  const cross = Object.fromEntries(Object.keys({ ...s1, ...mineByShape }).sort().map((name) => [name, { s1_lacks: s1[name]?.lacks ?? 0, classified_here: mineByShape[name] ?? 0 }]));
  const result = {
    spike: 'checker-widening s20-what-still-lacks',
    ran_at: new Date().toISOString(),
    corpus: '$N8N',
    counts_are: 'distinct call pairs (caller key > callee key) unless a field says sites; a pair is classified by its first call site, `sites` counts every call site of the pair in the project that classified it',
    cross_check: {
      s1_union_lacks: summary.call_pairs_union.lacks,
      union_lacks_recomputed_from_cards: unionLacks.length,
      pairs_classified: records.length,
      distinct_pairs_classified: new Set(records.map((r) => r.pair)).size,
      pairs_not_found_again: missing.length,
      pairs_whose_first_site_has_another_shape_than_the_card: shapeMismatch.length,
      pairs_listed_under_more_than_one_shape_across_projects: [...shapeNames.values()].filter((s) => s.size > 1).length,
      projects_read: projects,
      projects_failed: failed,
      by_written_form: cross,
      every_form_matches: Object.values(cross).every((c) => c.s1_lacks === c.classified_here),
    },
    totals: {
      by_verdict: counts((r) => r.verdict),
      by_form_and_verdict: Object.fromEntries(forms.map((f) => [f, byForm[f].by_verdict])),
      by_where_the_call_sits: counts((r) => r.context || '(nowhere special)'),
      a_rule_of_10_3_1_seems_to_apply_so_unexplained_here: records.filter((r) => r.rule_seems_to_apply).length,
      top_callees: Object.fromEntries(Object.entries(counts((r) => r.pair.split(' > ')[1])).slice(0, 25)),
      by_callee_kind: counts((r) => r.callee.kind),
      by_callee_where: counts((r) => r.callee.where),
      by_declared_flags: counts((r) => (r.flags.length ? r.flags.join(' + ') : '(plain)'), records.filter((r) => r.verdict.startsWith('declared'))),
      by_inference_reason: counts((r) => r.reason, records.filter((r) => !r.verdict.startsWith('declared'))),
      factory_callees_of_inferred_returns: Object.fromEntries(Object.entries(counts((r) => r.factory ?? '', records.filter((r) => r.factory))).slice(0, 40)),
    },
    by_form: byForm,
    not_found_again: missing.slice(0, 50),
    shape_mismatch: shapeMismatch.slice(0, 50),
  };
  writeFileSync(join(outDir, 'n8n.json'), `${JSON.stringify(result, null, 1)}\n`);

  const lines = [];
  const pad = (n) => String(n).padStart(7);
  const verdicts = ['declared', 'declared, plus a generic step read off the call', 'needs inference', 'declarations lead elsewhere'];
  const short = ['declared', '+generic', 'infer', 'elsewhere'];
  lines.push('s20: why the stored graph lacks each call pair the compiler has. n8n, 80 tsconfig projects.');
  lines.push('Every count is DISTINCT CALL PAIRS (caller > callee), each classified by its first call site, unless it says sites.');
  lines.push('');
  lines.push('CROSS-CHECK against s1 (s19 n8n-80.json)');
  lines.push(`  s1 union lacks ${result.cross_check.s1_union_lacks} | recomputed from the 80 cards ${result.cross_check.union_lacks_recomputed_from_cards} | classified here ${result.cross_check.pairs_classified} (distinct ${result.cross_check.distinct_pairs_classified}) | not found again ${missing.length} | first site of another shape ${shapeMismatch.length}`);
  lines.push('       s1    here  written as');
  for (const [name, c] of Object.entries(cross)) lines.push(`  ${pad(c.s1_lacks)} ${pad(c.classified_here)}  ${name.replace('call written as ', '')}${c.s1_lacks === c.classified_here ? '' : '   <-- DIFFERS'}`);
  lines.push('');
  lines.push('VERDICT of a simulated resolver that follows only what is DECLARED (annotations of fields, inherited');
  lines.push('fields, parameters, variables; declared return types; `new X()`; extends; type aliases; unions and');
  lines.push('intersections member by member). It asks the checker which declaration a NAME binds to and never for');
  lines.push('a type; a pair counts only when the walk ends on the compiler\'s own target. Upper bound for mast:');
  lines.push('name binding is assumed perfect. `+generic` = also needs `f<X>()` or `f(X)` read as the type X.');
  lines.push('');
  lines.push(`  ${'form'.padEnd(16)}${'pairs'.padStart(7)}${'sites'.padStart(7)}${short.map((x) => x.padStart(10)).join('')}`);
  for (const form of forms) {
    const f = byForm[form];
    lines.push(`  ${form.padEnd(16)}${pad(f.pairs)}${pad(f.sites)}${verdicts.map((v) => String(f.by_verdict[v] ?? 0).padStart(10)).join('')}`);
  }
  lines.push(`  ${'ALL'.padEnd(16)}${pad(records.length)}${pad(records.reduce((n, r) => n + r.sites, 0))}${verdicts.map((v) => String(result.totals.by_verdict[v] ?? 0).padStart(10)).join('')}`);
  lines.push('');
  lines.push('WHERE THE CALL SITS, when that alone explains the missing edge (all forms)');
  for (const [k, v] of Object.entries(result.totals.by_where_the_call_sits)) lines.push(`  ${pad(v)}  ${k}`);
  lines.push(`  pairs where a rule of MAST_SPEC 10.3.1 seems to apply as written and nothing above explains the gap: ${result.totals.a_rule_of_10_3_1_seems_to_apply_so_unexplained_here}`);
  lines.push('');
  for (const form of forms) {
    const f = byForm[form];
    lines.push(`== ${form}: ${f.pairs} pairs, ${f.sites} sites`);
    lines.push('  what the receiver (or the name called) is | verdict');
    for (const [k, v] of Object.entries(f.by_root_and_verdict).slice(0, 22)) lines.push(`  ${pad(v)}  ${k}`);
    const restRoots = Object.values(f.by_root_and_verdict).slice(22).reduce((n, v) => n + v, 0);
    if (restRoots > 0) lines.push(`  ${pad(restRoots)}  (other, ${Object.keys(f.by_root_and_verdict).length - 22} more rows in n8n.json)`);
    lines.push('  why, by the first step no declaration answers (needs inference), or where m was found (declared)');
    for (const [k, v] of Object.entries(f.by_reason).slice(0, 14)) lines.push(`  ${pad(v)}  ${k}`);
    const restReasons = Object.values(f.by_reason).slice(14).reduce((n, v) => n + v, 0);
    if (restReasons > 0) lines.push(`  ${pad(restReasons)}  (other, ${Object.keys(f.by_reason).length - 14} more rows in n8n.json)`);
    lines.push('  what the callee is');
    for (const [k, v] of Object.entries(f.by_callee).slice(0, 8)) lines.push(`  ${pad(v)}  ${k}`);
    lines.push('');
  }
  lines.push('TOP CALLEES among the lacking pairs (pairs = distinct callers)');
  for (const [k, v] of Object.entries(result.totals.top_callees).slice(0, 15)) lines.push(`  ${pad(v)}  ${k}`);
  writeFileSync(join(outDir, 'summary.txt'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
}

// ============================================================================ child
async function child(job) {
  const require = createRequire(join(REPO, 'package.json'));
  const ts = require('typescript');
  const Database = require('better-sqlite3');
  const { workspacePackageDirs } = await import(join(REPO, 'eval-suite', 'workspace-packages.mjs'));
  const { sourceBesideDeclaration } = await import(join(REPO, 'eval-suite', 'scorecard-lib.mjs'));
  const root = job.root;
  const prefix = job.prefix ?? '';
  const configPath = resolve(root, job.tsconfig);
  const SK = ts.SyntaxKind;

  // ---- copied from graph-scorecard.mjs runScore: mast's side ------------------------------
  const db = new Database(job.db, { readonly: true });
  const allFiles = db.prepare('SELECT id, path, language FROM files').all();
  const pathOfFile = new Map(allFiles.map((f) => [f.id, f.path]));
  const allIndexedPaths = new Set(allFiles.map((f) => f.path));
  const scored = allFiles.filter((f) => f.language === 'typescript' && f.path.startsWith(prefix));
  const scoredPaths = new Set(scored.map((f) => f.path));
  const symbolRows = db.prepare('SELECT id, name, kind, file_id, line, is_exported FROM symbols').all();
  db.close();
  const symbols = symbolRows.map((s) => ({ ...s, path: pathOfFile.get(s.file_id) }));
  const keyOfSymbol = (s) => `${s.path}:${s.name}`;
  const declared = new Set();
  const sharedKeys = new Set();
  for (const s of symbols) {
    const key = keyOfSymbol(s);
    if (s.kind !== 'export') {
      if (declared.has(key)) sharedKeys.add(key);
      declared.add(key);
    }
  }
  const sharedRowKey = (key, line) => `${key}@${line}`;
  for (const s of symbols) if (s.kind !== 'export' && sharedKeys.has(keyOfSymbol(s))) declared.add(sharedRowKey(keyOfSymbol(s), s.line));
  const pairKey = (fromKey, toKey) => `${fromKey} > ${toKey}`;

  // ---- copied: the compiler's side ------------------------------------------------------
  const entryOf = (entry) => {
    if (typeof entry === 'string') return entry;
    if (typeof entry !== 'object' || entry === null) return null;
    for (const condition of ['types', 'import', 'require', 'default']) {
      const found = entryOf(entry[condition]);
      if (found !== null) return found;
    }
    return null;
  };
  const sourceOf = (packageDir, entry) => {
    if (typeof entry !== 'string') return null;
    const bare = entry.replace(/^\.\//, '').replace(/(\.d)?\.(ts|mts|cts|js|mjs|cjs)$/, '');
    for (const inSource of [bare.replace(/^(dist|build|lib)(\/(esm|cjs))?\//, 'src/'), bare.replace(/^(dist|build|lib)(\/(esm|cjs))?\//, '')]) {
      for (const ext of ['.ts', '.tsx', '/index.ts']) {
        if (existsSync(join(packageDir, inSource + ext))) return join(packageDir, inSource + ext);
      }
    }
    return null;
  };
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(read.config ?? {}, ts.sys, dirname(configPath));
  {
    const paths = {};
    for (const dir of workspacePackageDirs(root)) {
      if (!existsSync(join(dir, 'src'))) continue;
      const name = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name;
      if (!name || name in paths) continue;
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      paths[name] = [sourceOf(dir, manifest.types ?? manifest.main ?? entryOf(manifest.exports?.['.'])) ?? join(dir, 'src', 'index.ts')];
      for (const [subpath, entry] of Object.entries(typeof manifest.exports === 'object' && manifest.exports !== null ? manifest.exports : {})) {
        const source = subpath.startsWith('./') && !subpath.includes('*') ? sourceOf(dir, entryOf(entry)) : null;
        if (source !== null) paths[`${name}/${subpath.slice(2)}`] = [source];
      }
      paths[`${name}/*`] = [join(dir, 'src', '*')];
    }
    parsed.options.paths = { ...paths, ...(parsed.options.paths ?? {}) };
  }
  const program = ts.createProgram({ rootNames: scored.map((f) => join(root, f.path)), options: { ...parsed.options, noEmit: true } });
  const checker = program.getTypeChecker();
  const rel = (fileName) => relative(root, resolve(fileName)).split(sep).join('/');
  const resolveAlias = (symbol) => {
    let s = symbol;
    for (let hop = 0; hop < 8 && s && s.flags & ts.SymbolFlags.Alias; hop++) s = checker.getAliasedSymbol(s);
    return s;
  };
  const isTopLevel = (node) => node.parent !== undefined && ts.isSourceFile(node.parent);
  const memberName = (m) => (ts.isConstructorDeclaration(m) ? 'constructor' : !m.name ? null : ts.isIdentifier(m.name) || ts.isStringLiteral(m.name) || ts.isPrivateIdentifier(m.name) ? m.name.text : m.name.getText());
  const isMember = (m) => ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m);
  const isInterfaceMethod = (m) => ts.isMethodSignature(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m);
  function keyOfDecl(decl) {
    const key = baseKeyOfDecl(decl);
    return key !== null && sharedKeys.has(key) ? sharedRowKey(key, lineOfDecl(decl)) : key;
  }
  function lineOfDecl(decl) {
    const node = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl;
    const sf = node.getSourceFile();
    const decorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [];
    const start = decorators.length === 0 ? node.getStart(sf) : ts.skipTrivia(sf.text, decorators[decorators.length - 1].end);
    return sf.getLineAndCharacterOfPosition(start).line + 1;
  }
  function baseKeyOfDecl(decl) {
    const path = rel(decl.getSourceFile().fileName);
    if (isMember(decl) && ts.isClassDeclaration(decl.parent) && isTopLevel(decl.parent) && decl.parent.name) {
      const name = memberName(decl);
      return name === null ? null : `${path}:${decl.parent.name.text}.${name}`;
    }
    if (isInterfaceMethod(decl) && ts.isInterfaceDeclaration(decl.parent) && isTopLevel(decl.parent)) {
      const name = memberName(decl);
      return name === null ? null : `${path}:${decl.parent.name.text}.${name}`;
    }
    if ((ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl) || ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl)) && isTopLevel(decl) && decl.name) {
      return `${path}:${decl.name.text}`;
    }
    if (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && ts.isVariableStatement(decl.parent.parent) && isTopLevel(decl.parent.parent)) {
      return `${path}:${decl.name.text}`;
    }
    return null;
  }
  const isTypeDecl = (d) => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d);
  const declsOfMeaning = (decls, meaning) => {
    const meant = decls.filter((d) => isTypeDecl(d) === (meaning === 'type'));
    return meant.length > 0 ? meant : decls;
  };
  function targetKeyOfDecl(decl) {
    const key = keyOfDecl(decl);
    if (key === null) return null;
    const path = rel(decl.getSourceFile().fileName);
    const script = sourceBesideDeclaration(path, (p) => allIndexedPaths.has(p));
    const inScript = script + key.slice(path.length);
    return script !== path && declared.has(inScript) ? inScript : key;
  }
  const calleeOf = (call) => (ts.isTaggedTemplateExpression(call) ? call.tag : call.expression);
  function shapeOf(call) {
    const callee = calleeOf(call);
    if (ts.isNewExpression(call)) return 'new X()';
    if (ts.isIdentifier(callee)) return 'f()';
    if (ts.isPropertyAccessExpression(callee)) {
      const recv = callee.expression;
      if (recv.kind === SK.ThisKeyword) return 'this.m()';
      if (recv.kind === SK.SuperKeyword) return 'super.m()';
      if (ts.isPropertyAccessExpression(recv) && recv.expression.kind === SK.ThisKeyword) return 'this.field.m()';
      if (ts.isIdentifier(recv)) return 'ident.m()';
      return 'expr.m()';
    }
    return 'other';
  }
  const isHolder = (d) => ts.isVariableDeclaration(d) || ts.isBindingElement(d) || ts.isParameter(d) || ts.isPropertyDeclaration(d);
  function heldBy(call) {
    const signature = checker.getResolvedSignature(call);
    if (signature === undefined) return [];
    const written = signature.declaration;
    const isInitializer = written !== undefined && (ts.isArrowFunction(written) || ts.isFunctionExpression(written)) &&
      ts.isVariableDeclaration(written.parent) && written.parent.initializer === written;
    const declaredAs = isInitializer ? written.parent : written;
    const ofAClass = declaredAs === undefined || ts.isConstructorDeclaration(declaredAs);
    if (!ts.isNewExpression(call) || !ofAClass) return declaredAs ? [declaredAs] : [];
    const classes = (checker.getReturnTypeOfSignature(signature).getSymbol()?.declarations ?? []).filter(ts.isClassDeclaration);
    if (classes.length === 0) return declaredAs ? [declaredAs] : [];
    const ctors = classes.flatMap((c) => c.members.filter(ts.isConstructorDeclaration));
    const ctor = ctors.find((c) => c.body) ?? ctors[0];
    return ctor ? [ctor] : classes;
  }
  function callerOf(node) {
    for (let n = node.parent; n; n = n.parent) {
      const key = ts.isVariableStatement(n) ? null : keyOfDecl(n);
      if (key !== null && declared.has(key)) return key;
    }
    return null;
  }
  // ---- end of the copy --------------------------------------------------------------------

  const wanted = new Set(job.pairs);
  /** pair -> { first: {node, targetDecls, held}, sites } in the scorecard's visiting order. */
  const found = new Map();
  for (const sf of program.getSourceFiles()) {
    if (!scoredPaths.has(rel(sf.fileName))) continue;
    const visit = (node) => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) {
        const callee = calleeOf(node);
        const nameNode = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : null;
        const caller = nameNode === null ? null : callerOf(node);
        if (nameNode !== null && caller !== null) {
          // copied: how the scorecard picks the targets of one call
          const symbol = resolveAlias(checker.getSymbolAtLocation(nameNode));
          let decls = declsOfMeaning(symbol?.declarations ?? [], 'value');
          if (decls.some(ts.isGetAccessorDeclaration)) decls = decls.filter((d) => !ts.isSetAccessorDeclaration(d));
          if (ts.isNewExpression(node)) {
            const ctors = decls.filter(ts.isClassDeclaration).flatMap((c) => c.members.filter(ts.isConstructorDeclaration));
            const ctor = ctors.find((c) => c.body) ?? ctors[0];
            if (ctor) decls = [ctor];
          }
          let targetDecls = decls.filter((d) => { const k = targetKeyOfDecl(d); return k !== null && declared.has(k); });
          let held = false;
          if (targetDecls.length === 0 && decls.length > 0 && decls.every(isHolder)) {
            targetDecls = heldBy(node).filter((d) => { const k = targetKeyOfDecl(d); return k !== null && declared.has(k); });
            held = targetDecls.length > 0;
          }
          for (const key of new Set(targetDecls.map(targetKeyOfDecl))) {
            const pair = pairKey(caller, key);
            if (!wanted.has(pair)) continue;
            const entry = found.get(pair);
            if (entry) entry.sites += 1;
            else found.set(pair, { node, sites: 1, held, target: key, targetDecl: targetDecls.find((d) => targetKeyOfDecl(d) === key) });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  // ---- describing things ------------------------------------------------------------------
  const pkgCache = new Map();
  const pkgOf = (file) => {
    let dir = dirname(file);
    const walked = [];
    while (!pkgCache.has(dir)) {
      walked.push(dir);
      if (existsSync(join(dir, 'package.json')) || dirname(dir) === dir) { pkgCache.set(dir, dir); break; }
      dir = dirname(dir);
    }
    const hit = pkgCache.get(dir);
    for (const d of walked) pkgCache.set(d, hit);
    return hit;
  };
  /** Where a declaration is, seen from a file. */
  const whereOf = (decl, fromSf) => {
    const sf = decl.getSourceFile();
    if (program.isSourceFileDefaultLibrary(sf)) return 'ts lib';
    if (sf.fileName.includes('/node_modules/')) return 'node_modules';
    const dts = sf.isDeclarationFile ? ' (.d.ts)' : '';
    if (sf === fromSf) return 'same file';
    return (pkgOf(sf.fileName) === pkgOf(fromSf.fileName) ? 'same package' : 'other workspace package') + dts;
  };
  /** Whether the import that binds a name has a relative specifier or a bare one (a package or a path alias). */
  const specOf = (d) => { let n = d; while (n && !ts.isImportDeclaration(n)) n = n.parent; return n ? (n.moduleSpecifier.text.startsWith('.') ? ' (relative)' : ' (bare specifier)') : ''; };
  /** The chain of imports and re-exports from a name to its declaration. */
  const bindingChain = (id) => {
    const chain = [];
    let sym = checker.getSymbolAtLocation(id);
    for (let hop = 0; hop < 8 && sym && sym.flags & ts.SymbolFlags.Alias; hop++) {
      const d = sym.declarations?.[0];
      chain.push(!d ? '?' : ts.isImportSpecifier(d) ? `import {}${specOf(d)}` : ts.isImportClause(d) ? `import default${specOf(d)}` : ts.isExportSpecifier(d) ? (d.parent.parent.moduleSpecifier ? 'export {} from' : 'export {}') : ts.isNamespaceImport(d) ? 'import * as' : ts.isExportAssignment(d) ? 'export default' : SK[d.kind]);
      sym = checker.getImmediateAliasedSymbol(sym);
    }
    return chain.length ? chain.join(' > ') : 'no import';
  };
  const leftmost = (name) => { let n = name; while (ts.isQualifiedName(n) || ts.isPropertyAccessExpression(n)) n = ts.isQualifiedName(n) ? n.left : n.expression; return n; };
  /** How the file comes by a name: the kind of import that binds it, or that it is the file's own. */
  const mannerOf = (name) => {
    const first = leftmost(name);
    if (!ts.isIdentifier(first)) return 'not a name';
    const sym = checker.getSymbolAtLocation(first);
    const d = sym?.declarations?.[0];
    if (!d) return 'unbound';
    const dotted = first !== name ? ', then a member' : '';
    if (ts.isImportSpecifier(d)) return `named import${specOf(d)}${dotted}`;
    if (ts.isImportClause(d)) return `default import${specOf(d)}${dotted}`;
    if (ts.isNamespaceImport(d)) return 'namespace import, then a member';
    if (ts.isBindingElement(d) || ts.isVariableDeclaration(d) || ts.isParameter(d)) return `a local value${dotted}`;
    if (ts.isImportEqualsDeclaration(d)) return `import =${dotted}`;
    if (ts.isTypeParameterDeclaration(d)) return 'type parameter';
    const sf = d.getSourceFile();
    if (sf === name.getSourceFile()) return `declared in the file${dotted}`;
    return `global${dotted}`;
  };
  const kindOfTypeSymbol = (sym) => {
    const ds = sym?.declarations ?? [];
    if (ds.length === 0) return 'nothing';
    if (ds.some(ts.isTypeParameterDeclaration)) return 'type parameter';
    if (ds.some((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()))) return `lib ${sym.name}`;
    if (ds.some(ts.isClassDeclaration)) return ds.some(ts.isInterfaceDeclaration) ? 'class merged with interface' : 'class';
    if (ds.some(ts.isInterfaceDeclaration)) return 'interface';
    if (ds.some(ts.isTypeAliasDeclaration)) return 'type alias';
    if (ds.some(ts.isEnumDeclaration)) return 'enum';
    return SK[ds[0].kind];
  };
  const isNullish = (t) => t.kind === SK.UndefinedKeyword || t.kind === SK.NullKeyword || t.kind === SK.VoidKeyword || (ts.isLiteralTypeNode(t) && t.literal.kind === SK.NullKeyword);
  /** The shape of an annotation, as written. */
  function annShape(node, fromSf) {
    if (ts.isParenthesizedTypeNode(node)) return annShape(node.type, fromSf);
    if (ts.isUnionTypeNode(node)) {
      const rest = node.types.filter((t) => !isNullish(t));
      return rest.length === 1 ? `${annShape(rest[0], fromSf)}, or null/undefined` : 'union of types';
    }
    if (ts.isIntersectionTypeNode(node)) return 'intersection';
    if (ts.isArrayTypeNode(node) || ts.isTupleTypeNode(node)) return 'array';
    if (ts.isTypeQueryNode(node)) return 'typeof X';
    if (ts.isTypeLiteralNode(node)) return 'object type literal';
    if (ts.isFunctionTypeNode(node)) return 'function type';
    if (ts.isThisTypeNode(node)) return 'this type';
    if (ts.isTypeOperatorNode(node)) return annShape(node.type, fromSf);
    if (ts.isTypeReferenceNode(node)) {
      const sym = resolveAlias(checker.getSymbolAtLocation(node.typeName));
      const kind = kindOfTypeSymbol(sym);
      const generic = node.typeArguments?.length ? 'generic ' : '';
      const d = sym?.declarations?.[0];
      const where = d && !kind.startsWith('lib ') && kind !== 'type parameter' ? `, ${whereOf(d, fromSf)}` : '';
      const manner = kind === 'type parameter' || kind.startsWith('lib ') ? '' : `, ${mannerOf(node.typeName)}`;
      return `${generic}${kind}${manner}${where}`;
    }
    if (node.kind >= SK.FirstKeyword && node.kind <= SK.LastKeyword) return `keyword ${ts.tokenToString(node.kind)}`;
    return SK[node.kind];
  }
  const skip = (e) => { let n = e; while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression; return n; };
  /** What a call's callee declares about its return: read from the signature the compiler picked, to describe, not to resolve. */
  function callDesc(call) {
    const callee = skip(call.expression);
    if (callee.kind === SK.ImportKeyword) return { text: 'import()', desc: 'import()' };
    const sig = checker.getResolvedSignature(call);
    const d = sig?.declaration;
    const text = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? `${ts.isIdentifier(callee.expression) || callee.expression.kind === SK.ThisKeyword ? callee.expression.getText() : '…'}.${callee.name.text}` : '…';
    const how = ts.isIdentifier(callee) ? 'a function' : ts.isPropertyAccessExpression(callee) ? 'a method' : 'an expression';
    if (!d) return { text, desc: `call of ${how}, no declaration found` };
    const params = new Set((d.typeParameters ?? []).map((p) => p.name.text));
    let ret = 'INFERRED return type';
    if (d.type) {
      let usesParam = false;
      const look = (n) => { if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && params.has(n.typeName.text)) usesParam = true; ts.forEachChild(n, look); };
      look(d.type);
      ret = usesParam ? 'declared return type that names its own type parameter' : 'DECLARED return type';
    }
    return { text, desc: `call of ${how} (${whereOf(d, call.getSourceFile())}), ${ret}` };
  }
  /** The shape of an initializer. */
  function initShape(e) {
    const n = skip(e);
    if (ts.isNewExpression(n)) return '= new X()';
    if (ts.isAwaitExpression(n)) return `= await …: ${initShape(n.expression).replace(/^= /, '')}`;
    if (ts.isCallExpression(n)) return `= ${callDesc(n).desc}`;
    if (ts.isPropertyAccessExpression(n)) {
      let depth = 0; let r = n;
      while (ts.isPropertyAccessExpression(r)) { depth += 1; r = skip(r.expression); }
      return r.kind === SK.ThisKeyword ? `= this.field${depth > 1 ? ' chain' : ''}` : ts.isIdentifier(r) ? `= other.member${depth > 1 ? ' chain' : ''}` : '= member of an expression';
    }
    if (ts.isIdentifier(n)) return '= another name';
    if (n.kind === SK.ThisKeyword) return '= this';
    if (ts.isObjectLiteralExpression(n)) return '= object literal';
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return '= function';
    if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) return `= … as ${annShape(n.type, n.getSourceFile())}`;
    if (ts.isConditionalExpression(n) || ts.isBinaryExpression(n)) return '= conditional or binary expression';
    if (ts.isElementAccessExpression(n)) return '= element access';
    return `= ${SK[n.kind]}`;
  }
  const factoryOf = (e) => { let n = skip(e); if (ts.isAwaitExpression(n)) n = skip(n.expression); return ts.isCallExpression(n) ? callDesc(n).text : null; };
  /** What a name is where it is used. */
  function identDesc(id) {
    const sym0 = checker.getSymbolAtLocation(id);
    const d0 = sym0?.declarations?.[0];
    if (!d0) return { root: 'a name the compiler binds to nothing', detail: '' };
    const fromSf = id.getSourceFile();
    if (sym0.flags & ts.SymbolFlags.Alias) {
      const manner = ts.isImportSpecifier(d0) ? 'named import' : ts.isImportClause(d0) ? 'default import' : ts.isNamespaceImport(d0) ? 'namespace import' : SK[d0.kind];
      const target = resolveAlias(sym0);
      const d = target?.valueDeclaration ?? target?.declarations?.[0];
      if (!d) return { root: `${manner} of something unresolved`, detail: '' };
      const what = ts.isClassDeclaration(d) ? 'a class (static call)' : ts.isFunctionDeclaration(d) ? 'a function' : ts.isEnumDeclaration(d) ? 'an enum'
        : ts.isSourceFile(d) || ts.isModuleDeclaration(d) ? 'a module or namespace'
        : ts.isVariableDeclaration(d) ? `a constant (${d.type ? `annotated: ${annShape(d.type, d.getSourceFile())}` : d.initializer ? initShape(d.initializer) : 'no initializer'})`
        : SK[d.kind];
      return { root: `${manner} of ${what.replace(/ \(.*$/s, (m) => (what.startsWith('a constant') ? '' : m))}`, detail: `${what}, ${whereOf(d, fromSf)}`, factory: ts.isVariableDeclaration(d) && d.initializer && !d.type ? factoryOf(d.initializer) : null };
    }
    const d = sym0.valueDeclaration ?? d0;
    if (ts.isParameter(d)) {
      const prop = ts.isConstructorDeclaration(d.parent) && accessMods(d) ? ' (A PARAMETER PROPERTY used by its bare name: the resolver binds it as `this.x` only)' : '';
      if (d.type) return { root: `parameter, annotated${prop}`, detail: annShape(d.type, fromSf) };
      if (d.initializer) return { root: 'parameter, un-annotated with a default', detail: initShape(d.initializer) };
      const fn = d.parent;
      const cb = (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? (ts.isCallExpression(fn.parent) || ts.isNewExpression(fn.parent) ? 'of a callback passed as an argument' : 'of a function expression') : 'of a declared function or method';
      return { root: 'parameter, un-annotated', detail: cb };
    }
    if (ts.isVariableDeclaration(d)) {
      const top = ts.isVariableStatement(d.parent.parent) && isTopLevel(d.parent.parent);
      const word = d.parent.flags & ts.NodeFlags.Const ? 'const' : 'let/var';
      const scope = top ? `top-level ${word} of the file` : `local ${word}`;
      if (ts.isCatchClause(d.parent)) return { root: 'catch variable', detail: '' };
      if (d.type) return { root: `${scope}, annotated`, detail: annShape(d.type, fromSf) };
      if (ts.isForOfStatement(d.parent.parent) || ts.isForInStatement(d.parent.parent)) return { root: 'for-of/for-in variable', detail: `over ${initShape(d.parent.parent.expression).replace(/^= /, '')}` };
      if (!d.initializer) return { root: `${scope}, no annotation and no initializer`, detail: '' };
      return { root: `${scope}, un-annotated`, detail: initShape(d.initializer), factory: factoryOf(d.initializer) };
    }
    if (ts.isBindingElement(d)) {
      let p = d; while (ts.isBindingElement(p) || ts.isObjectBindingPattern(p) || ts.isArrayBindingPattern(p)) p = p.parent;
      const from = ts.isParameter(p) ? (p.type ? `a parameter annotated ${annShape(p.type, fromSf)}` : 'an un-annotated parameter') : ts.isVariableDeclaration(p) ? (p.type ? `a variable annotated ${annShape(p.type, fromSf)}` : p.initializer ? initShape(p.initializer) : 'a loop variable') : SK[p.kind];
      return { root: 'destructured binding', detail: `from ${from}`, factory: ts.isVariableDeclaration(p) && p.initializer ? factoryOf(p.initializer) : null };
    }
    if (ts.isClassDeclaration(d)) return { root: 'class declared in the file (static call)', detail: isTopLevel(d) ? 'top-level' : 'nested' };
    if (ts.isClassExpression(d)) return { root: 'class expression name', detail: '' };
    if (ts.isEnumDeclaration(d)) return { root: 'enum declared in the file', detail: '' };
    if (ts.isFunctionDeclaration(d)) return { root: 'function declared in the file', detail: isTopLevel(d) ? 'top-level' : 'nested' };
    if (ts.isModuleDeclaration(d)) return { root: 'namespace declared in the file', detail: '' };
    if (d.getSourceFile() !== fromSf) return { root: `global ${SK[d.kind]}`, detail: whereOf(d, fromSf) };
    return { root: SK[d.kind], detail: '' };
  }
  /** The container that decides what `this` is. */
  function thisContainer(node) {
    for (let n = node.parent; n; n = n.parent) {
      if (ts.isArrowFunction(n)) continue;
      if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) || ts.isPropertyDeclaration(n) || ts.isClassStaticBlockDeclaration(n) || ts.isMethodSignature(n) || ts.isFunctionTypeNode(n)) return n;
      if (ts.isSourceFile(n)) return n;
    }
    return null;
  }
  const thisParamOf = (fn) => { const p = fn.parameters?.[0]; return p && ts.isIdentifier(p.name) && p.name.text === 'this' && p.type ? p : null; };
  /**
   * What kind of function carries a `this` parameter. The resolver reads one on the function
   * a scope is made of (a top-level function, a method of a top-level class), not on a function
   * nested in it (`emitCallEdges` reads `thisParameterType(paramsNode)` of the scope only).
   */
  const thisParamHolder = (c) => {
    if (ts.isFunctionDeclaration(c) && isTopLevel(c)) return 'a top-level function';
    if ((ts.isFunctionExpression(c) || ts.isArrowFunction(c)) && ts.isVariableDeclaration(c.parent) && ts.isVariableStatement(c.parent.parent.parent) && isTopLevel(c.parent.parent.parent)) return 'a top-level function expression';
    if (ts.isClassDeclaration(c.parent) && isTopLevel(c.parent)) return 'a method of a top-level class';
    if (ts.isObjectLiteralExpression(c.parent) || (ts.isPropertyAssignment(c.parent) && ts.isObjectLiteralExpression(c.parent.parent))) return 'A METHOD OF AN OBJECT LITERAL (nested in the scope)';
    return 'A NESTED FUNCTION';
  };
  const accessMods = (d) => (d.modifiers ?? []).filter((m) => [SK.PrivateKeyword, SK.PublicKeyword, SK.ProtectedKeyword].includes(m.kind)).length > 0;
  const isStatic = (d) => (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Static) !== 0;
  function thisDesc(node) {
    const c = thisContainer(node);
    if (!c || ts.isSourceFile(c)) return { root: '`this` at the top of a file', detail: '' };
    const fromSf = node.getSourceFile();
    const tp = c.parameters ? thisParamOf(c) : null;
    if (tp) return { root: `\`this\` parameter of ${thisParamHolder(c)}`, detail: annShape(tp.type, fromSf) };
    if (ts.isClassLike(c.parent)) {
      const cls = ts.isClassExpression(c.parent) ? 'class expression' : isTopLevel(c.parent) ? 'class' : 'nested class';
      return { root: `${cls}, ${isStatic(c) || ts.isClassStaticBlockDeclaration(c) ? 'static side' : 'instance side'}`, detail: '' };
    }
    if (ts.isObjectLiteralExpression(c.parent) || (ts.isFunctionExpression(c) && ts.isPropertyAssignment(c.parent))) return { root: 'method of an object literal, no `this` parameter', detail: '' };
    return { root: 'function with no class and no `this` parameter', detail: '' };
  }

  // ---- the simulated resolver that follows declarations only --------------------------------
  class Fail { constructor(reason) { this.reason = reason; } }
  const fail = (reason) => { throw new Fail(reason); };
  const WRAPPERS_SAME = new Set(['Readonly', 'Partial', 'Required', 'NonNullable', 'Pick', 'Omit', 'DeepPartial', 'Mocked', 'MockProxy', 'DeepMockProxy', 'MockedObject', 'MockedClass']);
  const LIB_WRAPPERS = new Set(['Readonly', 'Partial', 'Required', 'NonNullable', 'Pick', 'Omit']);
  const obj = (decls) => ({ k: 'obj', decls });
  function typeOfTypeNode(node, ctx, depth = 0) {
    if (depth > 80) fail('type alias chain too long');
    if (ts.isParenthesizedTypeNode(node)) return typeOfTypeNode(node.type, ctx, depth);
    if (ts.isTypeOperatorNode(node) && node.operator === SK.ReadonlyKeyword) return typeOfTypeNode(node.type, ctx, depth);
    if (ts.isTypeLiteralNode(node)) { ctx.flags.add('object type literal'); return obj([node]); }
    if (ts.isArrayTypeNode(node)) return { k: 'array', el: () => typeOfTypeNode(node.elementType, ctx, depth + 1) };
    if (ts.isThisTypeNode(node)) return typeOfThis(node, ctx);
    if (ts.isFunctionTypeNode(node)) return { k: 'func', decls: [node] };
    if (ts.isUnionTypeNode(node)) {
      const rest = node.types.filter((t) => !isNullish(t));
      if (rest.length === 1) { ctx.flags.add('X | null/undefined'); return typeOfTypeNode(rest[0], ctx, depth); }
      ctx.flags.add('union of types (every member tried)');
      const alts = [];
      for (const t of rest) { try { alts.push(typeOfTypeNode(t, ctx, depth + 1)); } catch (e) { if (!(e instanceof Fail)) throw e; } }
      if (alts.length === 0) fail('union of types, none a declared class or interface');
      return { k: 'union', alts };
    }
    if (ts.isIntersectionTypeNode(node)) {
      ctx.flags.add('intersection');
      const decls = [];
      for (const t of node.types) { try { const r = typeOfTypeNode(t, ctx, depth + 1); if (r.k === 'obj') decls.push(...r.decls); } catch (e) { if (!(e instanceof Fail)) throw e; } }
      if (decls.length === 0) fail('intersection, no member a declared class or interface');
      return obj(decls);
    }
    if (ts.isTypeQueryNode(node)) {
      const sym = resolveAlias(checker.getSymbolAtLocation(node.exprName));
      const classes = (sym?.declarations ?? []).filter(ts.isClassDeclaration);
      ctx.flags.add('typeof X');
      if (classes.length > 0) return { k: 'static', decls: classes };
      const d = sym?.valueDeclaration;
      if (d) return typeOfDeclaration(d, ctx, depth + 1);
      fail('typeof of something unresolved');
    }
    if (ts.isTypeReferenceNode(node) || ts.isExpressionWithTypeArguments(node)) {
      const nameNode = ts.isTypeReferenceNode(node) ? node.typeName : node.expression;
      const sym = resolveAlias(checker.getSymbolAtLocation(nameNode));
      const ds = sym?.declarations ?? [];
      const args = node.typeArguments ?? [];
      if (ds.length === 0) fail('type name the compiler binds to nothing');
      if (ds.some(ts.isTypeParameterDeclaration)) {
        const constraint = ds.find(ts.isTypeParameterDeclaration).constraint;
        if (!constraint) fail('type parameter with no constraint (generic)');
        ctx.flags.add('type parameter read by its constraint');
        return typeOfTypeNode(constraint, ctx, depth + 1);
      }
      const name = sym.name;
      const isLib = ds.some((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()));
      if (isLib) {
        if ((name === 'Promise' || name === 'PromiseLike' || name === 'Awaited') && args[0]) return { k: 'promise', inner: () => typeOfTypeNode(args[0], ctx, depth + 1) };
        if ((name === 'Array' || name === 'ReadonlyArray') && args[0]) return { k: 'array', el: () => typeOfTypeNode(args[0], ctx, depth + 1) };
        if (LIB_WRAPPERS.has(name) && args[0]) { ctx.flags.add(`${name}<X> read as X`); return typeOfTypeNode(args[0], ctx, depth + 1); }
        if (name === 'ReturnType' && args[0] && ts.isTypeQueryNode(args[0])) {
          const sym2 = resolveAlias(checker.getSymbolAtLocation(args[0].exprName));
          const fns = (sym2?.declarations ?? []).filter((d) => ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)).concat((sym2?.declarations ?? []).filter((d) => ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))).map((d) => d.initializer));
          const typed = fns.find((d) => d.type);
          if (fns.length > 0 && !typed) fail('ReturnType<typeof f> of a function with an INFERRED return type');
          if (typed) { ctx.flags.add('ReturnType<typeof f> read by f\'s declared return type'); return typeOfTypeNode(typed.type, ctx, depth + 1); }
        }
        if (name === 'InstanceType' && args[0] && ts.isTypeQueryNode(args[0])) { const t = typeOfTypeNode(args[0], ctx, depth + 1); if (t.k === 'static') return obj(t.decls); }
        fail(`lib type ${name}${args.length ? '<…>' : ''} (its members are generic or built in)`);
      }
      const structural = ds.filter((d) => ts.isClassDeclaration(d) || ts.isInterfaceDeclaration(d));
      if (structural.length > 0) return obj(structural);
      const alias = ds.find(ts.isTypeAliasDeclaration);
      if (alias) {
        // A wrapper from a library that stands for its argument (jest-mock-extended, typeorm).
        if (alias.getSourceFile().fileName.includes('/node_modules/') && WRAPPERS_SAME.has(name) && args[0]) { ctx.flags.add(`library wrapper ${name}<X> read as X`); return typeOfTypeNode(args[0], ctx, depth + 1); }
        ctx.flags.add('type alias followed');
        return typeOfTypeNode(alias.type, ctx, depth + 1);
      }
      if (ds.some(ts.isEnumDeclaration)) fail('enum type');
      fail(`type name declared as ${SK[ds[0].kind]}`);
    }
    if (node.kind >= SK.FirstKeyword && node.kind <= SK.LastKeyword) fail(`annotated ${ts.tokenToString(node.kind)}`);
    fail(`computed type (${SK[node.kind]})`);
  }
  function typeOfThis(node, ctx) {
    const c = thisContainer(node);
    if (!c || ts.isSourceFile(c)) fail('`this` outside any function');
    const tp = c.parameters ? thisParamOf(c) : null;
    if (tp) { ctx.flags.add('`this` parameter'); return typeOfTypeNode(tp.type, ctx); }
    if (ts.isClassLike(c.parent)) return isStatic(c) || ts.isClassStaticBlockDeclaration(c) ? { k: 'static', decls: [c.parent] } : obj([c.parent]);
    if (ts.isInterfaceDeclaration(c.parent)) return obj([c.parent]);
    if (ts.isObjectLiteralExpression(c.parent)) { ctx.flags.add('`this` of an object literal'); return obj([c.parent]); }
    if (ts.isPropertyAssignment(c.parent) && ts.isObjectLiteralExpression(c.parent.parent)) { ctx.flags.add('`this` of an object literal'); return obj([c.parent.parent]); }
    fail('`this` in a function with no class and no `this` parameter (contextual `this`)');
  }
  /** The type a declaration gives the name it declares, read as a value. */
  function typeOfDeclaration(d, ctx, depth = 0) {
    if (depth > 80) fail('declaration chain too long');
    if (ts.isClassDeclaration(d) || ts.isClassExpression(d)) return { k: 'static', decls: [d] };
    if (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d) || ts.isMethodSignature(d) || ts.isArrowFunction(d) || ts.isFunctionExpression(d)) return { k: 'func', decls: [d] };
    if (ts.isSourceFile(d) || ts.isModuleDeclaration(d) || ts.isNamespaceImport(d)) return { k: 'module', sym: checker.getSymbolAtLocation(ts.isSourceFile(d) ? d : d.name) ?? d.symbol };
    if (ts.isEnumDeclaration(d)) fail('enum');
    if (ts.isParameter(d)) {
      if (ts.isIdentifier(d.name) && d.type) return typeOfTypeNode(d.type, ctx, depth + 1);
      if (!ts.isIdentifier(d.name)) fail('destructured parameter');
      if (d.initializer) return typeOfExpr(d.initializer, ctx, depth + 1);
      const fn = d.parent;
      fail((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? 'un-annotated parameter of a callback or function expression (contextual type)' : 'un-annotated parameter');
    }
    if (ts.isVariableDeclaration(d)) {
      if (d.type) return typeOfTypeNode(d.type, ctx, depth + 1);
      if (ts.isCatchClause(d.parent)) fail('catch variable');
      const loop = d.parent.parent;
      if (ts.isForOfStatement(loop)) {
        const t = typeOfExpr(loop.expression, ctx, depth + 1);
        if (t.k === 'array') { ctx.flags.add('element of a declared array'); return t.el(); }
        fail(`for-of over something not declared an array (${t.k})`);
      }
      if (ts.isForInStatement(loop)) fail('for-in variable');
      if (!d.initializer) fail('variable with no annotation and no initializer (assigned later)');
      return typeOfExpr(d.initializer, ctx, depth + 1);
    }
    if (ts.isPropertyDeclaration(d) || ts.isPropertySignature(d)) {
      if (d.type) return typeOfTypeNode(d.type, ctx, depth + 1);
      if (d.initializer) return typeOfExpr(d.initializer, ctx, depth + 1);
      fail('field with no annotation and no initializer');
    }
    if (ts.isGetAccessorDeclaration(d)) {
      if (d.type) return typeOfTypeNode(d.type, ctx, depth + 1);
      fail('getter with an inferred return type');
    }
    if (ts.isPropertyAssignment(d)) return typeOfExpr(d.initializer, ctx, depth + 1);
    if (ts.isShorthandPropertyAssignment(d)) {
      const s = checker.getShorthandAssignmentValueSymbol(d);
      const vd = resolveAlias(s)?.valueDeclaration;
      if (vd) return typeOfDeclaration(vd, ctx, depth + 1);
      fail('shorthand property of something unresolved');
    }
    if (ts.isBindingElement(d)) {
      const pattern = d.parent;
      if (!ts.isObjectBindingPattern(pattern) || d.dotDotDotToken) fail('array or rest destructuring');
      const holder = pattern.parent;
      const key = d.propertyName ?? d.name;
      if (!ts.isIdentifier(key)) fail('nested or computed destructuring');
      ctx.flags.add('destructured from a declared type');
      let from;
      if (ts.isParameter(holder) || ts.isVariableDeclaration(holder)) {
        if (holder.type) from = typeOfTypeNode(holder.type, ctx, depth + 1);
        else if (holder.initializer) from = typeOfExpr(holder.initializer, ctx, depth + 1);
        else if (ts.isParameter(holder)) fail('destructured from an un-annotated parameter (contextual type)');
        else if (ts.isForOfStatement(holder.parent.parent)) {
          const t = typeOfExpr(holder.parent.parent.expression, ctx, depth + 1);
          if (t.k !== 'array') fail(`for-of over something not declared an array (${t.k})`);
          from = t.el();
        } else fail('destructured from a variable with no annotation and no initializer');
      } else if (ts.isBindingElement(holder)) from = typeOfDeclaration(holder, ctx, depth + 1);
      else fail('nested destructuring');
      if (from.k === 'promise') fail('destructured from a Promise');
      return typeOfMember(from, key.text, ctx, depth + 1);
    }
    if (ts.isExportAssignment(d)) return typeOfExpr(d.expression, ctx, depth + 1);
    if (ts.isEnumMember(d)) fail('enum member');
    fail(`declaration kind ${SK[d.kind]}`);
  }
  function typeOfExpr(e, ctx, depth = 0) {
    if (depth > 80) fail('expression chain too long');
    if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)) return typeOfExpr(e.expression, ctx, depth);
    if (ts.isNonNullExpression(e)) return typeOfExpr(e.expression, ctx, depth);
    if (ts.isAsExpression(e) || ts.isTypeAssertionExpression(e)) {
      if (ts.isTypeReferenceNode(e.type) && e.type.typeName.getText() === 'const') return typeOfExpr(e.expression, ctx, depth);
      if (e.type.kind === SK.AnyKeyword || e.type.kind === SK.UnknownKeyword) fail('cast to any/unknown');
      ctx.flags.add('`as T` cast read as T');
      return typeOfTypeNode(e.type, ctx, depth + 1);
    }
    if (e.kind === SK.ThisKeyword) return typeOfThis(e, ctx);
    if (e.kind === SK.SuperKeyword) {
      const t = typeOfThis(e, ctx);
      const parents = t.decls.flatMap((c) => parentTypes(c, ctx, t.k === 'static')).map((p) => p.t);
      if (parents.length === 0) fail('super with no resolvable parent');
      return t.k === 'static' ? { k: 'static', decls: parents.flatMap((p) => p.decls) } : obj(parents.flatMap((p) => p.decls));
    }
    if (ts.isIdentifier(e)) {
      const sym = resolveAlias(checker.getSymbolAtLocation(e));
      const d = sym?.valueDeclaration ?? sym?.declarations?.[0];
      if (!d) fail('name the compiler binds to nothing');
      if (program.isSourceFileDefaultLibrary(d.getSourceFile())) fail(`global of the ts lib (${e.text})`);
      const fns = (sym.declarations ?? []).filter(ts.isFunctionDeclaration);
      if (fns.length > 0) return { k: 'func', decls: fns };
      return typeOfDeclaration(d, ctx, depth + 1);
    }
    if (ts.isPropertyAccessExpression(e)) return typeOfMember(typeOfExpr(e.expression, ctx, depth + 1), e.name.text, ctx, depth + 1);
    if (ts.isElementAccessExpression(e)) {
      const t = typeOfExpr(e.expression, ctx, depth + 1);
      if (t.k === 'array') { ctx.flags.add('element of a declared array'); return t.el(); }
      fail('element access on something not declared an array');
    }
    if (ts.isNewExpression(e)) {
      const t = typeOfExpr(e.expression, ctx, depth + 1);
      if (t.k === 'static') return obj(t.decls);
      fail('`new` of something that is not a declared class');
    }
    if (ts.isAwaitExpression(e)) {
      const t = typeOfExpr(e.expression, ctx, depth + 1);
      return t.k === 'promise' ? t.inner() : t;
    }
    if (ts.isCallExpression(e)) {
      if (e.expression.kind === SK.ImportKeyword) {
        const sym = e.arguments[0] ? checker.getSymbolAtLocation(e.arguments[0]) : undefined;
        if (!sym) fail('import() of something unresolved');
        ctx.flags.add('dynamic import()');
        return { k: 'promise', inner: () => ({ k: 'module', sym }) };
      }
      const f = typeOfExpr(e.expression, ctx, depth + 1);
      if (f.k !== 'func') fail(`call of something not declared a function (${f.k})`);
      if (f.decls.length > 1) ctx.flags.add('overloaded: first declared return type');
      const withType = f.decls.find((d) => d.type);
      if (!withType) fail('call whose callee has an INFERRED return type');
      // A return type that IS the callee's own type parameter (`get<T>(type: Constructable<T>): T`)
      // is declared by nothing. The call may still name the type: `mock<Logger>()`, `Container.get(Logger)`.
      const own = (withType.typeParameters ?? []).map((p) => p.name.text);
      let rt = withType.type;
      let promised = false;
      if (ts.isTypeReferenceNode(rt) && ts.isIdentifier(rt.typeName) && rt.typeName.text === 'Promise' && rt.typeArguments?.[0]) { rt = rt.typeArguments[0]; promised = true; }
      if (ts.isUnionTypeNode(rt)) { const rest = rt.types.filter((t) => !isNullish(t)); if (rest.length === 1) rt = rest[0]; }
      if (ts.isTypeReferenceNode(rt) && ts.isIdentifier(rt.typeName) && own.includes(rt.typeName.text)) {
        const name = rt.typeName.text;
        const explicit = e.typeArguments?.[own.indexOf(name)];
        let got = null;
        if (explicit) { got = typeOfTypeNode(explicit, ctx, depth + 1); ctx.flags.add('GENERIC STEP: the explicit type argument of the call is the type (f<X>())'); }
        else {
          withType.parameters.forEach((param, i) => {
            if (got || !param.type || !e.arguments[i]) return;
            let mentions = false;
            const look = (n) => { if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && n.typeName.text === name) mentions = true; ts.forEachChild(n, look); };
            look(param.type);
            if (!mentions) return;
            const exact = ts.isTypeReferenceNode(param.type) && ts.isIdentifier(param.type.typeName) && param.type.typeName.text === name;
            try {
              const at = typeOfExpr(e.arguments[i], { flags: new Set(), links: [], blocked: new Set() }, depth + 1);
              if (at.k === 'static') got = exact ? at : obj(at.decls);
            } catch (x) { if (!(x instanceof Fail)) throw x; }
          });
          if (got) ctx.flags.add('GENERIC STEP: the class passed as an argument is the type (Container.get(X))');
        }
        if (!got) fail('call whose declared return type is its own type parameter, and the call names no class for it (generic)');
        return promised ? { k: 'promise', inner: () => got } : got;
      }
      return typeOfTypeNode(withType.type, ctx, depth + 1);
    }
    if (ts.isObjectLiteralExpression(e)) { ctx.flags.add('object literal'); return obj([e]); }
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { k: 'func', decls: [e] };
    if (ts.isClassExpression(e)) return { k: 'static', decls: [e] };
    if (ts.isConditionalExpression(e) || ts.isBinaryExpression(e)) fail('conditional or binary expression (a ?? b, a || b, c ? a : b)');
    if (ts.isArrayLiteralExpression(e)) fail('array literal');
    fail(`expression kind ${SK[e.kind]}`);
  }
  /** The classes or interfaces a class or interface declaration extends, each as a type. */
  function parentTypes(decl, ctx, wantStatic) {
    const out = [];
    for (const clause of decl.heritageClauses ?? []) {
      if (clause.token !== SK.ExtendsKeyword) continue;
      for (const t of clause.types) {
        const fromSf = decl.getSourceFile();
        if (ts.isClassLike(decl) && !ts.isIdentifier(t.expression) && !ts.isPropertyAccessExpression(t.expression)) {
          ctx.blocked.add(ts.isCallExpression(t.expression) ? 'a class on the way extends a call (mixin)' : `a class on the way extends an expression (${SK[t.expression.kind]})`);
          continue;
        }
        try {
          let r;
          if (ts.isClassLike(decl)) {
            const sym = resolveAlias(checker.getSymbolAtLocation(t.expression));
            const classes = (sym?.declarations ?? []).filter((d) => ts.isClassDeclaration(d) || ts.isInterfaceDeclaration(d));
            if (classes.length === 0) {
              const vd = sym?.valueDeclaration;
              ctx.blocked.add(vd && ts.isVariableDeclaration(vd) ? 'a class on the way extends a constant (a class expression or a mixin result)' : 'a class on the way extends something unresolved');
              continue;
            }
            r = obj(classes);
          } else {
            r = typeOfTypeNode(t, ctx, 1);
          }
          if (r.k !== 'obj') continue;
          const d = r.decls[0];
          const many = !ts.isClassLike(decl) && clause.types.length > 1 ? ', one of two or more the interface extends' : '';
          const link = `${ts.isClassLike(decl) ? 'class' : 'interface'} extends ${t.typeArguments?.length ? 'generic ' : ''}${kindOfTypeSymbol(resolveAlias(checker.getSymbolAtLocation(t.expression))).toUpperCase().replace('CLASS', 'class').replace(/^INTERFACE$/, 'interface')} (${mannerOf(t.expression)}, ${whereOf(d, fromSf)}${many})`;
          out.push({ t: wantStatic ? { k: 'static', decls: r.decls.filter(ts.isClassLike) } : r, link });
        } catch (e) { if (!(e instanceof Fail)) throw e; ctx.blocked.add(`a parent is ${e.reason}`); }
      }
    }
    return out;
  }
  const nameIs = (m, name) => m.name && memberName(m) === name;
  /** The declarations of member `name` in a type, nearest first; `hops` says how far up. */
  function lookup(t, name, ctx, depth = 0, seen = new Set(), path = []) {
    if (depth > 12) return [];
    if (t.k === 'union') return t.alts.flatMap((a) => { try { return lookup(a, name, ctx, depth, seen, path); } catch (e) { if (e instanceof Fail) return []; throw e; } });
    if (t.k === 'module') {
      const target = t.sym && (t.sym.flags & ts.SymbolFlags.Alias ? resolveAlias(t.sym) : t.sym);
      const ex = target ? checker.getExportsOfModule(target).find((s) => s.name === name) : undefined;
      const r = resolveAlias(ex);
      return (r?.declarations ?? []).map((d) => ({ d, hops: 0, via: 'export of a module or namespace', path }));
    }
    if (t.k === 'promise') fail('member of a Promise (not awaited): a lib method');
    if (t.k === 'array') fail('member of an array: a lib method');
    if (t.k === 'func') fail('member of a function');
    if (t.k !== 'obj' && t.k !== 'static') fail(`member of ${t.k}`);
    const wantStatic = t.k === 'static';
    const own = [];
    for (const decl of t.decls) {
      if (seen.has(decl)) continue;
      seen.add(decl);
      if (ts.isClassLike(decl)) {
        for (const m of decl.members) {
          if (ts.isConstructorDeclaration(m)) {
            if (!wantStatic) for (const p of m.parameters) if (ts.isIdentifier(p.name) && p.name.text === name && p.modifiers?.some((x) => [SK.PrivateKeyword, SK.PublicKeyword, SK.ProtectedKeyword, SK.ReadonlyKeyword].includes(x.kind))) own.push({ d: p, hops: depth, via: 'class', path });
            continue;
          }
          if (nameIs(m, name) && isStatic(m) === wantStatic) own.push({ d: m, hops: depth, via: ts.isClassExpression(decl) ? 'class expression' : 'class', path });
        }
        // An interface merged with the class declares instance members too.
        if (!wantStatic && decl.symbol) for (const other of decl.symbol.declarations ?? []) {
          if (ts.isInterfaceDeclaration(other)) for (const m of other.members) if (nameIs(m, name)) own.push({ d: m, hops: depth, via: 'interface merged with the class', path });
        }
      } else if (ts.isInterfaceDeclaration(decl)) {
        for (const other of decl.symbol?.declarations ?? [decl]) {
          if (ts.isInterfaceDeclaration(other)) for (const m of other.members) if (nameIs(m, name)) own.push({ d: m, hops: depth, via: 'interface', path });
          // A class of the interface's name: the two are one type.
          if (ts.isClassDeclaration(other) && !wantStatic) for (const m of other.members) if (!ts.isConstructorDeclaration(m) && nameIs(m, name) && !isStatic(m)) own.push({ d: m, hops: depth, via: 'class merged with the interface', path });
        }
      } else if (ts.isTypeLiteralNode(decl)) {
        for (const m of decl.members) if (nameIs(m, name)) own.push({ d: m, hops: depth, via: 'object type literal', path });
      } else if (ts.isObjectLiteralExpression(decl)) {
        for (const m of decl.properties) if (m.name && nameIs(m, name)) own.push({ d: m, hops: depth, via: 'object literal', path });
      }
    }
    if (own.length > 0) return own;
    const up = [];
    for (const decl of t.decls) {
      const all = ts.isInterfaceDeclaration(decl) ? (decl.symbol?.declarations ?? [decl]).filter((d) => ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) : ts.isClassLike(decl) ? [decl, ...(decl.symbol?.declarations ?? []).filter(ts.isInterfaceDeclaration)] : [];
      for (const one of all) for (const parent of parentTypes(one, ctx, wantStatic)) up.push(...lookup(parent.t, name, ctx, depth + 1, seen, [...path, parent.link]));
    }
    return up;
  }
  function typeOfMember(t, name, ctx, depth) {
    const hits = lookup(t, name, ctx);
    if (hits.length === 0) fail(ctx.blocked.size > 0 ? `member not found by declarations: ${[...ctx.blocked][0]}` : 'member not found on the declared type (index signature, lib or node_modules parent, or a wider declared type)');
    if (hits.length > 1 && hits.some((h) => !ts.isSetAccessorDeclaration(h.d))) hits.splice(0, hits.length, ...hits.filter((h) => !ts.isSetAccessorDeclaration(h.d)));
    if (hits[0].hops > 0) { ctx.flags.add('a member on the way is inherited'); ctx.links.push(...hits[0].path); }
    const fns = hits.map((h) => h.d).filter((d) => ts.isMethodDeclaration(d) || ts.isMethodSignature(d) || ts.isFunctionDeclaration(d));
    if (fns.length > 0) return { k: 'func', decls: fns };
    return typeOfDeclaration(hits[0].d, ctx, depth + 1);
  }
  const funcKeyDecl = (d) => ((ts.isArrowFunction(d) || ts.isFunctionExpression(d)) && ts.isVariableDeclaration(d.parent) && d.parent.initializer === d ? d.parent : d);
  /** The declarations a call reaches, by declarations alone. */
  function declaredCallees(call, ctx) {
    const callee = calleeOf(call);
    if (ts.isNewExpression(call)) {
      const t = typeOfExpr(callee, ctx);
      if (t.k !== 'static') fail('`new` of something that is not a declared class');
      const ctors = t.decls.flatMap((c) => c.members.filter(ts.isConstructorDeclaration));
      const ctor = ctors.find((c) => c.body) ?? ctors[0];
      return { decls: ctor ? [ctor] : t.decls, where: 'the class named' };
    }
    if (ts.isIdentifier(callee)) {
      const t = typeOfExpr(callee, ctx);
      if (t.k !== 'func') fail(`a name that is not declared a function (${t.k})`);
      return { decls: t.decls.map(funcKeyDecl), where: 'the function named' };
    }
    const t = typeOfExpr(callee.expression, ctx);
    const hits = lookup(t, callee.name.text, ctx);
    if (hits.length === 0) fail(ctx.blocked.size > 0 ? `member not found by declarations: ${[...ctx.blocked][0]}` : 'member not found on the declared type (index signature, lib or node_modules parent, or a wider declared type)');
    const h = hits[0];
    if (h.hops > 0) ctx.links.push(...h.path);
    const where = h.hops === 0 ? `m declared on the receiver's own ${h.via}` : `m inherited, ${h.hops} extends link${h.hops > 1 ? 's' : ''} up: ${h.path.join(' -> ')}`;
    return { decls: hits.map((x) => x.d), where, hops: h.hops, receiver: t };
  }

  // ---- classify -----------------------------------------------------------------------------
  const calleeDesc = (decl, fromSf) => {
    const kind = ts.isConstructorDeclaration(decl) ? 'constructor'
      : ts.isClassDeclaration(decl) ? 'class (no constructor declared)'
      : ts.isMethodSignature(decl) ? 'interface method'
      : ts.isMethodDeclaration(decl) ? (ts.isInterfaceDeclaration(decl.parent) ? 'interface method' : `${decl.modifiers?.some((m) => m.kind === SK.AbstractKeyword) ? 'abstract ' : ''}${isStatic(decl) ? 'static ' : ''}class method`)
      : ts.isGetAccessorDeclaration(decl) || ts.isSetAccessorDeclaration(decl) ? (ts.isInterfaceDeclaration(decl.parent) ? 'interface accessor' : 'class accessor (a getter that returns a function)')
      : ts.isFunctionDeclaration(decl) ? 'function'
      : ts.isVariableDeclaration(decl) ? 'constant holding a function'
      : ts.isInterfaceDeclaration(decl) ? 'interface (call signature)' : ts.isTypeAliasDeclaration(decl) ? 'type alias' : SK[decl.kind];
    return { kind, where: whereOf(decl, fromSf) };
  };
  const exprShape = (e) => {
    if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)) return exprShape(e.expression);
    if (ts.isNonNullExpression(e)) return `${exprShape(e.expression)}!`;
    if (ts.isAsExpression(e) || ts.isTypeAssertionExpression(e)) return `(${exprShape(e.expression)} as T)`;
    if (e.kind === SK.ThisKeyword) return 'this';
    if (e.kind === SK.SuperKeyword) return 'super';
    if (ts.isIdentifier(e)) return 'a';
    if (ts.isPropertyAccessExpression(e)) return `${exprShape(e.expression)}${e.questionDotToken ? '?' : ''}.b`;
    if (ts.isElementAccessExpression(e)) return `${exprShape(e.expression)}[i]`;
    if (ts.isCallExpression(e)) return e.expression.kind === SK.ImportKeyword ? 'import()' : `${exprShape(e.expression)}()`;
    if (ts.isNewExpression(e)) return 'new X()';
    if (ts.isAwaitExpression(e)) return `(await ${exprShape(e.expression)})`;
    if (ts.isConditionalExpression(e) || ts.isBinaryExpression(e)) return '(a ?? b)';
    return SK[e.kind];
  };
  const rootOf = (e) => { let n = e; for (;;) { if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isAsExpression(n) || ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n) || ts.isAwaitExpression(n)) n = n.expression; else return n; } };
  const inDecorator = (node) => { for (let n = node.parent; n && !ts.isSourceFile(n); n = n.parent) if (ts.isDecorator(n)) return true; return false; };

  function fieldDesc(access, fromSf) {
    // The field as the compiler has it, to describe it even where the declared walk cannot find it.
    const sym = checker.getSymbolAtLocation(access.name);
    const d = sym?.valueDeclaration ?? sym?.declarations?.[0];
    if (!d) return { root: 'field the compiler binds to nothing', detail: '' };
    const c = thisContainer(access);
    const cls = c && ts.isClassLike(c.parent) ? c.parent : null;
    const owner = ts.isParameter(d) ? d.parent.parent : d.parent;
    const whose = cls === null || (c.parameters && thisParamOf(c)) ? 'a member of the `this` type,' : owner === cls ? 'own' : ts.isClassLike(owner) ? 'INHERITED' : ts.isInterfaceDeclaration(owner) ? 'of an interface merged with the class,' : 'elsewhere';
    const deco = ts.canHaveDecorators(d) && (ts.getDecorators(d) ?? []).length > 0 ? ', decorated' : '';
    const what = ts.isParameter(d) ? `constructor parameter property${accessMods(d) ? '' : ' WITH `readonly` ONLY (no accessibility modifier, so the resolver does not bind it)'}${deco}: ${d.type ? annShape(d.type, d.getSourceFile()) : 'un-annotated'}`
      : ts.isPropertyDeclaration(d) || ts.isPropertySignature(d) ? (d.type ? `${isStatic(d) ? 'static ' : ''}field annotated${deco}: ${annShape(d.type, d.getSourceFile())}` : d.initializer ? `${isStatic(d) ? 'static ' : ''}field un-annotated${deco}: ${initShape(d.initializer)}` : `field with no annotation and no initializer${deco}`)
      : ts.isGetAccessorDeclaration(d) ? `getter, ${d.type ? `declared: ${annShape(d.type, d.getSourceFile())}` : 'inferred return'}`
      : ts.isSetAccessorDeclaration(d) ? 'accessor' : ts.isMethodDeclaration(d) || ts.isMethodSignature(d) ? 'method read as a value' : SK[d.kind];
    void fromSf;
    return { root: `${whose} ${what.split(':')[0]}`, detail: what.includes(':') ? what.slice(what.indexOf(':') + 2) : '', factory: (ts.isPropertyDeclaration(d) && !d.type && d.initializer) ? factoryOf(d.initializer) : null };
  }

  /** Where the call sits, when that alone keeps the resolver from reading it (MAST_SPEC §10.3.1: only top-level classes are read). */
  function contextOf(call) {
    const seen = new Set();
    if (call.typeArguments?.length) {
      const up = call.parent;
      if (ts.isPrefixUnaryExpression(up) || ts.isVoidExpression(up) || ts.isTypeOfExpression(up) || ts.isDeleteExpression(up)) return 'a call with type arguments under a prefix operator (`!f<T>()`, `void f<T>()`): tree-sitter-typescript 0.23.2 reads the operator into the callee';
      let hasImportType = false;
      const look = (n) => { if (ts.isImportTypeNode(n)) hasImportType = true; ts.forEachChild(n, look); };
      call.typeArguments.forEach(look);
      if (hasImportType) return 'a call with `typeof import()` in its type arguments: tree-sitter-typescript 0.23.2 reads it as comparisons';
    }
    for (let n = call.parent; n; n = n.parent) {
      const key = ts.isVariableStatement(n) || ts.isSourceFile(n) ? null : keyOfDecl(n);
      if (key !== null && declared.has(key)) {
        if (ts.isVariableDeclaration(n) && !(n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)))) seen.add('in the initializer of a top-level constant that is not a function (the caller key is a type or a function of the same name)');
        break;
      }
    }
    for (let n = call.parent; n && !ts.isSourceFile(n); n = n.parent) {
      if (ts.isHeritageClause(n)) seen.add('in the `extends` clause of a class');
      else if (ts.isClassLike(n) && !isTopLevel(n)) seen.add('inside a class that is not top-level (declared in a function body, or a class expression)');
      else if (ts.isDecorator(n)) seen.add('in a decorator');
      else if (ts.isClassStaticBlockDeclaration(n)) seen.add('in a static block');
      else if (ts.isModuleDeclaration(n)) seen.add('inside a namespace');
    }
    for (const c of ['inside a class that is not top-level (declared in a function body, or a class expression)', 'in the `extends` clause of a class', 'in the initializer of a top-level constant that is not a function (the caller key is a type or a function of the same name)', 'inside a namespace', 'in a static block', 'in a decorator']) if (seen.has(c)) return c;
    return '';
  }
  /** A type written as one name (with or without type arguments) that is a class or an interface of the corpus. */
  function simpleNamed(typeNode) {
    if (!typeNode || !ts.isTypeReferenceNode(typeNode) || !ts.isIdentifier(typeNode.typeName)) return false;
    const sym = resolveAlias(checker.getSymbolAtLocation(typeNode.typeName));
    const ds = sym?.declarations ?? [];
    return ds.length > 0 && ds.every((d) => (ts.isClassDeclaration(d) || ts.isInterfaceDeclaration(d)) && isTopLevel(d) && !d.getSourceFile().fileName.includes('/node_modules/') && !d.getSourceFile().isDeclarationFile);
  }
  const classNamed = (e) => ts.isIdentifier(e) && (resolveAlias(checker.getSymbolAtLocation(e))?.declarations ?? []).some((d) => ts.isClassDeclaration(d) && isTopLevel(d));
  /**
   * Whether a rule of MAST_SPEC §10.3.1 reads this receiver as it is written, judged here
   * from the syntax and NOT by running mast. True means this script has no explanation for
   * the missing edge; those pairs are the residue to read by hand.
   */
  function ruleSeemsToApply(call, shape, held) {
    const callee = calleeOf(call);
    if (held) return false; // the name holds the function: a constant that is not a function has no symbol
    if (shape === 'f()' || shape === 'new X()') {
      if (!ts.isIdentifier(callee)) return false;
      const sym0 = checker.getSymbolAtLocation(callee);
      const d0 = sym0?.declarations?.[0];
      if (!d0) return false;
      if (sym0.flags & ts.SymbolFlags.Alias) return ts.isImportSpecifier(d0) || ts.isImportClause(d0);
      return (ts.isFunctionDeclaration(d0) || ts.isClassDeclaration(d0)) ? isTopLevel(d0) : ts.isVariableDeclaration(d0) && ts.isVariableStatement(d0.parent.parent) && isTopLevel(d0.parent.parent);
    }
    const recv = callee.expression;
    const inPlainClass = (node) => { const c = thisContainer(node); return c && !ts.isSourceFile(c) && !(c.parameters && thisParamOf(c)) && ts.isClassDeclaration(c.parent) && isTopLevel(c.parent) ? c : null; };
    if (shape === 'this.m()') { const c = thisContainer(recv); if (c && c.parameters && thisParamOf(c)) return simpleNamed(thisParamOf(c).type) && !/^A /.test(thisParamHolder(c)); return inPlainClass(recv) !== null; }
    if (shape === 'this.field.m()') {
      const c = inPlainClass(recv.expression);
      if (!c) return false;
      const sym = checker.getSymbolAtLocation(recv.name);
      const d = sym?.valueDeclaration;
      if (!d) return false;
      const owner = ts.isParameter(d) ? d.parent.parent : d.parent;
      if (ts.isParameter(d) && !accessMods(d)) return false;
      return owner === c.parent && (ts.isPropertyDeclaration(d) || ts.isParameter(d)) && simpleNamed(d.type) && isStatic(d) === isStatic(c);
    }
    if (shape === 'ident.m()') {
      const sym0 = checker.getSymbolAtLocation(recv);
      const d0 = sym0?.declarations?.[0];
      if (!d0) return false;
      if (sym0.flags & ts.SymbolFlags.Alias) return ts.isNamespaceImport(d0) || classNamed(recv);
      if (ts.isClassDeclaration(d0)) return isTopLevel(d0);
      if (ts.isParameter(d0)) return ts.isIdentifier(d0.name) && simpleNamed(d0.type) && !(ts.isConstructorDeclaration(d0.parent) && accessMods(d0));
      if (ts.isVariableDeclaration(d0)) return !d0.type && d0.initializer !== undefined && ts.isNewExpression(skip(d0.initializer)) && classNamed(skip(d0.initializer).expression);
    }
    return false;
  }

  const records = [];
  const shapeMismatch = [];
  for (const [pair, entry] of found) {
    const call = entry.node;
    const sf = call.getSourceFile();
    const shape = shapeOf(call);
    const sameFile = (() => { const [a, b] = pair.split(' > '); return a.slice(0, a.lastIndexOf(':')) === b.slice(0, b.lastIndexOf(':')); })();
    const myShape = `call written as ${shape}, ${sameFile ? 'same file' : 'other file'}`;
    if (job.shapes[pair] !== myShape) shapeMismatch.push({ pair, card: job.shapes[pair], here: myShape });
    const callee = calleeOf(call);
    let desc;
    if (shape === 'this.m()') { const t = thisDesc(callee.expression); desc = { root: t.detail ? `${t.root}: ${t.detail}` : t.root, detail: '' }; }
    else if (shape === 'super.m()') desc = { root: 'super', detail: '' };
    else if (shape === 'this.field.m()') { const t = thisDesc(callee.expression.expression); const f = fieldDesc(callee.expression, sf); desc = { root: t.root.startsWith('class, instance') ? f.root : `${t.root}${t.detail ? ` (${t.detail})` : ''}; ${f.root}`, detail: f.detail, factory: f.factory }; }
    else if (shape === 'ident.m()') desc = identDesc(callee.expression);
    else if (shape === 'expr.m()') {
      const r = rootOf(callee.expression);
      const rd = r.kind === SK.ThisKeyword ? 'this' : ts.isIdentifier(r) ? identDesc(r).root : ts.isNewExpression(r) ? 'new X()' : SK[r.kind];
      desc = { root: exprShape(callee.expression), detail: `root: ${rd}` };
    } else if (shape === 'f()' || shape === 'new X()') {
      const id = ts.isIdentifier(callee) ? callee : null;
      const d = id ? identDesc(id) : { root: `callee written as ${exprShape(callee)}`, detail: `root: ${ts.isIdentifier(rootOf(callee)) ? identDesc(rootOf(callee)).root : SK[rootOf(callee).kind]}` };
      const td = entry.targetDecl;
      const n = (td.symbol?.declarations ?? [td]).length;
      const extra = id ? `; bound by: ${bindingChain(id)}; target has ${n} declaration${n > 1 ? 's' : ''}${td.getSourceFile().isDeclarationFile ? ', in a .d.ts' : ''}${td.modifiers?.some((m) => m.kind === SK.DeclareKeyword) ? ', declare' : ''}` : '';
      desc = { root: `${d.root}${entry.held ? ' [reached by the signature of what the name holds]' : ''}${inDecorator(call) ? ' [decorator]' : ''}`, detail: `${d.detail}${extra}`, factory: d.factory };
    } else desc = { root: SK[callee.kind], detail: '' };

    const ctx = { flags: new Set(), links: [], blocked: new Set() };
    let verdict; let reason;
    try {
      const got = declaredCallees(call, ctx);
      const keys = new Set(got.decls.map(targetKeyOfDecl));
      if (keys.has(entry.target)) { verdict = 'declared'; reason = got.where; }
      else { verdict = 'declarations lead elsewhere'; reason = `to ${got.decls[0] ? calleeDesc(got.decls[0], sf).kind : 'nothing'} (${got.where}); the compiler narrowed, inferred or overloaded`; }
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      verdict = 'needs inference'; reason = e.reason;
    }
    if (verdict === 'declared' && [...ctx.flags].some((f) => f.startsWith('GENERIC STEP'))) verdict = 'declared, plus a generic step read off the call';
    const context = contextOf(call);
    const ruleApplies = verdict === 'declared' && (context === '' || context === 'in a decorator') && ruleSeemsToApply(call, shape, entry.held)
      && [...ctx.flags].every((f) => f === 'a member on the way is inherited' || f === '`this` parameter' || f === 'overloaded: first declared return type')
      && !ctx.links.some((l) => l.includes('one of two or more'));
    const line = sf.getLineAndCharacterOfPosition(call.getStart(sf)).line + 1;
    const cd = calleeDesc(entry.targetDecl, sf);
    records.push({
      pair, card_shape: job.shapes[pair], sites: entry.sites,
      at: `${rel(sf.fileName)}:${line}`,
      text: call.getText(sf).replace(/\s+/g, ' ').slice(0, 110),
      root: desc.root, detail: desc.detail ?? '',
      verdict, reason, context, rule_seems_to_apply: ruleApplies,
      flags: [...ctx.flags].sort(), links: ctx.links.slice(0, 6),
      callee: cd,
      shared_key: /@\d+$/.test(entry.target) || /@\d+ > /.test(pair),
      factory: verdict === 'needs inference' && desc.factory ? desc.factory : null,
    });
  }
  const missing = job.pairs.filter((p) => !found.has(p));
  writeFileSync(job.out, JSON.stringify({ records, missing, shape_mismatch: shapeMismatch }));
}
