// Every way of naming a module, crossed with edits to tsconfig.json, package.json and
// pnpm-workspace.yaml. After each edit, and after undoing it, the index brought up to
// date is compared with a full one of the same files.
// usage: TMPDIR=<empty folder> BUILD=<build> node grid.mjs [only]
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { cfg, project, put, runIndex } from '../../../../../docs/defects/repro/2026-12-25-bug-hunt/lib.mjs';
import { diff, dump } from '../../../../../docs/defects/repro/2026-12-25-bug-hunt/dump.mjs';
// A process keeps what its resolver read. Without this the full index would use it too, and both could be wrong alike.
const { clearImportResolverCache } = await import(`${process.env.BUILD}/dist/indexer/import-resolver.js`);
const json = JSON.stringify;
const ts = (compilerOptions, rest = {}) => json({ ...rest, compilerOptions });
const module = (n) => `export function foo() { return ${n}; }\nexport class Box { open() { return ${n}; } }\nexport interface Shape { side: number }\nexport default function made() { return ${n}; }\n`;
const forms = (m) => ({
  named: `import { foo } from '${m}';\nexport function named() { return foo(); }\n`,
  double: `import { foo } from "${m}";\nexport function double() { return foo(); }\n`,
  renamed: `import { foo as f } from '${m}';\nexport function renamed() { return f(); }\n`,
  star: `import * as all from '${m}';\nexport function star() { return all.foo(); }\n`,
  dflt: `import made from '${m}';\nexport function dflt() { return made(); }\n`,
  sub: `import { Box } from '${m}';\nexport class Sub extends Box { go() { return this.open(); } }\n`,
  typed: `import type { Box, Shape } from '${m}';\nexport function typed(b: Box, s: Shape) { return b.open() + s.side; }\n`,
  required: `const { foo } = require('${m}');\nexport function required() { return foo(); }\n`,
  dynamic: `export async function dynamic() { const { foo } = await import('${m}'); return foo(); }\n`,
  barrel: `export { foo, Box as Crate } from '${m}';\n`,
  barrelAll: `export * from '${m}';\n`,
  barrelNs: `export * as ns from '${m}';\n`,
  augment: `import '${m}';\ndeclare module '${m}' { interface Shape { extra(): void } }\n`,
});
const users = {
  viaBarrel: `import { foo, Crate } from './barrel.js';\nexport function viaBarrel() { new Crate().open(); return foo(); }\n`,
  viaAll: `import { foo, Box } from './barrelAll.js';\nexport function viaAll() { new Box().open(); return foo(); }\n`,
  viaNs: `import { ns } from './barrelNs.js';\nexport function viaNs() { return ns.foo(); }\n`,
  viaTwo: `import { foo } from './second.js';\nexport function viaTwo() { return foo(); }\n`,
  second: `export * from './barrelAll.js';\n`,
  secondNs: `export { ns } from './barrelNs.js';\nexport * from './barrelNs.js';\n`,
  viaNsTwo: `import { ns } from './secondNs.js';\nexport function viaNsTwo() { return ns.foo(); }\n`,
  viaSub: `import { Sub } from './sub.js';\nexport function viaSub() { new Sub().open(); }\n`,
};
const files = { 'package.json': json({ name: 'root' }), 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
  'tsconfig.base.json': ts({ paths: { '@base/*': ['./old/*'] } }),
  'tsconfig.json': ts({ paths: { '@app/*': ['./old/*'], '@one': ['./old/m.ts'], '@dot': ['./old/m.config'] } }),
  'old/m.config.ts': module(13), 'old/m.ts': module(1), 'new/m.ts': module(2), 'old/deep/m.ts': module(3), 'other/deep/m.ts': module(4),
  'packages/a/package.json': json({ name: '@x/a', main: 'src/one.ts', exports: { '.': './src/one.ts', './sub': './src/two.ts' } }),
  'packages/a/src/one.ts': module(5), 'packages/a/src/two.ts': module(6), 'packages/c/package.json': json({ name: '@x/c', main: 'src/one.ts' }), 'packages/c/src/one.ts': module(7),
  'nested/tsconfig.json': ts({}, { extends: '../tsconfig.base.json' }), 'bare/tsconfig.json': ts({ baseUrl: './lib' }), 'bare/lib/lm.ts': module(8), 'bare/lib2/lm.ts': module(9) };
