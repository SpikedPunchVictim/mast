#!/usr/bin/env node
/**
 * Spike s46 for checker-widening (D206): `new X()` where the name `X` has an interface
 * declared in the corpus and no class. The resolver reads `new X()` as the interface row.
 * How often is that what the compiler says is made, and how often is it another type?
 *
 *   node count.mjs <corpus root> <tsconfig> <prefix or ''> <out.json>
 *
 * Writes `<out.json>` only. Needs no index and no `dist/`. Every `new X(…)` whose callee is
 * one identifier is read. The checker is asked what the name binds to (aliases followed)
 * and what type the expression has. A site is counted when the bound symbol has an
 * interface or type-alias declaration in a file of the corpus and no class declaration:
 *   same     the type made is that interface (the symbol of the type is the symbol bound)
 *   other    the type made is something else, named in the output
 * and, for each, whether a method is called on the expression or on a `const` set to it in
 * the same statement list is NOT asked: sites are an upper bound on edges.
 */
import { readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const ts = createRequire(join(REPO, 'package.json'))('typescript');
const [rootArg, tsconfig, prefix, outPath] = process.argv.slice(2);
if (!rootArg || !tsconfig || prefix === undefined || !outPath) {
  console.error("usage: count.mjs <corpus root> <tsconfig> <prefix or ''> <out.json>");
  process.exit(2);
}
const root = resolve(rootArg);
const rel = (fileName) => relative(root, resolve(fileName)).split(sep).join('/');
const SKIP = new Set(['node_modules', 'dist', 'out', 'build']);
const files = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (/\.tsx?$/.test(entry.name)) files.push(path);
  }
};
walk(join(root, prefix));
const configPath = resolve(root, tsconfig);
const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config ?? {}, ts.sys, dirname(configPath));
const program = ts.createProgram({ rootNames: files, options: { ...parsed.options, noEmit: true } });
const checker = program.getTypeChecker();
const scored = new Set(files.map((file) => resolve(file)));
const inCorpus = (declaration) => scored.has(resolve(declaration.getSourceFile().fileName));

let news = 0, ofAClass = 0, unbound = 0;
const same = new Map(), other = new Map();
const add = (map, key, site) => { const at = map.get(key) ?? { sites: 0, first: site }; at.sites += 1; map.set(key, at); };
const visit = (node) => {
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
    news += 1;
    let symbol = checker.getSymbolAtLocation(node.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declarations = symbol?.declarations ?? [];
    if (!symbol || declarations.length === 0) unbound += 1;
    else if (declarations.some((each) => ts.isClassLike(each))) ofAClass += 1;
    else if (declarations.some((each) => (ts.isInterfaceDeclaration(each) || ts.isTypeAliasDeclaration(each)) && inCorpus(each))) {
      const made = checker.getTypeAtLocation(node);
      const madeSymbol = made.aliasSymbol ?? made.getSymbol();
      const file = node.getSourceFile();
      const site = `${rel(file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      const where = rel(declarations.find((each) => inCorpus(each)).getSourceFile().fileName);
      if (madeSymbol === symbol) add(same, `${symbol.name} (${where})`, site);
      else add(other, `${symbol.name} (${where}) makes ${checker.typeToString(made).slice(0, 80)}`, site);
    }
  }
  ts.forEachChild(node, visit);
};
for (const file of program.getSourceFiles()) if (scored.has(resolve(file.fileName))) visit(file);
const total = (map) => [...map.values()].reduce((sum, each) => sum + each.sites, 0);
const list = (map) => [...map.entries()].sort((a, b) => b[1].sites - a[1].sites).map(([name, at]) => ({ name, sites: at.sites, first: at.first }));
const out = {
  spike: 's46-new-of-an-interface-name', root: rel(root) || '.', tsconfig, prefix, typescript: ts.version, files: files.length,
  new_of_one_identifier: news, bound_to_a_class: ofAClass, bound_to_nothing_declared: unbound,
  bound_to_an_interface_or_alias_of_the_corpus_and_no_class: { makes_that_interface: { sites: total(same), names: list(same) }, makes_another_type: { sites: total(other), names: list(other) } },
};
writeFileSync(outPath, `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify({ ...out, bound_to_an_interface_or_alias_of_the_corpus_and_no_class: { makes_that_interface: { sites: total(same), names: same.size }, makes_another_type: { sites: total(other), names: other.size } } }));
