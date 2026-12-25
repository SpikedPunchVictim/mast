import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearImportResolverCache } from '../import-resolver.js';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// Where `@app/m` leads is decided by files that are not source: tsconfig.json,
// package.json and pnpm-workspace.yaml. When one of them changes, no source file
// does, so nothing else would have the files that import by such a name linked
// again (D351). The same goes for a name whose file is made later (D358).
//
// So every way of naming a module is crossed with edits to those files, and the
// index brought up to date must equal a full one after each, and after undoing it.
// ---------------------------------------------------------------------------

type Files = Readonly<Record<string, string>>;
/** `null` deletes the file. */
type Change = Readonly<Record<string, string | null>>;

const json = JSON.stringify;
const tsconfig = (compilerOptions: object, rest: object = {}): string => json({ ...rest, compilerOptions });

const moduleText = (n: number): string => `export function foo() { return ${n}; }
export class Box { open() { return ${n}; } }
export interface Shape { side: number }
export default function made() { return ${n}; }
`;

/** Each way a file can import `m`, and the files that reach it through one of those. */
const usersOf = (m: string): Files => ({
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
  viaBarrel: `import { foo, Crate } from './barrel.js';\nexport function viaBarrel() { new Crate().open(); return foo(); }\n`,
  viaAll: `import { foo, Box } from './barrelAll.js';\nexport function viaAll() { new Box().open(); return foo(); }\n`,
  viaNs: `import { ns } from './barrelNs.js';\nexport function viaNs() { return ns.foo(); }\n`,
  second: `export * from './barrelAll.js';\n`,
  viaTwo: `import { foo } from './second.js';\nexport function viaTwo() { return foo(); }\n`,
  secondNs: `export { ns } from './barrelNs.js';\nexport * from './barrelNs.js';\n`,
  viaNsTwo: `import { ns } from './secondNs.js';\nexport function viaNsTwo() { return ns.foo(); }\n`,
  viaSub: `import { Sub } from './sub.js';\nexport function viaSub() { new Sub().open(); }\n`,
});

/** By directory: what the files in it import from. */
const SPECIFIERS: Files = {
  'use/alias': '@app/m', 'use/one': '@one', 'use/dot': '@dot', 'use/deep': '@app/deep/m', 'use/js': '@app/m.js',
  'use/pkg': '@x/a', 'use/sub': '@x/a/sub', 'nested/own': '@base/m', 'nested/root': '@app/m', 'bare/use': 'lm',
};

const APP = { '@app/*': ['./old/*'], '@one': ['./old/m.ts'], '@dot': ['./old/m.config'] };
const packageA = (more: object = {}): string => json({ name: '@x/a', main: 'src/one.ts', exports: { '.': './src/one.ts', './sub': './src/two.ts' }, ...more });

const FILES: Files = {
  'package.json': json({ name: 'root' }),
  'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
  'tsconfig.base.json': tsconfig({ paths: { '@base/*': ['./old/*'] } }),
  'tsconfig.json': tsconfig({ paths: APP }),
  'nested/tsconfig.json': tsconfig({}, { extends: '../tsconfig.base.json' }),
  'bare/tsconfig.json': tsconfig({ baseUrl: './lib' }),
  'packages/a/package.json': packageA(),
  'packages/c/package.json': json({ name: '@x/c', main: 'src/one.ts' }),
  'old/m.ts': moduleText(1), 'new/m.ts': moduleText(2), 'old/m.config.ts': moduleText(3),
  'old/deep/m.ts': moduleText(4), 'other/deep/m.ts': moduleText(5),
  'packages/a/src/one.ts': moduleText(6), 'packages/a/src/two.ts': moduleText(7), 'packages/c/src/one.ts': moduleText(8),
  'bare/lib/lm.ts': moduleText(9), 'bare/lib2/lm.ts': moduleText(10),
  ...Object.fromEntries(Object.entries(SPECIFIERS).flatMap(([dir, m]) =>
    Object.entries(usersOf(m)).map(([name, text]) => [`${dir}/${name}.ts`, text]))),
};