const at = { alias: '@app/m', one: '@one', dot: '@dot', deep: '@app/deep/m', pkg: '@x/a', sub: '@x/a/sub', nested: '@base/m', nestedRoot: '@app/m', bare: 'lm', js: '@app/m.js' };
for (const [where, m] of Object.entries(at)) {
  const dir = where.startsWith('nested') ? `nested/${where}` : where === 'bare' ? 'bare/use' : `use/${where}`;
  for (const [name, text] of Object.entries({ ...forms(m), ...users })) files[`${dir}/${name}.ts`] = text;
}
const root = (paths, more = {}) => ({ 'tsconfig.json': ts({ paths, ...more }) });
const app = { '@app/*': ['./old/*'], '@one': ['./old/m.ts'], '@dot': ['./old/m.config'] };
const edits = {
  'alias moved': root({ ...app, '@app/*': ['./new/*'] }), 'exact alias moved': root({ ...app, '@one': ['./new/m.ts'] }),
  'alias removed': root({ '@one': ['./old/m.ts'] }), 'all aliases removed': { 'tsconfig.json': ts({}) }, 'tsconfig removed': { 'tsconfig.json': null },
  'tsconfig broken': { 'tsconfig.json': '{ "compilerOptions": {' }, 'longer alias added': root({ ...app, '@app/deep/*': ['./other/deep/*'] }),
  'second target added in front': root({ ...app, '@app/*': ['./new/*', './old/*'] }), 'second target added behind': root({ ...app, '@app/*': ['./old/*', './new/*'] }),
  'baseUrl added': root(app, { baseUrl: './packages' }), 'match-all added': root({ ...app, '*': ['./new/*'] }), 'package name as an alias': root({ ...app, '@x/a': ['./new/m.ts'] }),
  'comment only': { 'tsconfig.json': `// a comment\n${ts({ paths: app })}` },
  'extended file moved': { 'tsconfig.base.json': ts({ paths: { '@base/*': ['./new/*'] } }) }, 'extended file emptied': { 'tsconfig.base.json': '{}' },
  'nested tsconfig removed': { 'nested/tsconfig.json': null }, 'nested takes the root alias over': { 'nested/tsconfig.json': ts({ paths: { '@app/*': ['../new/*'] } }) },
  'nested tsconfig added': { 'use/tsconfig.json': ts({ paths: { '@app/*': ['../new/*'] } }) }, 'nested added deeper': { 'use/alias/tsconfig.json': ts({ paths: { '@app/*': ['../../new/*'] } }) },
  'baseUrl moved': { 'bare/tsconfig.json': ts({ baseUrl: './lib2' }) }, 'baseUrl removed': { 'bare/tsconfig.json': ts({}) },
  'package entry moved': { 'packages/a/package.json': json({ name: '@x/a', main: 'src/two.ts' }) }, 'package subpath moved': { 'packages/a/package.json': json({ name: '@x/a', main: 'src/one.ts', exports: { '.': './src/one.ts', './sub': './src/one.ts' } }) },
  'package renamed': { 'packages/a/package.json': json({ name: '@x/b', main: 'src/one.ts' }) }, 'name taken by another package': { 'packages/a/package.json': json({ name: '@x/z', main: 'src/one.ts' }), 'packages/c/package.json': json({ name: '@x/a', main: 'src/one.ts' }) },
  'package.json removed': { 'packages/a/package.json': null }, 'package version only': { 'packages/a/package.json': json({ name: '@x/a', version: '2.0.0', main: 'src/one.ts', exports: { '.': './src/one.ts', './sub': './src/two.ts' } }) },
  'workspace file removed': { 'pnpm-workspace.yaml': null }, 'workspace globs changed': { 'pnpm-workspace.yaml': 'packages:\n  - packages/c\n' },
  'with a source edit': { ...root({ ...app, '@app/*': ['./new/*'] }), 'use/alias/named.ts': forms('@app/m').named.replace('return foo()', 'return 1 + foo()') },
  'alias moved, target created': { ...root({ ...app, '@app/*': ['./made/*'] }), 'made/m.ts': module(10) },
  'alias moved, old target deleted': { ...root({ ...app, '@app/*': ['./new/*'] }), 'old/m.ts': null },
};
// Files made and deleted while the settings stay as they are.
const two = { 'tsconfig.json': ts({ paths: { ...app, '@app/*': ['./new/*', './old/*'], '@app/deep/*': ['./other/deep/*'] } }) };
const sources = {
  'target with a dot in its name deleted': [{}, { 'old/m.config.ts': null }],
  'target deleted': [{}, { 'old/m.ts': null }], 'both targets of an alias, first deleted': [two, { 'new/m.ts': null }],
  'both targets of an alias, second deleted': [two, { 'old/m.ts': null }], 'longer alias, its target deleted': [two, { 'other/deep/m.ts': null }],
  'package entry deleted': [{}, { 'packages/a/src/one.ts': null }], 'package subpath deleted': [{}, { 'packages/a/src/two.ts': null }],
  'package entry built, source deleted': [{ 'packages/a/package.json': json({ name: '@x/a', main: './dist/one.js' }), 'packages/a/dist-types/one.ts': module(11) }, { 'packages/a/src/one.ts': null }],
  'directory index in place of the file': [{}, { 'old/m.ts': null, 'old/m/index.ts': module(12) }],
};
const only = process.argv[2];
const r = project(files, { commit: false });
const config = cfg(r);
await runIndex(config, { incremental: false });
let bad = 0, compared = 0;
const full = async () => { const c = cfg(r, join(r, '.mast-full')); rmSync(c.resolved_state_dir, { recursive: true, force: true }); clearImportResolverCache(); await runIndex(c, { incremental: false, parallelExtractor: null }); return dump(c.resolved_state_dir); };
const check = async (name) => {
  const ran = await runIndex(config, { incremental: true });
  const d = diff(dump(config.resolved_state_dir), await full());
  compared++;
  if (d.length > 0) { bad++; console.log(`DIFFERS ${name}: ${d.length} rows\n${d.slice(0, 6).map((l) => `   ${l.slice(0, 200)}`).join('\n')}`); }
  else if (process.env.VERBOSE) console.log(`equal ${name}: ${ran.filesIndexed} files parsed`);
};
await check('no edit');
for (const [name, change] of Object.entries(edits)) {
  if (only !== undefined && !name.includes(only)) continue;
  put(r, change); await check(name);
  for (const [p, text] of Object.entries(change)) if (files[p] === undefined) rmSync(join(r, p)); else if (files[p] !== text) put(r, { [p]: files[p] });
  await check(`${name}, undone`);
}
const restore = (change, to) => { for (const p of Object.keys(change)) if (to[p] === undefined) rmSync(join(r, p), { force: true }); else put(r, { [p]: to[p] }); };
for (const [name, [settings, change]] of Object.entries(sources)) {
  if (only !== undefined && !name.includes(only)) continue;
  put(r, settings); await runIndex(config, { incremental: true });
  put(r, change); await check(name);
  restore(change, { ...files, ...settings }); await check(`${name}, undone`);
  restore(settings, files); await runIndex(config, { incremental: true });
}
console.log(`${Object.keys(files).length} files, ${compared} comparisons, ${bad} differ`);
