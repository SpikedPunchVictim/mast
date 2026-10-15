#!/usr/bin/env node
/**
 * Spike s23 for checker-widening: calls `recv.m()` whose receiver is DECLARED with a union
 * of two or more object types, and what storing one edge per member would give.
 *
 *   node union-receivers.mjs <corpus root> <graph.db> <s1 summary.json> <s1 work dir of cards> <scratch dir> <out dir>
 *
 *   e.g.  node union-receivers.mjs $T/n8n-ref $T/s22b/n8n/graph.db \
 *              ../s22-alias-receivers/n8n-80.json $T/s22b/work-n8n $T/s23 .
 *
 * A corpus scored as one project with one card (vscode) is run with
 *
 *   node union-receivers.mjs <corpus root> <graph.db> --single <tsconfig> <card.json[.gz]> <scratch dir> <out dir> [name]
 *
 *   e.g.  node union-receivers.mjs $T/vscode-ref $T/s22b/vscode/graph.db --single src/tsconfig.json \
 *              $T/s22b/vscode.json.gz $T/s23-vscode . vscode
 *
 * which scores every indexed TypeScript file, as `run-all.sh` does for it, and writes
 * `<name>.json` and `<name>-summary.txt`.
 *
 * Reads (never writes): the corpus, the graph.db (read-only), the s1 summary and the cards.
 * Writes: `<out dir>/n8n.json`, `<out dir>/summary.txt`; per-site records go to
 * `<scratch dir>/sites.jsonl`.
 *
 * Questions, written before the run:
 *   Q1  How many call sites have a receiver declared with a union of >= 2 object types
 *       (after `null` / `undefined` are taken out)? Inline, or behind a type alias?
 *   Q2  For how many does EVERY member declare `m` as a method in a file the index holds
 *       (the all-or-nothing rule)? How many targets (N) does a site then have?
 *   Q3  For those, is the set of declarations the members give the set the compiler names
 *       AT THE CALL? Where the compiler names fewer (the receiver was narrowed), the other
 *       edges would be scored wrong: how many sites, how many edges?
 *   Q4  How many of the 80-project union's lacking pairs would these edges supply?
 *
 * The declared type is read with the checker (`getTypeFromTypeNode` of the annotation), so
 * Q1 and Q2 are an UPPER BOUND on what a syntactic reader of the annotation reaches: an
 * alias of an alias, a generic alias, `Exclude<…>` all count here as the union they are.
 * A receiver is one of: `this` with a declared `this` parameter, a parameter, a variable
 * or a property (`this.f`, `x.f`) with a type annotation. Anything else is not counted.
 *
 * Q4 matches a site to a lacking pair by (file of the call, target `file:Owner.m`), not by
 * the scorecard's caller key, which is not rebuilt here. Two callers in one file calling
 * the same target are one match each; the count is of lacking PAIRS matched.
 *
 * The program is built as `graph-scorecard.mjs --workspace-src` builds it (the `paths`
 * block is copied from s20's `why-lacking.mjs`, which copied it from the scorecard).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const slugOf = (project) => project.replace(/[^A-Za-z0-9]+/g, '_') || 'root';

if (process.argv[2] === '--child') await child(JSON.parse(process.argv[3]));
else parent();

function parent() {
  const [rootArg, db, summaryPath, cardsDir, scratch, outDir, name = 'n8n'] = process.argv.slice(2);
  const single = summaryPath === '--single';
  if (!rootArg || !db || !summaryPath || !cardsDir || !scratch || !outDir) {
    console.error('usage: union-receivers.mjs <corpus root> <graph.db> <s1 summary.json> <cards dir> <scratch dir> <out dir>');
    process.exit(2);
  }
  const root = resolve(rootArg);
  const readCard = (path) => JSON.parse((path.endsWith('.gz') ? gunzipSync(readFileSync(path)) : readFileSync(path)).toString('utf8'));
  // `--single <tsconfig> <card>`: `cardsDir` is the tsconfig and `scratch`, `outDir`, `name` move one along.
  const [singleCard, scratchDir, out, outName] = single ? [scratch, outDir, name, process.argv[9] ?? 'corpus'] : [null, scratch, outDir, name];
  const projects = single ? [''] : JSON.parse(readFileSync(summaryPath, 'utf8')).projects.filter((p) => p.exit === 0).map((p) => p.project);

  mkdirSync(scratchDir, { recursive: true });
  const sitesPath = join(scratchDir, 'sites.jsonl');
  rmSync(sitesPath, { force: true });

  // The union of s1: lacking in some card, agreeing in none.
  const agree = new Set();
  const lacks = new Set();
  for (const project of projects) {
    const card = readCard(singleCard ?? join(cardsDir, `${slugOf(project)}.json`));
    const calls = card.items['edge: POTENTIAL_CALL'];
    for (const pair of calls.agree) agree.add(pair);
    for (const pair of calls.lacks) lacks.add(pair);
  }
  const unionLacks = [...lacks].filter((pair) => !agree.has(pair));
  // (file of the caller, target) -> lacking pairs
  const lacksByFileAndTarget = new Map();
  for (const pair of unionLacks) {
    const [from, to] = pair.split(' > ');
    const file = from.slice(0, from.indexOf(':'));
    const key = `${file} > ${to.replace(/@\d+$/, '')}`;
    lacksByFileAndTarget.set(key, [...(lacksByFileAndTarget.get(key) ?? []), pair]);
  }

  const failed = [];
  for (const project of projects) {
    const prefix = project === '' || project === '.' ? '' : `${project}/`;
    const job = { root, db: resolve(db), tsconfig: single ? cardsDir : join(project, 'tsconfig.json'), prefix, project, out: sitesPath };
    const run = spawnSync(process.execPath, [`--max-old-space-size=${single ? '14000' : '8000'}`, fileURLToPath(import.meta.url), '--child', JSON.stringify(job)], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (run.status !== 0) failed.push({ project, error: (run.stderr ?? '').trim().split('\n').slice(-2).join(' | ') });
  }

  // One record per site; a file can be in several programs, so a site is kept once.
  const sites = new Map();
  for (const line of existsSync(sitesPath) ? readFileSync(sitesPath, 'utf8').split('\n') : []) {
    if (line === '') continue;
    const site = JSON.parse(line);
    if (!sites.has(site.at)) sites.set(site.at, site);
  }
  const all = [...sites.values()];
  const count = (items, keyOf) => {
    const out = {};
    for (const item of items) out[keyOf(item)] = (out[keyOf(item)] ?? 0) + 1;
    return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
  };
  const whole = all.filter((s) => s.every_member_declares_an_indexed_method);
  const matched = new Set();
  const matchedWhenNotWhole = new Set();
  for (const site of all) {
    for (const target of site.member_targets) {
      for (const pair of lacksByFileAndTarget.get(`${site.file} > ${target}`) ?? []) {
        (site.every_member_declares_an_indexed_method ? matched : matchedWhenNotWhole).add(pair);
      }
    }
  }
  for (const pair of matched) matchedWhenNotWhole.delete(pair);
  const narrowed = whole.filter((s) => s.against_the_compiler === 'the compiler names fewer');
  const result = {
    spike: 'checker-widening s23-union-receivers',
    ran_at: new Date().toISOString(),
    projects: projects.length,
    projects_failed: failed,
    union_lacking_pairs: unionLacks.length,
    Q1_sites_with_a_union_receiver: all.length,
    Q1_by_how_the_union_is_written: count(all, (s) => s.written),
    Q1_by_what_the_receiver_is: count(all, (s) => s.receiver),
    Q2_sites_where_every_member_declares_an_indexed_method: whole.length,
    Q2_why_not_for_the_rest: count(all.filter((s) => !s.every_member_declares_an_indexed_method), (s) => s.why_not),
    Q2_sites_by_number_of_targets: count(whole, (s) => String(s.member_targets.length)),
    Q2_edges_that_would_be_stored_site_by_site: whole.reduce((n, s) => n + s.member_targets.length, 0),
    Q2_by_how_the_union_is_written: count(whole, (s) => s.written),
    Q3_against_the_compiler_at_the_call: count(whole, (s) => s.against_the_compiler),
    Q3_edges_the_compiler_does_not_name_at_narrowed_sites: narrowed.reduce((n, s) => n + s.member_targets.filter((t) => !s.compiler_targets.includes(t)).length, 0),
    Q3_narrowed_sites: narrowed.map((s) => `${s.at} ${s.text}`),
    Q4_lacking_pairs_matched_by_whole_sites: matched.size,
    Q4_lacking_pairs_matched_only_by_sites_that_are_not_whole: matchedWhenNotWhole.size,
  };
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${outName}.json`), `${JSON.stringify(result, null, 1)}\n`);
  const text = Object.entries(result)
    .filter(([key]) => key !== 'Q3_narrowed_sites')
    .map(([key, value]) => `${key}: ${typeof value === 'object' ? `\n${Object.entries(value).map(([k, v]) => `  ${String(v).padStart(7)}  ${k}`).join('\n')}` : value}`)
    .join('\n');
  writeFileSync(join(out, outName === 'n8n' ? 'summary.txt' : `${outName}-summary.txt`), `${text}\n`);
  console.log(text);
}

async function child(job) {
  const require = createRequire(join(REPO, 'package.json'));
  const ts = require('typescript');
  const Database = require('better-sqlite3');
  const { workspacePackageDirs } = await import(join(REPO, 'eval-suite', 'workspace-packages.mjs'));
  const root = job.root;
  const configPath = resolve(root, job.tsconfig);

  const db = new Database(job.db, { readonly: true });
  const allFiles = db.prepare('SELECT path, language FROM files').all();
  db.close();
  const indexed = new Set(allFiles.map((f) => f.path));
  const scored = allFiles.filter((f) => f.language === 'typescript' && f.path.startsWith(job.prefix));

  // ---- copied (s20 why-lacking.mjs, from graph-scorecard.mjs): workspace packages read from source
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
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      const name = manifest.name;
      if (!name || name in paths) continue;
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
  // ---- end of the copy

  const rel = (fileName) => relative(root, resolve(fileName)).split(sep).join('/');
  const scoredPaths = new Set(scored.map((f) => f.path));
  const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

  /** The annotation that declares what `receiver` holds, or null. */
  const annotationOf = (receiver) => {
    if (receiver.kind === ts.SyntaxKind.ThisKeyword) {
      for (let node = receiver.parent; node !== undefined; node = node.parent) {
        if (ts.isArrowFunction(node)) continue;
        if (ts.isFunctionLike(node)) {
          const first = node.parameters[0];
          return first !== undefined && ts.isIdentifier(first.name) && first.name.text === 'this' && first.type !== undefined ? { type: first.type, receiver: '`this` with a `this` parameter' } : null;
        }
        if (ts.isClassLike(node)) return null;
      }
      return null;
    }
    const name = ts.isIdentifier(receiver) ? receiver : ts.isPropertyAccessExpression(receiver) ? receiver.name : null;
    if (name === null) return null;
    const declaration = checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (declaration === undefined || declaration.type === undefined) return null;
    if (ts.isParameter(declaration)) return { type: declaration.type, receiver: ts.isIdentifier(receiver) ? 'a parameter' : 'a field (parameter property)' };
    if (ts.isVariableDeclaration(declaration)) return { type: declaration.type, receiver: 'a variable' };
    if (ts.isPropertyDeclaration(declaration) || ts.isPropertySignature(declaration)) return { type: declaration.type, receiver: receiver.expression?.kind === ts.SyntaxKind.ThisKeyword ? 'a field, this.f' : 'a property, x.f' };
    return null;
  };

  /** `file:Owner.m` for a declaration mast has a row for (a method of a class or an interface), else null. */
  const targetOf = (declaration) => {
    if (!ts.isMethodDeclaration(declaration) && !ts.isMethodSignature(declaration)) return null;
    const owner = declaration.parent;
    if (!(ts.isClassDeclaration(owner) || ts.isInterfaceDeclaration(owner)) || owner.name === undefined || !ts.isSourceFile(owner.parent)) return null;
    const file = rel(declaration.getSourceFile().fileName);
    return indexed.has(file) && declaration.name !== undefined ? `${file}:${owner.name.text}.${declaration.name.getText()}` : null;
  };

  const lines = [];
  const visit = (node, sf, file) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const access = node.expression;
      const annotation = annotationOf(access.expression);
      if (annotation !== null) {
        const declared = checker.getTypeFromTypeNode(annotation.type);
        const members = declared.isUnion() ? declared.types.filter((t) => (t.flags & NULLISH) === 0) : [];
        if (members.length >= 2 && members.every((t) => (t.flags & ts.TypeFlags.Object) !== 0 || t.isIntersection())) {
          const method = access.name.text;
          const perMember = members.map((t) => {
            const property = checker.getPropertyOfType(t, method);
            if (property === undefined) return { why: 'a member has no such property' };
            const targets = (property.declarations ?? []).map(targetOf);
            if (targets.length === 0 || targets.some((t) => t === null)) return { why: 'a member declares it somewhere with no method row (a property, an object type, a library or package file)' };
            return { targets };
          });
          const bad = perMember.find((m) => m.why !== undefined);
          const memberTargets = [...new Set(perMember.flatMap((m) => m.targets ?? []))].sort();
          const compilerDeclarations = checker.getSymbolAtLocation(access.name)?.declarations ?? [];
          const compilerTargets = [...new Set(compilerDeclarations.map(targetOf))].sort();
          const compilerAll = compilerTargets.every((t) => t !== null);
          const same = compilerAll && compilerTargets.length === memberTargets.length && compilerTargets.every((t, i) => t === memberTargets[i]);
          const fewer = compilerAll && compilerTargets.length < memberTargets.length && compilerTargets.every((t) => memberTargets.includes(t));
          const typeNode = annotation.type;
          const position = sf.getLineAndCharacterOfPosition(access.name.getStart(sf));
          lines.push(JSON.stringify({
            at: `${file}:${String(position.line + 1)}:${String(position.character + 1)}`,
            file,
            text: node.getText(sf).slice(0, 90).replace(/\s+/g, ' '),
            receiver: annotation.receiver,
            written: ts.isUnionTypeNode(typeNode) && typeNode.types.filter((t) => !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword) && t.kind !== ts.SyntaxKind.UndefinedKeyword).length >= 2 ? 'inline union' : ts.isTypeReferenceNode(typeNode) ? `behind a name (${typeNode.typeArguments === undefined ? 'no type arguments' : 'with type arguments'})` : `other (${ts.SyntaxKind[typeNode.kind]})`,
            annotation: typeNode.getText(sf).slice(0, 80),
            members: members.length,
            every_member_declares_an_indexed_method: bad === undefined,
            why_not: bad?.why ?? null,
            member_targets: memberTargets,
            compiler_targets: compilerTargets,
            against_the_compiler: same ? 'the same set' : fewer ? 'the compiler names fewer' : 'other',
          }));
        }
      }
    }
    ts.forEachChild(node, (c) => visit(c, sf, file));
  };
  for (const sf of program.getSourceFiles()) {
    const file = rel(sf.fileName);
    if (sf.isDeclarationFile || !scoredPaths.has(file)) continue;
    visit(sf, sf, file);
  }
  if (lines.length > 0) appendFileSync(job.out, `${lines.join('\n')}\n`);
}