const rootPaths = (paths: object, more: object = {}): Change => ({ 'tsconfig.json': tsconfig({ paths, ...more }) });

const SETTINGS_EDITS: Readonly<Record<string, Change>> = {
  'an alias moved': rootPaths({ ...APP, '@app/*': ['./new/*'] }),
  'an exact alias moved': rootPaths({ ...APP, '@one': ['./new/m.ts'] }),
  'an alias removed': rootPaths({ '@one': ['./old/m.ts'] }),
  'all aliases removed': { 'tsconfig.json': tsconfig({}) },
  'tsconfig.json removed': { 'tsconfig.json': null },
  'tsconfig.json half written': { 'tsconfig.json': '{ "compilerOptions": {' },
  'a longer alias added': rootPaths({ ...APP, '@app/deep/*': ['./other/deep/*'] }),
  'a second target added in front': rootPaths({ ...APP, '@app/*': ['./new/*', './old/*'] }),
  'a second target added behind': rootPaths({ ...APP, '@app/*': ['./old/*', './new/*'] }),
  'a baseUrl added': rootPaths(APP, { baseUrl: './packages' }),
  'a match-all alias added': rootPaths({ ...APP, '*': ['./new/*'] }),
  'a package name made an alias': rootPaths({ ...APP, '@x/a': ['./new/m.ts'] }),
  'a comment added': { 'tsconfig.json': `// a comment\n${tsconfig({ paths: APP })}` },
  'the extended file moved its alias': { 'tsconfig.base.json': tsconfig({ paths: { '@base/*': ['./new/*'] } }) },
  'the extended file emptied': { 'tsconfig.base.json': '{}' },
  'a nested tsconfig removed': { 'nested/tsconfig.json': null },
  'a nested tsconfig taking the root alias over': { 'nested/tsconfig.json': tsconfig({ paths: { '@app/*': ['../new/*'] } }) },
  'a nested tsconfig added': { 'use/tsconfig.json': tsconfig({ paths: { '@app/*': ['../new/*'] } }) },
  'a baseUrl moved': { 'bare/tsconfig.json': tsconfig({ baseUrl: './lib2' }) },
  'a baseUrl removed': { 'bare/tsconfig.json': tsconfig({}) },
  'a package entry moved': { 'packages/a/package.json': json({ name: '@x/a', main: 'src/two.ts' }) },
  'a package subpath moved': { 'packages/a/package.json': packageA({ exports: { '.': './src/one.ts', './sub': './src/one.ts' } }) },
  'a package renamed': { 'packages/a/package.json': packageA({ name: '@x/b' }) },
  'a package name taken by another package': { 'packages/a/package.json': packageA({ name: '@x/z' }), 'packages/c/package.json': json({ name: '@x/a', main: 'src/one.ts' }) },
  'a package.json removed': { 'packages/a/package.json': null },
  'a package version changed': { 'packages/a/package.json': packageA({ version: '2.0.0' }) },
  'the workspace file removed': { 'pnpm-workspace.yaml': null },
  'the workspace globs changed': { 'pnpm-workspace.yaml': 'packages:\n  - packages/c\n' },
  'an alias moved with a source edit': { ...rootPaths({ ...APP, '@app/*': ['./new/*'] }), 'use/alias/named.ts': "import { foo } from '@app/m';\nexport function named() { return 1 + foo(); }\n" },
  'an alias moved to a file made with it': { ...rootPaths({ ...APP, '@app/*': ['./made/*'] }), 'made/m.ts': moduleText(11) },
  'an alias moved and its old target deleted': { ...rootPaths({ ...APP, '@app/*': ['./new/*'] }), 'old/m.ts': null },
};

const TWO_TARGETS = rootPaths({ ...APP, '@app/*': ['./new/*', './old/*'], '@app/deep/*': ['./other/deep/*'] });

/** Files made and deleted while the settings, given first, stay as they are. */
const SOURCE_EDITS: Readonly<Record<string, readonly [Change, Change]>> = {
  'the target of an alias': [{}, { 'old/m.ts': null }],
  'a target with a dot in its name': [{}, { 'old/m.config.ts': null }],
  'the first of two targets': [TWO_TARGETS, { 'new/m.ts': null }],
  'the second of two targets': [TWO_TARGETS, { 'old/m.ts': null }],
  'the target of the longer alias': [TWO_TARGETS, { 'other/deep/m.ts': null }],
  'a package entry': [{}, { 'packages/a/src/one.ts': null }],
  'a package subpath': [{}, { 'packages/a/src/two.ts': null }],
  'the source of a built package entry': [{ 'packages/a/package.json': json({ name: '@x/a', main: './dist/one.js' }) }, { 'packages/a/src/one.ts': null }],
  'a file for a directory index': [{}, { 'old/m.ts': null, 'old/m/index.ts': moduleText(12) }],
};

function put(root: string, change: Change): void {
  for (const [path, text] of Object.entries(change)) {
    if (text === null) rmSync(join(root, path), { force: true });
    else editFile(root, path, text);
  }
}

const undone = (change: Change, original: Change): Change =>
  Object.fromEntries(Object.keys(change).map((path) => [path, original[path] ?? null]));

/** A resolver kept from before the edit would make the full index wrong in the same way. */
async function expectUpToDate(root: string): Promise<void> {
  await indexIncremental(root);
  clearImportResolverCache();
  await expectGraphEqualsFullIndex(root);
}

describe('links through aliases and package names', () => {
  let root: string;
  beforeAll(async () => {
    clearImportResolverCache();
    root = makeProject('import-settings');
    writeFiles(root, FILES);
    await indexFull(root);
  });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });

  it.each(Object.entries(SETTINGS_EDITS))('follow %s, and its undoing', async (_name, change) => {
    try {
      put(root, change);
      await expectUpToDate(root);
    } finally {
      put(root, undone(change, FILES));
    }
    await expectUpToDate(root);
  });

  it.each(Object.entries(SOURCE_EDITS))('follow the deletion of %s, and its return', async (_name, [settings, change]) => {
    try {
      put(root, settings);
      await indexIncremental(root);
      put(root, change);
      await expectUpToDate(root);
      put(root, undone(change, FILES));
      await expectUpToDate(root);
    } finally {
      put(root, { ...undone(change, FILES), ...undone(settings, FILES) });
      await indexIncremental(root);
    }
  });
});

const PACKAGES = { 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n' };
it.each<[string, string, string, Files]>([
  ['an alias', '@app/m', 'src/m.ts', { 'tsconfig.json': tsconfig({ paths: { '@app/*': ['./src/*'] } }) }],
  ['a match-all alias', 'm', 'src/m.ts', { 'tsconfig.json': tsconfig({ paths: { '*': ['./src/*'] } }) }],
  ['a package entry', '@x/a', 'packages/a/src/m.ts', { ...PACKAGES, 'packages/a/package.json': json({ name: '@x/a', main: 'src/m.ts' }) }],
  ['a file of a package', '@x/a/src/m', 'packages/a/src/m.ts', { ...PACKAGES, 'packages/a/package.json': json({ name: '@x/a' }) }],
])('an import by %s is linked once the file it names is made', async (_name, specifier, path, settings) => {
  const root = makeProject('target-later');
  try {
    clearImportResolverCache();
    writeFiles(root, { ...settings, 'use.ts': `import { foo } from '${specifier}';\nexport function go() { return foo(); }\n` });
    await indexFull(root);

    editFile(root, path, moduleText(1));
    await indexIncremental(root);

    const { edges } = await dumpGraph(configFor(root), { withResolution: false });
    expect(edges.filter((edge) => edge.includes('go') && edge.includes('foo'))).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
